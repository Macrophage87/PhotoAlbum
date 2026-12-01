/**
 * "Fill in missing dates and places": the phone sends its own copy of a photograph the album has without a date or a
 * place, and the album takes what it is missing from that file.
 *
 * The file never becomes a photograph of its own, whatever happens. It is kept aside only while it is looked at;
 * if its pixels are not exactly the album's photograph's (src/lib/media/pixel-hash.ts) it is thrown away and nothing
 * is added. So a phone that guessed wrong — or anybody sending the album a pile of files this way — cannot add a
 * single photograph to it. When it is the same picture, the album's copy takes only what it lacks
 * (src/lib/media/same-photo.ts): never a date or a place somebody set, never another trip, and the photograph stays
 * whoever's it was. If the phone's file is the richer original it is kept in place of the stripped one, which stays
 * beside it; a PhotoMerge row records who added what, and when.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import type { Prisma } from "@/generated/prisma/client";
import type { TakenAtSource } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { localFileOf, storage } from "@/lib/storage";
import { cameraLabel, readExif, resolveTakenAt } from "@/lib/images/exif";
import { heicSource, heicToJpegBuffer, isHeic } from "@/lib/images/heic";
import { withHeavyLock } from "@/lib/jobs/heavy-lock";
import { pixelHashOf } from "@/lib/media/pixel-hash";
import { foldFile, mergeOutcomeWord, type IncomingFile } from "@/lib/media/same-photo";
import { NO_PIXEL_HASH } from "@/lib/jobs/handlers/pixel-hash-sweep";

/** Where a file waits while it is looked at; nothing else is ever kept here. */
export const FILL_IN_FOLDER = "fill-in";

const WEAK_DATE = ["FILE_MTIME", "UPLOAD_TIME", "FILE_NAME", "EXIF_CREATED"];

export type FillInAnswer =
  | { filled: true; photoId: string; outcome: "details-added"; details: string[]; reason?: undefined }
  | { filled: false; photoId: string; outcome?: "already-complete"; details?: string[]; reason: "not-same-picture" | "already-complete" | "not-found" };

/** What the "fill in" list offers: a photograph with no date the camera gave it, or no place at all (and none removed by hand). */
export function lacksDetails(p: { takenAt: Date | null; takenAtSource: string | null; lat: number | null; lng: number | null; placeSetById: string | null }): { date: boolean; place: boolean } {
  const date = p.takenAt === null || p.takenAtSource === null || WEAK_DATE.includes(p.takenAtSource);
  // A place somebody took away on purpose is not missing.
  const place = (p.lat === null || p.lng === null) && p.placeSetById === null;
  return { date, place };
}

/** The Prisma filter for the same thing, so the list and the check agree. */
export const LACKS_DETAILS: Prisma.PhotoWhereInput = {
  OR: [
    { takenAt: null },
    { takenAtSource: null },
    { takenAtSource: { in: WEAK_DATE as TakenAtSource[] } },
    { lat: null, placeSetById: null },
    { lng: null, placeSetById: null },
  ],
};

/** One at a time: each is a full decode of a photograph, and a phone may send dozens in a row. */
let tail: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(fn, fn);
  tail = run.catch(() => undefined);
  return run;
}

/**
 * Take what the photograph `photoId` lacks from `body`, a file the phone believes is the same picture. `maxBytes`
 * is the usual upload limit for its type. Throws only what storing it throws (too big, the disk full); every other
 * outcome is an answer.
 */
export async function fillInFrom(photoId: string, body: Readable, file: { name: string; mime: string; ext: string; maxBytes: number; byId: string }): Promise<FillInAnswer> {
  const photo = await db.photo.findFirst({
    where: { id: photoId, kind: "PHOTO", status: "READY", trashedAt: null },
    select: { id: true, takenAt: true, takenAtSource: true, lat: true, lng: true, placeSetById: true, pixelHash: true, storageKey: true, originalPath: true, mimeType: true, originalName: true, trip: { select: { timezone: true } } },
  });
  if (!photo) return { filled: false, photoId, reason: "not-found" };
  const lacks = lacksDetails(photo);
  if (!lacks.date && !lacks.place) return { filled: false, photoId, outcome: "already-complete", details: [], reason: "already-complete" };

  const store = storage();
  const folder = `${FILL_IN_FOLDER}/${randomUUID()}`;
  const key = `${folder}/original.${file.ext}`;
  try {
    const digest = createHash("sha256");
    const { bytes } = await store.putStream(key, body, { maxBytes: file.maxBytes, onChunk: (chunk: Buffer) => digest.update(chunk) });
    const contentHash = digest.digest("hex");

    return await oneAtATime(() =>
      withHeavyLock(async () => {
        const local = await localFileOf(store, key);
        if (!local) throw new Error("fill-in requires a storage driver with local paths");
        const heic = isHeic(file.mime, file.name);
        const theirs = await pixelHashOf(heic ? await heicToJpegBuffer(local) : local);
        let ours = photo.pixelHash && photo.pixelHash !== NO_PIXEL_HASH ? photo.pixelHash : null;
        if (!ours && photo.pixelHash !== NO_PIXEL_HASH) {
          // Not worked out yet by the background job: done now, and kept.
          const original = await localFileOf(store, photo.originalPath);
          ours = original ? await pixelHashOf(isHeic(photo.mimeType, photo.originalName) ? await heicSource(store, photo.storageKey, original) : original) : null;
          await db.photo.updateMany({ where: { id: photo.id, pixelHash: null }, data: { pixelHash: ours ?? NO_PIXEL_HASH } });
        }
        if (!theirs || !ours || theirs !== ours) return { filled: false as const, photoId, reason: "not-same-picture" as const };

        const exif = await readExif(local);
        const resolved = resolveTakenAt(exif, photo.trip?.timezone ?? null);
        const hasGps = exif.lat !== null && exif.lng !== null;
        const incoming: IncomingFile = {
          id: folder.split("/")[1],
          caption: null, title: null, context: null,
          takenAt: resolved?.takenAt ?? null,
          takenAtSource: resolved?.source ?? null,
          tzOffsetMin: resolved?.tzOffsetMin ?? null,
          dateSetById: null,
          lat: hasGps ? exif.lat : null,
          lng: hasGps ? exif.lng : null,
          placeName: null,
          gpsSource: hasGps ? "EXIF" : null,
          placeSetById: null,
          // A file sent only to fill in details says nothing about which trip it belongs on.
          tripId: null, activityId: null, activitySetById: null,
          createdAt: new Date(),
          status: "READY",
          uploaderId: file.byId,
          originalName: file.name,
          mimeType: file.mime,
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
          },
          originalPath: key,
          contentHash,
          sizeBytes: bytes,
          rowId: null,
        };
        Object.assign(incoming, { altitude: hasGps ? exif.altitude : null });
        const merged = await foldFile(photo.id, incoming);
        // The two files say they were taken at different moments or places: not the same photograph after all.
        if (!merged) return { filled: false as const, photoId, reason: "not-same-picture" as const };
        const outcome = mergeOutcomeWord(merged.details);
        return outcome === "details-added"
          ? { filled: true as const, photoId, outcome, details: merged.details }
          : { filled: false as const, photoId, outcome, details: [], reason: "already-complete" as const };
      }),
    );
  } finally {
    // Whatever was not kept as the photograph's original goes, every time.
    await store.deletePrefix(folder).catch((err) => console.error(`[fill-in] could not remove ${folder}`, err));
  }
}
