/**
 * The same picture, sent again in a different wrapper.
 *
 * Somebody puts a photo in through the website, which (or whose phone) strips its date and place; later the phone
 * app sends the original, with them. The files differ, so the byte check at upload lets it in; their pixels do not
 * (`pixelHash`, see ./pixel-hash.ts). Rather than show the photograph twice, the new upload is folded into the one
 * already in the album: whatever details the album's copy lacks and the new file has — the date and its clock, the
 * place, the camera, a real file name — are added to it, nothing it already has is written over, and the new row
 * goes. The photograph stays its first uploader's; its trip moves only when it had none. When the new file is the
 * richer original it becomes the one kept, so a download carries the date and place.
 *
 * Only an exact pixel match is folded, never a merely similar picture, and only a fresh upload is folded into an
 * older photograph: two photographs already in the album are never merged by this. A match in the trash is not a
 * match (the upload is kept on its own, as for the byte check).
 */
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { NOT_TRASHED } from "@/lib/photos/trash";
import { planFold, keeperOf, type FoldablePhoto } from "@/lib/photos/fold-duplicates";
import { guessMayFileOn, whoWasThere } from "@/lib/photos/assign";
import { applyPhotoInstant, requestGeotag } from "@/lib/photos/apply-date";
import { forgetFilesIfGone } from "@/lib/storage/sweep";
import { canEditMedia } from "@/lib/auth/ownership";
import { bumpItemVersions } from "@/lib/arrange/collection";
import { rejudgeLater } from "@/lib/annotation/rejudge";
import type { TakenAtSource } from "@/generated/prisma/enums";

/** What the album's copy gained: "date", "place", "trip", "camera", "name", "original" and any words (caption, title, notes). */
export type MergeOutcome = { intoId: string; details: string[] };

/** "details-added" when anything was added, "already-complete" when the album's copy had it all. */
export function mergeOutcomeWord(details: string[]): "details-added" | "already-complete" {
  return details.length ? "details-added" : "already-complete";
}

export type SamePicture = FoldablePhoto & {
  uploaderId: string;
  originalName: string;
  mimeType: string;
  camera: string | null;
  lens: string | null;
  exif: Prisma.JsonValue | null;
};

export type SamePicturePlan = {
  /** What to write on the album's copy. */
  data: Record<string, unknown>;
  details: string[];
  /** The new file carries a date or place the stored original does not: keep it instead. */
  swapOriginal: boolean;
  /** The date changed and the trip did not come with it: file it by its date again (trip, activity, track pin). */
  refileByDate: boolean;
};

/**
 * Two files whose own records say they were taken at different moments, or in different places, are two photographs
 * whatever their pixels say: a lens cap's black frame twice, the same screen captured twice. Only what each file says
 * of itself counts here (its shutter time as written, its own GPS); a date or place a member set is not the file's.
 */
export function differentCaptures(keeper: SamePicture, copy: SamePicture): boolean {
  const a = asRecord(keeper.exif).dateTimeOriginal;
  const b = asRecord(copy.exif).dateTimeOriginal;
  if (typeof a === "string" && typeof b === "string" && a.trim() !== b.trim()) return true;
  const far = (x: number | null, y: number | null) => x !== null && y !== null && Math.abs(x - y) > 0.001;
  return keeper.gpsSource === "EXIF" && copy.gpsSource === "EXIF" && (far(keeper.lat, copy.lat) || far(keeper.lng, copy.lng));
}

/**
 * What the album's copy takes from the new file. Built on the byte-identical fold's rules (`planFold`): only what is
 * missing, or held on weaker grounds than the new file's own (a date guessed from the file's modified time, a place
 * worked out from a track), and nothing a member set. `tripAllowed`: whether the new file's trip may be taken when
 * the album's copy has none (see `mayTakeTrip`).
 */
