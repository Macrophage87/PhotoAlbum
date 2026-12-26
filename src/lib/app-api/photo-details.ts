import { z } from "zod";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import type { ViewerUser } from "@/lib/auth/viewer";
import { canEditMedia, NOT_YOURS } from "@/lib/auth/ownership";
import { readableDescription, readablePlaceGuess } from "@/lib/photos/readable-text";
import { fullSizeUrl } from "@/lib/photos/urls";
import { uploaderLabel } from "@/components/photos/toGrid";
import { favouritesFor, setFavourite, type FavouriteState } from "@/lib/favourites/queries";
import { collectionsForPhoto } from "@/lib/collections/queries";
import { formatBytes, formatTakenAt } from "@/lib/time/format";
import { trashSchema, TRASH_REASONS } from "@/lib/photos/trash";
import { refreshTextEmbedding } from "@/lib/jobs/handlers/embed-photo";
import type { Renditions } from "@/lib/images/renditions";
import type { StoredAnnotation } from "@/lib/annotation/schema";
import { saveHelperEdit } from "@/lib/annotation/edit";

/**
 * One item as the app's photo viewer describes it to a member: what the website's lightbox panel and the item's
 * page show (when and where, who added it, the camera, where it is filed, its size), the member's heart, and what
 * this member may do to it. Only members reach these routes, so every word here is a member's; nothing in this file
 * is ever answered for a visitor.
 */

export class PhotoActionError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

/** Where a date came from, in the lightbox's words. */
const SOURCE_LABEL: Record<string, string> = { EXIF_OFFSET: "from the camera", EXIF_TZLOOKUP: "from the camera", TRIP_TZ: "from the camera, in the trip's zone", SIDECAR: "from Google Photos", FILE_NAME: "from the file name", EXIF_CREATED: "from the file’s created-date tag, which may be when it was edited", FILE_MTIME: "from the file's modified time", UPLOAD_TIME: "the time it was added to the album" };

function dateSourceLabel(source: string | null, setBy: string | null): string | null {
  if (!source) return null;
  if (source !== "MANUAL") return SOURCE_LABEL[source] ?? source;
  return setBy ? `set by ${setBy}` : "set by a family member";
}

type ExifJson = { exposureTime?: number | null; fNumber?: number | null; iso?: number | null; focalLength?: number | null };

/** The exposure line the item's page shows: shutter, aperture, ISO and focal length, where the camera wrote them. */
function exposureLine(exif: unknown): string | null {
  const ex = (exif ?? {}) as ExifJson;
  const t = ex.exposureTime;
  const shutter = t ? (t >= 1 ? `${t}s` : `1/${Math.round(1 / t)}s`) : null;
  return [shutter, ex.fNumber ? `f/${ex.fNumber}` : null, ex.iso ? `ISO ${ex.iso}` : null, ex.focalLength ? `${ex.focalLength}mm` : null].filter(Boolean).join(" · ") || null;
}

