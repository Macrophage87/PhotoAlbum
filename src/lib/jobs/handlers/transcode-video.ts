import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { sha256File } from "@/lib/media/hash";
import { tmpdir } from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { localFileOf, storage } from "@/lib/storage";
import { makeRenditions } from "@/lib/images/renditions";
import { ffmpeg, posterArgs, probe, transcodeArgs } from "@/lib/video/ffmpeg";
import { guessMayFileOn, pickTripByDay, whoWasThere } from "@/lib/photos/assign";
import { pickTripByCoverage } from "@/lib/photos/trip-by-coverage";
import { activityFor } from "@/lib/activities/reassign";
import { dateByHand, dateMovedSince, lockedPhoto, offsetForKeptDate, placeByHand, tripChangedSinceQueued } from "@/lib/photos/member-owned";
import { localDayFromOffset, offsetMinutesInZone } from "@/lib/time/local-day";
import { withHeavyLock } from "../heavy-lock";
import { workerStopping } from "../shutdown";
import { forgetFilesIfGone } from "@/lib/storage/sweep";
import type { TranscodeVideoJob } from "../queues";
import { enqueueEmbedding } from "./embed-photo";
import { enqueueFaceDetection } from "./detect-faces";
import { enqueueAnimalDetection } from "./detect-animals";

export type VideoRenditions = { mp4: { key: string; w: number; h: number; bytes: number }; poster: { key: string } };

/** A reason the member is meant to read as it is. Anything else is the machinery's (ffmpeg's output names paths on the server), so it is logged and the member reads CANNOT_CONVERT. */
class ClipRefused extends Error {}
export const CANNOT_CONVERT = "This clip could not be converted. Use Re-process to try again; if it fails again, it may be damaged or in a format the album cannot read.";

/** `durationS` is null when all that is known is that it runs past the limit. */
export function tooLongMessage(durationS: number | null, limit: number): string {
  return `This video is ${durationS === null ? `more than ${limit}` : Math.round(durationS)} seconds long; clips uploaded here are limited to ${limit} seconds. Upload longer videos to YouTube as Unlisted and add the link instead.`;
}

/**
 * Turn an uploaded clip into a web-playable MP4 with a poster and thumbnails. The duration limit is enforced here
 * as the authority, even though the browser checks first. Runs under the heavy-work lock. `signal` is pg-boss's,
 * fired when the job times out: ffmpeg is killed and nothing more is written, so the retry never overlaps it.
 */