export function planSamePicture(keeper: SamePicture, copy: SamePicture, tripAllowed: boolean): SamePicturePlan {
  const fold = planFold(keeper, copy);
  const data = { ...fold.data };
  const filled = fold.filled.filter((f) => f !== "place removed");
  // A fresh upload has had no place removed by hand, but should one ever claim to, nothing is taken away here.
  if (fold.filled.includes("place removed")) for (const k of ["lat", "lng", "altitude", "gpsSource", "placeName", "placeSetById"]) delete data[k];
  if (!tripAllowed && "tripId" in data) {
    delete data.tripId;
    delete data.activityId;
    delete data.activitySetById;
  }
  const details: string[] = [];
  const add = (d: string) => void (details.includes(d) || details.push(d));
  for (const f of filled) {
    if (f === "trip") {
      if ("tripId" in data) add("trip");
    } else if (f === "place" || f === "place name") add("place");
    else add(f);
  }
  if ("lat" in data && data.lat !== null) data.altitude = altitudeOf(copy);

  if (!keeper.camera?.trim() && copy.camera?.trim()) {
    data.camera = copy.camera;
    add("camera");
  }
  if (!keeper.lens?.trim() && copy.lens?.trim()) {
    data.lens = copy.lens;
    add("camera");
  }
  const keeperExif = asRecord(keeper.exif);
  const copyExif = asRecord(copy.exif);
  const exif = { ...keeperExif };
  let exifFilled = false;
  for (const [k, v] of Object.entries(copyExif)) {
    if (v !== null && v !== undefined && (exif[k] === null || exif[k] === undefined)) {
      exif[k] = v;
      exifFilled = true;
    }
  }
  if (exifFilled) data.exif = exif;

  if (isGenericName(keeper.originalName) && !isGenericName(copy.originalName)) {
    data.originalName = copy.originalName;
    add("name");
  }

  const copyHasDate = Boolean(copyExif.dateTimeOriginal) && !keeperExif.dateTimeOriginal;
  const copyHasPlace = copy.gpsSource === "EXIF" && keeper.gpsSource !== "EXIF";
  const swapOriginal = copy.mimeType === keeper.mimeType && (copyHasDate || copyHasPlace);
  if (swapOriginal) add("original");

  const refileByDate = "takenAt" in data && !("tripId" in data);
  return { data, details, swapOriginal, refileByDate };
}

/** The altitude goes with the position it was read with; the plan's place fill does not carry it. */
function altitudeOf(p: SamePicture): number | null {
  return (p as SamePicture & { altitude?: number | null }).altitude ?? null;
}

function asRecord(v: Prisma.JsonValue | null): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/**
 * A name that says nothing about the photograph: what a browser, a messenger or a share sheet calls a file it has
 * no name for. The real one ("IMG_20240506_070809.jpg", "Beach.jpg") is worth keeping instead.
 */
export function isGenericName(name: string | null | undefined): boolean {
  const base = (name ?? "").trim().replace(/\.[A-Za-z0-9]{1,5}$/, "");
  if (!base) return true;
  if (/^(image|photo|picture|pic|blob|file|upload|download|untitled|unknown|screenshot)[\s_-]*(\(\d+\)|\d{0,3})$/i.test(base)) return true;
  // A random name: a UUID, a long run of hex or digits.
  if (/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(base)) return true;
  if (/^[0-9a-f]{24,}$/i.test(base) || /^\d{12,}$/.test(base)) return true;
  return false;
}

const select = {
  id: true,
  caption: true,
  title: true,
  titleByHelper: true,
  context: true,
  takenAt: true,
  takenAtSource: true,
  tzOffsetMin: true,
  dateSetById: true,
  lat: true,
  lng: true,
  altitude: true,
  placeName: true,
  gpsSource: true,
  placeSetById: true,
  tripId: true,
  activityId: true,
  activitySetById: true,
  createdAt: true,
  status: true,
  uploaderId: true,
  originalName: true,
  mimeType: true,
  camera: true,
  lens: true,
  exif: true,
  kind: true,
  pixelHash: true,
  trashedAt: true,
  storageKey: true,
  originalPath: true,
  contentHash: true,
  sizeBytes: true,
} as const;

/**
 * The new file's trip goes onto an album copy filed nowhere only when the copy's own uploader put it there, or when
 * it is a members-only trip its uploader was on: the album never files somebody's photograph where strangers can see
 * it, nor onto a trip they were not on.
 */
async function mayTakeTrip(keeperUploaderId: string, copy: { uploaderId: string; tripId: string | null }): Promise<boolean> {
  if (!copy.tripId) return false;
  if (copy.uploaderId === keeperUploaderId) return true;
  const trip = await db.trip.findFirst({ where: { id: copy.tripId, deletingAt: null, ...whoWasThere(keeperUploaderId) }, select: { visibility: true } });
  return Boolean(trip && guessMayFileOn(trip));
}

