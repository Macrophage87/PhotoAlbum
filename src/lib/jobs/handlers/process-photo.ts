import { stat } from "node:fs/promises";
import { db } from "@/lib/db";
import { localFileOf, storage } from "@/lib/storage";
import { publicScanCopy } from "@/lib/scans/public-copy";
import { cameraLabel, readExif, resolveDigitizedTakenAt, resolveTakenAt, type TakenAtResolution } from "@/lib/images/exif";
import { resolveFilenameTakenAt } from "@/lib/images/filename-date";
import { timezoneForCoords } from "@/lib/geo/tz";
import { sha256File } from "@/lib/media/hash";
import { heicSource, heicToJpegBuffer, isHeic } from "@/lib/images/heic";
import { makeRenditionsSafely, type RenderTurn } from "@/lib/images/renditions";
import { isPermanentImageError, plainImageError } from "@/lib/images/limits";
import { applyPhotoInstant } from "@/lib/photos/apply-date";
import { readGPano } from "@/lib/images/panorama-read";
import { editsOf } from "@/lib/images/edits";
import { guessMayFileOn, pickTripByDay, whoWasThere } from "@/lib/photos/assign";
import { pickTripByCoverage } from "@/lib/photos/trip-by-coverage";
import { activityFor } from "@/lib/activities/reassign";
import { dateByHand, dateMovedSince, lockedPhoto, offsetForKeptDate, placeByHand, tripChangedSinceQueued } from "@/lib/photos/member-owned";
import { localDayFromOffset, offsetMinutesInZone, photoOffsetMin } from "@/lib/time/local-day";
import { enqueue } from "../boss";
import { QUEUES, type ProcessPhotoJob } from "../queues";
import { enqueueEmbedding } from "./embed-photo";
import { enqueueFaceDetection } from "./detect-faces";
import { enqueueAnimalDetection } from "./detect-animals";
import { workerStopping } from "../shutdown";
import { forgetFilesIfGone } from "@/lib/storage/sweep";
import { pixelHashOf } from "@/lib/media/pixel-hash";
import { mergeSamePicture } from "@/lib/media/same-photo";

/**
 * Turn an uploaded original into a usable photo: EXIF, timezone-correct takenAt, GPS,
 * WebP renditions, then trip/activity assignment. Idempotent: re-running overwrites.
 */