const MIME: Record<string, string> = { webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", heif: "image/heif", tif: "image/tiff", avif: "image/avif", gif: "image/gif" };

/**
 * The file a member may keep on their phone: the same full-size picture the website's "Open the full-size photo"
 * gives them (their own file where nobody has edited it, else the edited copy), with a name and type to save it under.
 */
function saveable(photo: { id: string; kind: string; status: string; imageVersion: number; edits: unknown; renditions: unknown; originalName: string; mimeType: string }): { url: string; fileName: string; mime: string } | null {
  if (photo.kind !== "PHOTO" || photo.status !== "READY") return null;
  const url = fullSizeUrl(photo, true);
  if (!url) return null;
  const full = photo.edits ? (photo.renditions as Renditions | null)?.full : undefined;
  if (!full) return { url, fileName: photo.originalName, mime: photo.mimeType };
  // The edited copy is in the format the worker wrote, so it takes that ending in place of the original's.
  const ext = full.key.split(".").pop()?.toLowerCase() ?? "webp";
  const base = photo.originalName.replace(/\.[^./\\]+$/, "") || "photo";
  return { url, fileName: `${base}.${ext}`, mime: MIME[ext] ?? "image/webp" };
}

export type AppPhotoDetails = {
  id: string;
  kind: string;
  /** The item's own title, which everybody the item is shown to may read; null when it has none. */
  title: string | null;
  /**
   * The title the helper wrote from names or notes, which only members may read, when the item has none of its own.
   * For showing (as the website does) and as the greyed hint in the title box; never to be sent back as the title.
   */
  suggestedTitle: string | null;
  caption: string | null;
  /** What the website shows under "Description": the helper's text, else the notes. Kept for older copies of the app. */
  description: string | null;
  /** The notes (who, where, what was happening) a member wrote, as the website's form has them. */
  notes: string | null;
  /** The helper's description alone, null until it has written one. */
  helperDescription: string | null;
  /** "Wed, Aug 12, 2025 · 3:04 PM" on the clock where it was taken, and where that date came from. */
  taken: string | null;
  takenFrom: string | null;
  place: { name: string | null; lat: number | null; lng: number | null; estimated: boolean; guess: string | null; note: string | null; setBy: string | null } | null;
  uploadedBy: string;
  camera: string | null;
  lens: string | null;
  exposure: string | null;
  size: string;
  fileName: string;
  trip: { slug: string; title: string } | null;
  activity: string | null;
  collections: { slug: string; title: string }[];
  favourite: FavouriteState;
  /** The uploader's and an admin's: the caption, and the title too where the website's form has one. */
  canEdit: boolean;
  canEditTitle: boolean;
  /** Whether the helper's description may be changed here: by whoever may change the caption, once there is one. */
  canEditDescription: boolean;
  /** Any member may move an item to the trash, as on the website; nothing is deleted and an admin can put it back. */
  canTrash: boolean;
  trashed: boolean;
  save: { url: string; fileName: string; mime: string } | null;
  page: string;
};

const detailsSelect = {
  id: true, kind: true, status: true, uploaderId: true, title: true, membersTitle: true, caption: true, context: true, annotation: true, annotationMembersOnly: true,
  takenAt: true, tzOffsetMin: true, takenAtSource: true, lat: true, lng: true, gpsSource: true, placeName: true, placeEstimateName: true, placeEstimateNote: true, placeEstimateMembersOnly: true,
  camera: true, lens: true, exif: true, width: true, height: true, sizeBytes: true, mimeType: true, originalName: true, edits: true, renditions: true, imageVersion: true, trashedAt: true,
  uploader: { select: { name: true, email: true } }, placeSetBy: { select: { name: true, email: true } }, dateSetBy: { select: { name: true, email: true } },
  trip: { select: { slug: true, title: true, timezone: true, deletingAt: true } }, activity: { select: { title: true } },
} as const;

/** The item for one member, or null when there is no such item. */
/** The helper's description in its stored text, or null when it has written none. */
function helperDescriptionOf(annotation: unknown): string | null {
  const text = (annotation as { description?: unknown } | null)?.description;
  return typeof text === "string" && text.trim() ? text.trim() : null;
}

export async function photoDetails(user: ViewerUser, id: string): Promise<AppPhotoDetails | null> {
  const photo = await db.photo.findUnique({ where: { id }, select: detailsSelect });
  if (!photo) return null;
  const trip = photo.trip && !photo.trip.deletingAt ? photo.trip : null;
  const hasPin = photo.lat !== null && photo.lng !== null;
  const estimated = photo.gpsSource === "ESTIMATE";
  const guess = estimated ? readablePlaceGuess(photo, true) : { name: null, note: null };
  const viewer = { kind: "user" as const, user, shareTokens: new Map<string, string>() };
  const [collections, hearts] = await Promise.all([collectionsForPhoto(photo.id), favouritesFor("photo", [photo.id], viewer)]);
  const editable = canEditMedia(user, photo);
  const ownTitle = photo.title?.trim() || null;
  return {
    id: photo.id,
    kind: photo.kind,
    title: ownTitle,
    suggestedTitle: ownTitle ? null : photo.membersTitle?.trim() || null,
    caption: photo.caption?.trim() || null,
    description: readableDescription(photo, true),
    notes: photo.context?.trim() || null,
    helperDescription: helperDescriptionOf(photo.annotation),
    // On the trip's clock where the item has no offset of its own, as the item's page reads it.
    taken: photo.takenAt ? formatTakenAt(photo.takenAt, photo.tzOffsetMin, photo.trip?.timezone) : null,
    takenFrom: photo.takenAt ? dateSourceLabel(photo.takenAtSource, photo.dateSetBy ? uploaderLabel(photo.dateSetBy.name, photo.dateSetBy.email) : null) : null,
    place: hasPin || photo.placeName
      ? { name: photo.placeName, lat: photo.lat, lng: photo.lng, estimated, guess: guess.name, note: guess.note, setBy: photo.placeSetBy ? uploaderLabel(photo.placeSetBy.name, photo.placeSetBy.email) : null }
      : null,
    uploadedBy: uploaderLabel(photo.uploader?.name, photo.uploader?.email),
    camera: photo.camera,
    lens: photo.lens,
    exposure: exposureLine(photo.exif),
    size: `${photo.width ?? "?"} × ${photo.height ?? "?"} · ${formatBytes(photo.sizeBytes)}`,
    fileName: photo.originalName,
    trip: trip ? { slug: trip.slug, title: trip.title } : null,
    activity: photo.activity?.title ?? null,
    collections: collections.map((c) => ({ slug: c.slug, title: c.title })),
    favourite: hearts.get(photo.id) ?? { mine: false, count: 0 },
    canEdit: editable,
    // An embedded video's title is edited with its link on the website, so the caption is all the app offers there.
    canEditTitle: editable && photo.kind !== "EXTERNAL_VIDEO",
    canEditDescription: editable && photo.annotation != null,
    canTrash: !photo.trashedAt,
    trashed: Boolean(photo.trashedAt),
    save: photo.trashedAt ? null : saveable(photo),
    page: `/photos/${photo.id}`,
  };
}

/** The same limits as the website's form (updatePhoto in src/app/photos/[id]/actions.ts). */
export const wordsSchema = z.object({
  title: z.string().trim().max(120).optional().transform((v) => (v === undefined ? undefined : v || null)),
  caption: z.string().trim().max(1000).transform((v) => v || null),
  /** The notes (who, where, what was happening). Left out, they stay as they are; empty clears them. */
  notes: z.string().trim().max(4000).optional().transform((v) => (v === undefined ? undefined : v || null)),
  /** The helper's description, changed by hand. Left out, it stays as it is; only an item the helper has described has one. */
  description: z.string().trim().max(2000).optional(),
});

/**
 * A member's caption (and title, notes and the helper's description) for an item, saved as the website's form saves them: only by its uploader or an
 * admin; a title typed here is the member's own (`titleByHelper` false), one left as it was keeps whoever wrote it
 * (and the helper's members-only title sent back unchanged is not taken as the item's own);
 * and a change to either is re-embedded so search follows. A member's own words are theirs to show, as on the
 * website, so no name check holds them back.
 */
export async function saveWords(user: ViewerUser, id: string, words: z.infer<typeof wordsSchema>): Promise<void> {
  const photo = await db.photo.findUnique({ where: { id }, select: { uploaderId: true, kind: true, title: true, membersTitle: true, caption: true, context: true, annotation: true, tripId: true } });
  if (!photo) throw new PhotoActionError("Not found", 404);
  if (!canEditMedia(user, photo)) throw new PhotoActionError(NOT_YOURS, 403);
  const stored = photo.annotation as Partial<StoredAnnotation> | null;
  const description = words.description !== undefined && words.description !== (stored?.description ?? "").trim() ? words.description : undefined;
  if (description !== undefined && !stored) throw new PhotoActionError("The helper has not described this yet, so there is no description to change. Write what you know in the notes instead.", 400);
  // The helper's members-only title coming back word for word, on an item with no title of its own, is a form that
  // was filled in with it and saved untouched (older copies of the app did that). Storing it would make a title
  // written from names and notes the item's public one, so it is read as "no change".
  const echoed = !photo.title?.trim() && !!words.title && !!photo.membersTitle?.trim() && words.title === photo.membersTitle.trim();
  const title = words.title !== undefined && photo.kind !== "EXTERNAL_VIDEO" && !echoed ? words.title : photo.title;
  // Notes left out stay as they are. New notes are a reason for the helper to describe it again, as on the website.
  const context = words.notes === undefined ? photo.context : words.notes;
  await db.photo.update({ where: { id }, data: { title, ...(title !== photo.title ? { titleByHelper: title ? false : null } : {}), caption: words.caption, context, ...(context !== photo.context ? { contextUpdatedAt: new Date(), annotationError: null } : {}) } });
  if (title !== photo.title || words.caption !== photo.caption || context !== photo.context) await refreshTextEmbedding(id);
  // The helper's description is changed as its card on the item page changes it, everything else it holds kept, and
  // judged with the notes just saved.
  if (description !== undefined && stored) {
    await saveHelperEdit(id, { description, place: stored.place ?? null, activity: stored.activity ?? null, visibleText: stored.visibleText ?? null, mood: stored.mood ?? null });
  }
  revalidatePath(`/photos/${id}`);
  if (photo.tripId) revalidatePath(`/trips`, "layout");
}

/** Marks or unmarks it as one of this member's favourites, as the website's heart does. */
export async function heart(user: ViewerUser, id: string, on: boolean): Promise<FavouriteState> {
  if (!(await db.photo.count({ where: { id } }))) throw new PhotoActionError("Not found", 404);
  return setFavourite("photo", id, user.id, on);
}

/**
 * Moves it to the trash, as the website's "Move to trash" does: any member may, and must say why ("Something else"
 * with a few words). Nothing is deleted; an admin can restore it from the trash.
 */
export async function trashOne(user: ViewerUser, id: string, raw: unknown): Promise<void> {
  const parsed = trashSchema.safeParse(raw);
  if (!parsed.success) throw new PhotoActionError("Say why it is going to the trash.", 400);
  const v = parsed.data;
  // The website's form will not send "Something else" without a note, so neither does this.
  if (v.reason === "OTHER" && !v.note) throw new PhotoActionError("Add a few words for whoever looks at the trash.", 400);
  const photo = await db.photo.findUnique({ where: { id }, select: { trashedAt: true } });
  if (!photo) throw new PhotoActionError("Not found", 404);
  if (!photo.trashedAt) {
    await db.photo.update({ where: { id }, data: { trashedAt: new Date(), trashedById: user.id, trashReason: v.reason, trashNote: v.note || null } });
  }
  revalidatePath("/", "layout");
}

/** The reasons the website offers, in its order and words, for the app's picker. */
export function trashReasons() {
  return TRASH_REASONS.map((r) => ({ value: r.value, label: r.label, hint: r.hint ?? null }));
}