/**
 * The older, finished, not-trashed photograph with exactly the same pixels, if there is one. One that is the very
 * same file (`contentHash`) is left to the byte check and the admin's duplicate folding, which trash rather than
 * remove: this is only for the same picture in a different file.
 */
export async function samePictureFor(photoId: string, pixelHash: string, createdAt: Date, contentHash: string | null) {
  const found = await db.photo.findMany({
    where: {
      pixelHash, id: { not: photoId }, kind: "PHOTO", status: "READY", createdAt: { lte: createdAt }, ...NOT_TRASHED,
      ...(contentHash ? { OR: [{ contentHash: null }, { contentHash: { not: contentHash } }] } : {}),
    },
    select: { id: true, createdAt: true, status: true },
  });
  const older = found.filter((p) => p.createdAt < createdAt || p.id < photoId);
  return older.length ? keeperOf(older) : null;
}

/**
 * Fold a freshly processed upload into the photograph with the same pixels, if the album already has one. Returns
 * what happened, or null when there is no such photograph (the upload then stays as it is). The upload's row is
 * removed, with its files; a `PhotoMerge` row says where it went, so the phone asking after it hears.
 */
export async function mergeSamePicture(copyId: string): Promise<MergeOutcome | null> {
  const copy = await db.photo.findUnique({ where: { id: copyId }, select });
  if (!copy || !copy.pixelHash || copy.kind !== "PHOTO" || copy.trashedAt) return null;
  const found = await samePictureFor(copy.id, copy.pixelHash, copy.createdAt, copy.contentHash);
  if (!found) return null;
  return foldInto(found.id, copy.id);
}

/** The new file: a fresh upload's row (`rowId`), or a file only, which never becomes a photograph (fill in only). */
export type IncomingFile = SamePicture & { originalPath: string; contentHash: string | null; sizeBytes: number; rowId: string | null };

/** Fold the upload `copyId` into `keeperId`, which the caller has established is the same picture. */
export async function foldInto(keeperId: string, copyId: string): Promise<MergeOutcome | null> {
  const copy = await db.photo.findUnique({ where: { id: copyId }, select });
  if (!copy || copy.trashedAt) return null;
  return foldFile(keeperId, { ...(copy as SamePicture), originalPath: copy.originalPath, contentHash: copy.contentHash, sizeBytes: copy.sizeBytes, rowId: copy.id });
}

/**
 * Add what `incoming` knows that the photograph `keeperId` lacks (the caller has established they are the same
 * picture). A row of its own is removed, with a `PhotoMerge` saying where it went; a file only is left where it is
 * for its caller to delete, unless it became the stored original. Null when nothing was done: the photograph is gone
 * or in the trash, or the two files say they were taken at different moments or places.
 */