/** `signal` is pg-boss's: a run it has timed out writes nothing more, so the retry never races it. */
export async function processPhoto(job: ProcessPhotoJob, signal?: AbortSignal, opts: { finalAttempt?: boolean } = {}): Promise<void> {
  const photo = await db.photo.findUnique({ where: { id: job.photoId } });
  // Deleted for good before its job ran, or while an earlier run of it was writing renditions (its retry lands here).
  if (!photo) return void (await forgetFilesIfGone(job.photoId));
  // Still PROCESSING on the last try: both runs before this one died without a word while working on it, which is what
  // running the server out of memory looks like. A third would most likely take the website down with it again. A run
  // that was only waiting its turn behind other heavy work, or that a restart stopped, puts the row back to PENDING
  // (see `turn` and the catch below), so it is not counted.
  if (opts.finalAttempt && photo.status === "PROCESSING") {
    console.error(`[process-photo] ${photo.id} stopped the worker twice; not trying it again`);
    await db.photo.update({ where: { id: photo.id }, data: { status: "FAILED", error: "This item stopped the server twice while it was being processed, so it was not tried again. Tell an admin." } });
    return;
  }
  // A clip is made by the transcoder; sharp cannot read a frame of it, so the photo path would only mark it failed.
  if (photo.kind === "VIDEO") {
    await enqueue(QUEUES.transcodeVideo, { photoId: photo.id, tripId: job.tripId ?? photo.tripId }, { singletonKey: `transcode:${photo.id}` });
    return;
  }
  // Moved to another trip, or taken off one, while the job waited: the row's trip stands.
  const tripHeld = tripChangedSinceQueued(job, photo);
  // The stamp marks the row as this run's: a retry of a timed-out run stamps it again.
  let { updatedAt: claimedAt } = await db.photo.update({ where: { id: photo.id }, data: { status: "PROCESSING", error: null }, select: { updatedAt: true } });
  // A large picture waits for the heavy-work lock, behind a video's transcode perhaps. Meanwhile the row says it is
  // waiting rather than being worked on, and the job's signal ends the wait when pg-boss times the job out: a run
  // stopped there leaves the row PENDING for the retry, rather than FAILED as too long or counted as a crash.
  const turn: RenderTurn = {
    signal,
    beforeWait: async () => void (await db.photo.updateMany({ where: { id: photo.id, status: "PROCESSING", updatedAt: claimedAt }, data: { status: "PENDING" } })),
    onTurn: async () => {
      claimedAt = (await db.photo.update({ where: { id: photo.id }, data: { status: "PROCESSING" }, select: { updatedAt: true } })).updatedAt;
    },
  };

  try {
    const store = storage();
    const localPath = await localFileOf(store, photo.originalPath);
    if (!localPath) throw new Error("process-photo requires a storage driver with local paths");

    // A 3D scan has no pixels to read or render: it is dated by the file itself, filed on a trip by that date, and
    // otherwise kept exactly as it arrived. A poster for the grids comes later, from the first member to open it.
    if (photo.kind === "SCAN") {
      // The copy visitors are given, without what the app wrote into the file; made again on first request if this fails.
      await publicScanCopy(photo).catch(() => null);
      // That copy streams the whole file, which for a splat is gigabytes: the date is judged from the row as it is
      // now. Deleted for good meanwhile, the copy just made has nothing to belong to.
      const scan = await db.photo.findUnique({ where: { id: photo.id } });
      if (!scan) return void (await forgetFilesIfGone(photo.id));
      // Taken off its trip meanwhile: only the date and status are written, not filed onto a trip again by the date.
      // One moved to another trip is still filed onto that trip's activity by its date (its trip is kept either way).
      const held = scan.tripId === null && (tripHeld || scan.tripId !== photo.tripId);
      // With no offset of its own, an instant is read on its trip's clock (see `photoOffsetMin`), never as UTC.
      const zone = scan.tripId ? (await db.trip.findUnique({ where: { id: scan.tripId }, select: { timezone: true } }))?.timezone : null;
      // A date somebody gave it (by hand, or Google's own record) is kept: the file's modified time is only a guess.
      if (vouchedDate(scan)) {
        await db.photo.update({ where: { id: scan.id }, data: { status: "READY" } });
        if (!held) await applyPhotoInstant(scan, scan.takenAt!, photoOffsetMin(scan.takenAt!, scan.tzOffsetMin, zone), scan.takenAtSource!, scan.dateSetById, { geotag: false });
        return;
      }
      const mtimeHeader = (scan.exif as { fileLastModified?: number } | null)?.fileLastModified;
      const s = mtimeHeader && Number.isFinite(mtimeHeader) ? null : await stat(localPath).catch(() => null);
      const takenAt = mtimeHeader && Number.isFinite(mtimeHeader) ? new Date(mtimeHeader) : s ? s.mtime : scan.createdAt;
      const takenAtSource = mtimeHeader && Number.isFinite(mtimeHeader) ? "FILE_MTIME" : s ? "FILE_MTIME" : "UPLOAD_TIME";
      const tzOffsetMin = photoOffsetMin(takenAt, scan.tzOffsetMin, zone);
      await db.photo.update({ where: { id: scan.id }, data: { status: "READY", takenAt, takenAtSource, tzOffsetMin } });
      if (!held) await applyPhotoInstant(scan, takenAt, tzOffsetMin, takenAtSource, null, { geotag: false });
      return;
    }

    // Posters of external videos carry no EXIF worth trusting and their date and trip were set by the member:
    // make renditions and stop, never touching dates, GPS or trip assignment.
    if (job.mode === "renditions" || photo.kind === "EXTERNAL_VIDEO") {
      // Also the path a darkroom edit takes: the renditions are made again from the untouched original with the
      // current instructions on them, which is what makes an edit undoable by simply forgetting it.
      const from = isHeic(photo.mimeType, photo.originalName) ? await heicSource(store, photo.storageKey, localPath) : localPath;
      const gpano = photo.kind === "PHOTO" ? await readGPano(localPath) : null;
      const { width, height, renditions, panorama } = await makeRenditionsSafely(from, photo.storageKey, (key, buf) => store.putBuffer(key, buf), editsOf(photo.edits), gpano, turn);
      signal?.throwIfAborted();
      await db.photo.update({ where: { id: photo.id }, data: { status: "READY", width, height, renditions, panorama, panoProjection: gpano?.projection ?? null, imageVersion: { increment: 1 } } });
      await enqueueEmbedding(photo.id);
      await enqueueFaceDetection(photo.id);
      await enqueueAnimalDetection(photo.id);
      return;
    }

    // 1. Source pixels (HEIC may need conversion)
    let source: string | Buffer = localPath;
    if (isHeic(photo.mimeType, photo.originalName)) {
      source = await heicToJpegBuffer(localPath);
      await store.putBuffer(`${photo.storageKey}/original-converted.jpg`, source);
    }

    // 2. EXIF from the original file (conversion can strip it)
    const exif = await readExif(localPath);

    // 3. Trip candidates: the row's trip wins (the job's is only what the row said when it was queued), otherwise
    // match by the photo's wall-clock day — unless a member took it off its trip while the job waited.
    let trip = photo.tripId ? await db.trip.findUnique({ where: { id: photo.tripId, deletingAt: null } }) : null;
    // The name is read only when the file itself says nothing: a phone's IMG_20250812_143015 is the capture time,
    // where the file's modified time is usually just when it was copied onto something.
    // In order of how much each can be trusted: when the shutter fired, then the capture time in the file's name,
    // then DateTimeDigitized — which an editor may have rewritten to the day it exported the file, so it comes last
    // of the readable sources and is recorded under its own name rather than as the camera's word.
    const resolveIn = (timezone: string | null) => {
      let r =
        resolveTakenAt(exif, timezone) ??
        resolveFilenameTakenAt(photo.originalName, timezone) ??
        resolveDigitizedTakenAt(exif, timezone);
      // A Takeout sidecar's date is authoritative (Google's own record of the capture time); EXIF supplies the zone.
      if (photo.takenAtSource === "SIDECAR" && photo.takenAt) r = sidecarResolution(photo.takenAt, r, exif, timezone, photo.gpsSource === "SIDECAR" ? { lat: photo.lat, lng: photo.lng } : null);
      // A date a member set by hand is their answer to "the camera was wrong": re-reading the camera does not undo it.
      if (photo.takenAtSource === "MANUAL" && photo.takenAt) {
        const tzOffsetMin = photoOffsetMin(photo.takenAt, photo.tzOffsetMin, timezone);
        r = { takenAt: photo.takenAt, tzOffsetMin, source: "MANUAL", wallDay: localDayFromOffset(photo.takenAt, tzOffsetMin) };
      }
      return r;
    };
    let resolved = resolveIn(trip?.timezone ?? null);
    // On none of the uploader's trips' days at all (a ride on the last evening that runs past midnight): the trip out
    // on an activity or a track at that moment is chosen once the row is locked (step 6), from what is there then.
    type Candidate = { id: string; startDate: Date; endDate: Date; timezone: string };
    let dayless: { candidates: Candidate[]; inZone: (timezone: string) => Pick<TakenAtResolution, "takenAt" | "tzOffsetMin" | "source"> | null } | null = null;
    if (!trip && resolved && !tripHeld) {
      // Only trips this member was on, where anybody said who was on them; a clock cannot tell two families apart.
      const candidates = await db.trip.findMany({ where: { deletingAt: null, ...whoWasThere(photo.uploaderId) }, select: { id: true, startDate: true, endDate: true, timezone: true, visibility: true } });
      const day = resolved.wallDay;
      const match = pickTripByDay(candidates, day);
      // A clock with no zone of its own is read in each trip's zone.
      if (!candidates.some((c) => pickTripByDay([c], day))) dayless = { candidates, inZone: (timezone) => resolveIn(timezone) };
      // Only onto a members-only trip: the album's own guess never puts a photograph where the public or a link can
      // see it (see `guessMayFileOn`); it stays without a trip for its uploader to file.
      if (match && guessMayFileOn(match)) {
        trip = await db.trip.findUnique({ where: { id: match.id } });
        // Re-resolve now that we know the trip's zone (matters when EXIF has no offset and no GPS).
        if (resolved.source === "TRIP_TZ") resolved = resolveTakenAt(exif, trip?.timezone ?? null);
        else if (resolved.source === "FILE_NAME") resolved = resolveFilenameTakenAt(photo.originalName, trip?.timezone ?? null);
        else if (resolved.source === "EXIF_CREATED") resolved = resolveDigitizedTakenAt(exif, trip?.timezone ?? null);
        else if (resolved.source === "SIDECAR" && photo.takenAt) resolved = sidecarResolution(photo.takenAt, resolveTakenAt(exif, trip?.timezone ?? null), exif, trip?.timezone ?? null, photo.gpsSource === "SIDECAR" ? { lat: photo.lat, lng: photo.lng } : null);
      }
    }

    // 4. takenAt fallbacks when EXIF has no date
    let takenAt = resolved?.takenAt ?? null;
    let tzOffsetMin = resolved?.tzOffsetMin ?? null;
    let takenAtSource = resolved?.source ?? null;
    const mtimeHeader = (photo.exif as { fileLastModified?: number } | null)?.fileLastModified;
    if (!takenAt) {
      if (mtimeHeader && Number.isFinite(mtimeHeader)) {
        takenAt = new Date(mtimeHeader);
        takenAtSource = "FILE_MTIME";
      } else {
        const s = await stat(localPath).catch(() => null);
        takenAt = s ? s.mtime : photo.createdAt;
        takenAtSource = s ? "FILE_MTIME" : "UPLOAD_TIME";
      }
      // No camera zone to go on: interpret the instant in the trip zone when we know it, else in UTC.
      if (!trip && !tripHeld) {
        const candidates = await db.trip.findMany({ where: { deletingAt: null, ...whoWasThere(photo.uploaderId) }, select: { id: true, startDate: true, endDate: true, timezone: true, visibility: true } });
        // Each trip judges the instant in its own zone; still require exactly one match.
        const matches = candidates.filter((c) => pickTripByDay([c], localDayFromOffset(takenAt!, offsetMinutesInZone(takenAt!, c.timezone))));
        if (matches.length === 1 && guessMayFileOn(matches[0])) trip = await db.trip.findUnique({ where: { id: matches[0].id } });
        // On no trip's days: as above, once the row is locked.
        const instant = takenAt, source = takenAtSource!;
        if (matches.length === 0) dayless = { candidates, inZone: (timezone) => ({ takenAt: instant, tzOffsetMin: offsetMinutesInZone(instant, timezone), source }) };
      }
      tzOffsetMin = trip ? offsetMinutesInZone(takenAt, trip.timezone) : 0;
    }

    // 5. Renditions. Google's panorama tags are read from the original file, which is the only place a camera says
    // that what looks like a wide photo is really a sweep of the whole horizon.
    const gpano = await readGPano(localPath);
    const { width, height, renditions, panorama } = await makeRenditionsSafely(source, photo.storageKey, (key, buf) => store.putBuffer(key, buf), editsOf(photo.edits), gpano, turn);
    signal?.throwIfAborted();

    const contentHash = photo.contentHash ?? (await sha256File(localPath));
    // The picture's own fingerprint, whatever the file says about it (see src/lib/media/pixel-hash.ts).
    const pixelHash = await pixelHashOf(source, signal);

    // 6. Write back. The row was read when the job started, and rendering takes a while: a member may have dated the
    // item, pinned or cleared its place, or filed it on an activity since. So the row is read again, locked, and
    // everything a member may have answered is worked out from that; what a member set is never written over.
    const settled = await db.$transaction(async (tx) => {
      const now = await lockedPhoto(tx, photo.id);
      if (!now) return null;
      // A date given (or changed) since the job read the row is newer than anything the job worked out: it stands,
      // and so does the trip it put the item on. A date a member set before is kept as it is, too (the job read the
      // same one, so its trip still follows from it).
      const moved = dateMovedSince(photo, now);
      const keepDate = moved || dateByHand(now);
      let date = keepDate ? { takenAt: now.takenAt, tzOffsetMin: now.tzOffsetMin } : { takenAt, tzOffsetMin };
      let source = takenAtSource;
      const decides = !moved && now.tripId === photo.tripId;
      let tripId = decides ? (trip?.id ?? null) : now.tripId;
      // On no trip's days: the single trip with an activity or a track running at the instant, as the trip's
      // activities and tracks stand now. Its zone then reads a clock that has none of its own; a kept date stays.
      if (decides && !tripId && dayless) {
        const d = dayless;
        const running = await pickTripByCoverage(d.candidates, now.uploaderId, (c) => (keepDate ? { takenAt: now.takenAt, source: now.takenAtSource } : d.inZone(c.timezone)), tx);
        const inZone = running && !keepDate ? d.inZone(running.timezone) : null;
        if (running) tripId = running.id;
        if (inZone) {
          date = { takenAt: inZone.takenAt, tzOffsetMin: inZone.tzOffsetMin };
          source = inZone.source;
        }
      }
      // Activity assignment within the trip. A member who uploaded this into an activity, or put it there (or took it
      // off) by hand, has already answered the question — the time window does not get to overrule them.
      const filing = await activityFor(now, tripId, date.takenAt, tx);
      // A kept date with no zone recorded still gets its trip's; the date itself stays as the member set it.
      const keptZone = keepDate ? await offsetForKeptDate(tx, now, tripId) : null;
      // A place a member pinned, or took away, is theirs: the file's own GPS does not come back over it, and none of
      // the place is written at all.
      const byHand = placeByHand(now);
      const hasGps = !byHand && exif.lat !== null && exif.lng !== null;
      // A position the album did not read out of this file: Google's sidecar, or the helper's guess at the place.
      // Both survive a re-process, since re-reading the same file will not produce a better one.
      const keptGps = (now.gpsSource === "SIDECAR" || now.gpsSource === "ESTIMATE") && now.lat !== null && now.lng !== null;
      await tx.photo.update({
        where: { id: photo.id },
        data: {
          status: "READY",
          width,
          height,
          ...(keepDate ? (keptZone === null ? {} : { tzOffsetMin: keptZone }) : { takenAt: date.takenAt, takenAtSource: source, tzOffsetMin: date.tzOffsetMin }),
          ...(byHand
            ? {}
            : {
                lat: hasGps ? exif.lat : keptGps ? now.lat : null,
                lng: hasGps ? exif.lng : keptGps ? now.lng : null,
                altitude: hasGps ? exif.altitude : null,
                gpsSource: hasGps ? "EXIF" : keptGps ? now.gpsSource : null,
              }),
          contentHash,
          pixelHash,
          camera: cameraLabel(exif),
          lens: exif.lens,
          exif: {
            exposureTime: exif.exposureTime,
            fNumber: exif.fNumber,
            iso: exif.iso,
            focalLength: exif.focalLength,
            orientation: exif.orientation,
            offsetTimeOriginal: exif.offsetTimeOriginal,
            dateTimeOriginal: exif.dateTimeOriginal,
            ...(mtimeHeader && Number.isFinite(mtimeHeader) ? { fileLastModified: mtimeHeader } : {}),
          },
          renditions,
          // New pictures under the same file names: their addresses move (see photoUrl), whatever else changed.
          imageVersion: { increment: 1 },
          panorama,
          panoProjection: gpano?.projection ?? null,
          tripId,
          activityId: filing.activityId,
          activitySetById: filing.activitySetById,
        },
      });
      // A place a member pinned or cleared is not a gap for a track to fill: geotagging passes it by.
      return { tripId, takenAt: date.takenAt, positioned: byHand || hasGps || (keptGps && now.gpsSource === "SIDECAR") };
    });
    // Deleted for good while it was being rendered: what was just written has nothing to belong to.
    if (!settled) return void (await forgetFilesIfGone(photo.id));

    // A fresh upload (never processed before) that is a picture the album already has, in another wrapper: what it
    // knows that the album's copy does not is added there, and it goes (src/lib/media/same-photo.ts).
    // A fold that cannot be done now leaves the upload as a photograph of its own, which is all it would have been.
    const merged = pixelHash && photo.renditions === null ? await mergeSamePicture(photo.id).catch((err) => void console.error(`[process-photo] ${photo.id} could not be folded into the same picture`, err)) : null;
    if (merged) return;

    await enqueueEmbedding(photo.id);
    await enqueueFaceDetection(photo.id);
    await enqueueAnimalDetection(photo.id);

    // 7. Position GPS-less photos from any track covering that moment (handler lands in Phase 5). A place the helper
    // guessed at does not count as positioned: a track that covers the moment is better than a guess.
    if (settled.tripId && !settled.positioned && settled.takenAt) {
      await enqueue(QUEUES.geotagPhotos, { tripId: settled.tripId }, { singletonKey: `geotag:${settled.tripId}`, singletonSeconds: 10, singletonNextSlot: true });
    }
  } catch (err) {
    // Cut short by a shutdown: the job is retried once the worker is back, so the row is put back to waiting for that
    // run (where it is still this run's). A restart is not a crash, and the final-attempt rule above must not count it.
    if (signal?.aborted && workerStopping()) {
      await db.photo.updateMany({ where: { id: photo.id, status: "PROCESSING", updatedAt: claimedAt }, data: { status: "PENDING" } }).catch(() => undefined);
      throw err;
    }
    if (signal?.aborted) {
      // Timed out. Rendering cannot be interrupted, so the retry may already have the row (or have finished it):
      // fail it only while it is still this run's.
      console.error(`[process-photo] ${photo.id} timed out`);
      await db.photo.updateMany({ where: { id: photo.id, status: "PROCESSING", updatedAt: claimedAt }, data: { status: "FAILED", error: "Processing took too long and was stopped." } });
      await forgetFilesIfGone(photo.id);
      throw err;
    }
    const message = plainImageError(err);
    // No row to fail (it was deleted for good mid-run, which is also what failed the write): nothing is left to retry,
    // and whatever this run wrote goes.
    const failed = await db.photo.updateMany({ where: { id: photo.id }, data: { status: "FAILED", error: message.slice(0, 500) } });
    if (!failed.count && (await forgetFilesIfGone(photo.id))) return;
    console.error(`[process-photo] ${photo.id} failed:`, message);
    // A picture too big to open, or not a picture at all, fails the same way every time: retrying it only spends the
    // server's memory again. It stays FAILED with the reason, and Re-process is there once anything changes.
    if (isPermanentImageError(err)) return;
    throw err;
  }
}