export async function transcodeVideo(job: TranscodeVideoJob, signal?: AbortSignal): Promise<void> {
  const photo = await db.photo.findUnique({ where: { id: job.photoId } });
  // Deleted for good before its job ran, or while an earlier run of it was writing (its retry lands here).
  if (!photo) return void (await forgetFilesIfGone(job.photoId));
  const store = storage();
  let work: string | null = null;
  // The stamp marks the row as this run's: a retry of a timed-out run stamps it again.
  let claimedAt: Date | null = null;
  /** Set when the row was deleted for good while the clip was being made. */
  let gone = false;
  // Everything after the row turns PROCESSING is inside the try, so no failure can leave it spinning.
  try {
    claimedAt = (await db.photo.update({ where: { id: photo.id }, data: { status: "PROCESSING", error: null }, select: { updatedAt: true } })).updatedAt;
    const input = await localFileOf(store, photo.originalPath);
    if (!input) throw new Error("transcode-video requires a storage driver with local paths");
    const dir = (work = await mkdtemp(path.join(tmpdir(), "clip-")));
    await withHeavyLock(async () => {
      const info = await probe(input, signal);
      const limit = env().MAX_CLIP_SECONDS;
      // A clip already accepted is not refused on a Re-process because the limit has since been lowered.
      const limited = !photo.videoRenditions;
      if (limited && info.durationS !== null && info.durationS > limit) throw new ClipRefused(tooLongMessage(info.durationS, limit));

      const mp4 = path.join(dir, "video.mp4");
      const poster = path.join(dir, "poster.jpg");
      // A container may not say how long it is (WebM straight from a browser's recorder has no duration), or say
      // wrongly: the clip itself is measured, decoded no further than just past the limit.
      await ffmpeg(transcodeArgs(input, mp4, info, limited ? limit + 1 : undefined), signal);
      const out = await probe(mp4, signal);
      // Half a second over is the encoder's padding, not the clip; one too long stops a whole second past the limit.
      if (limited && out.durationS !== null && out.durationS > limit + 0.5) throw new ClipRefused(tooLongMessage(null, limit));
      await ffmpeg(posterArgs(mp4, poster, info.durationS ?? out.durationS), signal);
      signal?.throwIfAborted();
      const mp4Key = `${photo.storageKey}/video.mp4`;
      const posterKey = `${photo.storageKey}/poster.jpg`;
      await store.putBuffer(mp4Key, await readFile(mp4));
      await store.putBuffer(posterKey, await readFile(poster));
      const { renditions } = await makeRenditions(poster, photo.storageKey, (key, buf) => store.putBuffer(key, buf));
      const bytes = (await stat(mp4)).size;

      // Dates: one a member set by hand wins, then a Takeout sidecar's (Google's own record of when it was filmed),
      // then the container's creation time, then the file's modified time sent by the browser, then upload time.
      const mtimeHeader = (photo.exif as { fileLastModified?: number } | null)?.fileLastModified;
      const byHand = photo.takenAtSource === "MANUAL" && photo.takenAt ? photo.takenAt : null;
      const fromSidecar = photo.takenAtSource === "SIDECAR" && photo.takenAt ? photo.takenAt : null;
      let instant = byHand ?? fromSidecar ?? info.createdAt ?? (mtimeHeader && Number.isFinite(mtimeHeader) ? new Date(mtimeHeader) : photo.createdAt);
      let takenAtSource: "MANUAL" | "SIDECAR" | "EXIF_OFFSET" | "FILE_MTIME" | "UPLOAD_TIME" = byHand ? "MANUAL" : fromSidecar ? "SIDECAR" : info.createdAt ? "EXIF_OFFSET" : mtimeHeader ? "FILE_MTIME" : "UPLOAD_TIME";
      if (Number.isNaN(instant.getTime())) {
        instant = photo.createdAt;
        takenAtSource = "UPLOAD_TIME";
      }
      // The row's trip wins: the job's is only what the row said when it was queued, and a member may have moved the
      // clip, or taken it off its trip, while it waited (one taken off is not filed again by its day).
      let trip = photo.tripId ? await db.trip.findUnique({ where: { id: photo.tripId, deletingAt: null } }) : null;
      // On none of the uploader's trips' days (a ride on the last evening that runs past midnight): the trip out on an
      // activity or a track at that moment is chosen once the row is locked, from what is there then.
      let dayless: { id: string; startDate: Date; endDate: Date; timezone: string }[] | null = null;
      if (!trip && !tripChangedSinceQueued(job, photo)) {
        const candidates = await db.trip.findMany({ where: { deletingAt: null, ...whoWasThere(photo.uploaderId) }, select: { id: true, startDate: true, endDate: true, timezone: true, visibility: true } });
        const matches = candidates.filter((c) => pickTripByDay([c], localDayFromOffset(instant, offsetMinutesInZone(instant, c.timezone))));
        // Only onto a members-only trip (see `guessMayFileOn`); otherwise it stays without a trip.
        if (matches.length === 1 && guessMayFileOn(matches[0])) trip = await db.trip.findUnique({ where: { id: matches[0].id } });
        if (matches.length === 0) dayless = candidates;
      }
      // A hand-set date keeps the zone it was typed in.
      const tzOffsetMin = byHand && photo.tzOffsetMin !== null ? photo.tzOffsetMin : trip ? offsetMinutesInZone(instant, trip.timezone) : 0;
      const videoRenditions: VideoRenditions = { mp4: { key: mp4Key, w: out.width ?? 0, h: out.height ?? 0, bytes }, poster: { key: posterKey } };
      const contentHash = photo.contentHash ?? (await sha256File(input));
      // The row was read before the heavy lock and ffmpeg, minutes ago: a member may have dated the clip or filed it
      // on an activity since. So it is read again, locked, and what a member set is never written over.
      await db.$transaction(async (tx) => {
        const now = await lockedPhoto(tx, photo.id);
        if (!now) {
          gone = true;
          return;
        }
        // A date given (or changed) since the job read the row stands, and so does the trip it put the clip on; a
        // date a member set before is kept as it is too (its trip still follows from it, as the job read it).
        const moved = dateMovedSince(photo, now);
        const keepDate = moved || dateByHand(now);
        const decides = !moved && now.tripId === photo.tripId;
        let tripId = decides ? (trip?.id ?? null) : now.tripId;
        let zoned = tzOffsetMin;
        // On no trip's days: the single trip with an activity or a track running at the instant, as the trip's
        // activities and tracks stand now, whose zone then gives the clip's offset (a kept date keeps its own).
        if (decides && !tripId && dayless) {
          const running = await pickTripByCoverage(dayless, now.uploaderId, () => (keepDate ? { takenAt: now.takenAt, source: now.takenAtSource } : { takenAt: instant, source: takenAtSource }), tx);
          if (running) {
            tripId = running.id;
            zoned = offsetMinutesInZone(instant, running.timezone);
          }
        }
        // A clip uploaded into an activity, or filed (or taken off one) by hand, stays where the member put it.
        const filing = await activityFor(now, tripId, keepDate ? now.takenAt : instant, tx);
        // A kept date with no zone recorded still gets its trip's; the date itself stays as the member set it.
        const keptZone = keepDate ? await offsetForKeptDate(tx, now, tripId) : null;
        // Where the phone says it was filmed. A place a member pinned, or took away, is theirs and stays; and a clip
        // that carries none keeps whatever it has (a sidecar's, a track's), since this file has nothing better.
        const place = placeByHand(now) ? null : info.place;
        await tx.photo.update({
          where: { id: photo.id },
          data: {
            status: "READY",
            contentHash,
            kind: "VIDEO",
            ...(place ? { lat: place.lat, lng: place.lng, altitude: place.altitude, gpsSource: "EXIF" as const } : {}),
            width: out.width,
            height: out.height,
            durationS: out.durationS ?? info.durationS,
            renditions,
            videoRenditions,
            // New files under the same names: their addresses move (see photoUrl).
            imageVersion: { increment: 1 },
            ...(keepDate ? (keptZone === null ? {} : { tzOffsetMin: keptZone }) : { takenAt: instant, takenAtSource, tzOffsetMin: zoned }),
            tripId,
            activityId: filing.activityId,
            activitySetById: filing.activitySetById,
            camera: info.videoCodec ? `${info.videoCodec}${info.hdr ? " HDR" : ""}` : null,
          },
        });
      });
    }, signal);
    // What was just written has nothing to belong to.
    if (gone) return void (await forgetFilesIfGone(photo.id));
    // Follow-up jobs are best-effort here; the sweeps pick up anything the queue refused.
    await enqueueEmbedding(photo.id).catch(() => undefined);
    await enqueueFaceDetection(photo.id).catch(() => undefined);
    await enqueueAnimalDetection(photo.id).catch(() => undefined);
  } catch (err) {
    // Cut short by a shutdown: the job is retried once the worker is back, so the row is left for that run.
    if (signal?.aborted && workerStopping()) throw err;
    if (signal?.aborted) {
      // Timed out: the retry may already have the row, so fail it only while it is still this run's.
      console.error(`[transcode-video] ${photo.id} timed out`);
      if (claimedAt) await db.photo.updateMany({ where: { id: photo.id, status: "PROCESSING", updatedAt: claimedAt }, data: { status: "FAILED", error: "Transcoding took too long and was stopped." } });
      await forgetFilesIfGone(photo.id);
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    // No row to fail (it was deleted for good mid-run): nothing is left to retry, and whatever this run wrote goes.
    const failed = await db.photo.updateMany({ where: { id: photo.id }, data: { status: "FAILED", error: err instanceof ClipRefused ? message.slice(0, 500) : CANNOT_CONVERT } });
    if (!failed.count && (await forgetFilesIfGone(photo.id))) return;
    console.error(`[transcode-video] ${photo.id} failed:`, message);
    throw err;
  } finally {
    if (work) await rm(work, { recursive: true, force: true });
  }
}