export async function foldFile(keeperId: string, incoming: IncomingFile): Promise<MergeOutcome | null> {
  const store = storage();
  const keeper0 = await db.photo.findUnique({ where: { id: keeperId }, select });
  if (!keeper0 || keeper0.trashedAt || keeper0.kind !== "PHOTO") return null;
  if (differentCaptures(keeper0 as SamePicture, incoming)) return null;
  const tripAllowed = await mayTakeTrip(keeper0.uploaderId, incoming);
  // The upload's collections go with the photograph only when whoever sent it may put that photograph in a
  // collection at all (the rule addPhotosToCollection keeps): its own uploader, or an admin.
  const sender = await db.user.findUnique({ where: { id: incoming.uploaderId }, select: { id: true, role: true, removingAt: true } });
  const mayCollect = canEditMedia(sender, keeper0);

  // The richer file is put beside the album's copy before anything is written, so the row never names a file that
  // is not there yet. It is put back if, once the rows are locked, it turns out not to be wanted after all.
  const planned = planSamePicture(keeper0 as SamePicture, incoming, tripAllowed);
  const ext = incoming.originalPath.split(".").pop() ?? "jpg";
  const richer = planned.swapOriginal ? `${keeper0.storageKey}/original-${incoming.id}.${ext}` : null;
  if (richer) await store.move(incoming.originalPath, richer);

  let done: { plan: SamePicturePlan; keeper: typeof keeper0; oldOriginal: string | null; collected: string[] } | null = null;
  try {
    done = await db.$transaction(async (tx) => {
      const ids = [keeperId, ...(incoming.rowId ? [incoming.rowId] : [])].sort();
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Photo" WHERE id = ANY(${ids}::text[]) AND "trashedAt" IS NULL ORDER BY id FOR UPDATE`;
      if (rows.length !== ids.length) return null;
      const now = await tx.photo.findMany({ where: { id: { in: ids } }, select });
      const keeper = now.find((p) => p.id === keeperId)!;
      const copy: IncomingFile = incoming.rowId ? { ...(now.find((p) => p.id === incoming.rowId)! as SamePicture), originalPath: incoming.originalPath, contentHash: incoming.contentHash, sizeBytes: incoming.sizeBytes, rowId: incoming.rowId } : incoming;
      const plan = planSamePicture(keeper as SamePicture, copy, tripAllowed);
      const swap = plan.swapOriginal && richer !== null;
      if (!swap) plan.details = plan.details.filter((d) => d !== "original");
      const data: Record<string, unknown> = { ...plan.data };
      if (swap) Object.assign(data, { originalPath: richer, contentHash: copy.contentHash, sizeBytes: copy.sizeBytes });
      if (Object.keys(data).length) await tx.photo.update({ where: { id: keeperId }, data });
      // The original it replaces is kept, in the photograph's own folder, and the merge row names it.
      const oldOriginal = swap ? keeper.originalPath : null;
      const collected: string[] = [];
      if (copy.rowId) {
        // Wherever the upload was put (a collection chosen on the upload page), the photograph belongs instead, when
        // its sender may put it there; otherwise those choices go with the upload.
        const memberships = mayCollect ? await tx.collectionItem.findMany({ where: { photoId: copy.rowId }, select: { collectionId: true, addedById: true, position: true } }) : [];
        const held = new Set((await tx.collectionItem.findMany({ where: { photoId: keeperId }, select: { collectionId: true } })).map((m) => m.collectionId));
        for (const m of memberships) {
          if (held.has(m.collectionId)) continue;
          await tx.collectionItem.create({ data: { collectionId: m.collectionId, photoId: keeperId, position: m.position, addedById: m.addedById } });
          collected.push(m.collectionId);
        }
        await tx.photoMerge.upsert({
          where: { fromId: copy.rowId },
          create: { fromId: copy.rowId, intoId: keeperId, details: plan.details, byId: copy.uploaderId, replacedOriginal: oldOriginal },
          update: { intoId: keeperId, details: plan.details, replacedOriginal: oldOriginal },
        });
        await tx.photo.delete({ where: { id: copy.rowId } });
      } else if (plan.details.length) {
        // A file sent only to fill in details: who added what, and when, is kept the same way.
        await tx.photoMerge.create({ data: { fromId: `fill-in:${copy.id}`, intoId: keeperId, details: plan.details, byId: copy.uploaderId, replacedOriginal: oldOriginal } });
      }
      return { plan, keeper: { ...keeper, ...(data as Partial<typeof keeper>) }, oldOriginal, collected };
    });
  } finally {
    if (richer && !done?.oldOriginal) await store.move(richer, incoming.originalPath).catch((err) => console.error(`[same-photo] could not put ${incoming.id}'s file back`, err));
  }
  if (!done) return null;

  // The upload's own files (its renditions) go with its row. The stripped original the richer one replaced stays
  // where it was, beside the new one, and goes only with the photograph (PhotoMerge.replacedOriginal names it).
  if (incoming.rowId) await forgetFilesIfGone(incoming.rowId);

  // A collection or trip the photograph just joined may be seen by more people than before: its addresses move and
  // its words are judged again, as when somebody adds a photograph by hand.
  for (const collectionId of done.collected) {
    await db.collection.update({ where: { id: collectionId }, data: { updatedAt: new Date() } });
    await bumpItemVersions(collectionId);
    await rejudgeLater({ collectionId });
  }
  if (typeof done.plan.data.tripId === "string") await rejudgeLater({ tripId: done.plan.data.tripId });

  // A date the photograph now has decides its trip (when it had none, and only a members-only one), its activity,
  // and a pin worked out from a track at the old time; the day it is grouped under and the map read the row itself.
  const k = done.keeper;
  if (done.plan.refileByDate && k.takenAt && k.tzOffsetMin !== null && k.takenAtSource) {
    await applyPhotoInstant(k, k.takenAt, k.tzOffsetMin, k.takenAtSource as TakenAtSource, k.dateSetById, {});
  } else if (k.tripId && k.takenAt && (k.lat === null || k.lng === null) && done.plan.details.length) {
    await requestGeotag(k.tripId);
  }
  return { intoId: keeperId, details: done.plan.details };
}