/** A date somebody vouched for — a member by hand, or Google's sidecar — which reading the file again must not replace. */
function vouchedDate(photo: { takenAt: Date | null; takenAtSource: string | null }): boolean {
  return photo.takenAt !== null && (photo.takenAtSource === "MANUAL" || photo.takenAtSource === "SIDECAR");
}

/**
 * Keep a sidecar's instant and work out its zone: the EXIF offset when present, else the zone at the sidecar's or
 * EXIF's position, else the trip's zone, else UTC.
 */
function sidecarResolution(takenAt: Date, fromExif: TakenAtResolution | null, exif: { lat: number | null; lng: number | null }, tripTimezone: string | null, sidecarGps: { lat: number | null; lng: number | null } | null): TakenAtResolution {
  let tzOffsetMin: number;
  if (fromExif?.source === "EXIF_OFFSET") tzOffsetMin = fromExif.tzOffsetMin;
  else {
    const lat = sidecarGps?.lat ?? exif.lat;
    const lng = sidecarGps?.lng ?? exif.lng;
    const zone = (lat !== null && lng !== null ? timezoneForCoords(lat, lng) : null) ?? tripTimezone ?? "UTC";
    tzOffsetMin = offsetMinutesInZone(takenAt, zone);
  }
  return { takenAt, tzOffsetMin, source: "SIDECAR", wallDay: localDayFromOffset(takenAt, tzOffsetMin) };
}
