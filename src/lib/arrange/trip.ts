import { db } from "@/lib/db";
import { generateToken } from "@/lib/auth/tokens";
import { canEditContainer, editableMediaIds, isAdmin, NOT_YOUR_CONTAINER, type Editor } from "@/lib/auth/ownership";
import { descriptionStaysHelpers } from "@/lib/annotation/helper-text";
import { rejudgeFromAction } from "@/lib/annotation/rejudge-notice";
import { anyRelaxedRelease } from "@/lib/annotation/relaxed-release";
import { isCoverable } from "@/lib/photos/cover";
import { deleteTripById } from "@/lib/trips/delete";
import { uniqueSlug } from "@/lib/trips/slug";
import { dayToDateColumn } from "@/lib/time/local-day";
import type { TripInput } from "@/lib/trips/validation";
import { ArrangeError, handWrittenStored, type Visibility } from "./common";

/** The trip, where this member may change it: whoever made it, and admins. One being deleted is gone already. */
export async function editableTrip(user: Editor, slug: string) {
  const trip = await db.trip.findUnique({ where: { slug, deletingAt: null } });
  if (!trip) throw new ArrangeError("Trip not found", 404);
  if (!canEditContainer(user, trip)) throw new ArrangeError(NOT_YOUR_CONTAINER, 403);
  return trip;
}

export type EditableTrip = Awaited<ReturnType<typeof editableTrip>>;

/** A write that found no live trip: it was deleted, or marked for deletion, since it was read. */
export function tripGone(err: unknown): never {
  if ((err as { code?: string }).code === "P2025") throw new ArrangeError("Trip not found", 404);
  throw err;
}

/**
 * Save the trip's details and, when one is given, its visibility. `participants` null leaves who was there alone;
 * an empty list means everyone. Answers whether its visibility changed.
 */
export async function saveTripDetails(trip: EditableTrip, v: TripInput, visibility: Visibility | undefined, participants: string[] | null): Promise<{ changed: boolean }> {
  const changed = visibility !== undefined && visibility !== trip.visibility;
  // Written only while it is not being deleted: a save that read the trip just before the mark must not share it again.
  await db.trip.update({
    where: { id: trip.id, deletingAt: null },
    data: {
      title: v.title,
      description: v.description,
      ...(await handWrittenStored(trip, v.description)),
      descriptionByHelper: descriptionStaysHelpers(trip, v.description),
      startDate: dayToDateColumn(v.startDate),
      endDate: dayToDateColumn(v.endDate),
      timezone: v.timezone,
      themeKey: v.themeKey,
      // A link is minted the first time this trip is shared that way, and dropped whenever it stops being.
      ...(changed ? { visibility, shareToken: visibility === "LINK" ? (trip.shareToken ?? generateToken()) : null } : {}),
      // `set` reconciles to exactly what was ticked; a form that never carried the control leaves the list alone.
      ...(participants ? { participants: { set: participants.map((id) => ({ id })) } } : {}),
    },
  }).catch(tripGone);
  // Whether a word of its title gives anything away depends on who may open it: judged again in the background.
  if (changed || v.title !== trip.title) await rejudgeFromAction({ tripId: trip.id });
  // Bump photo versions so public caches stop matching after a change in exposure.
  if (changed) await db.photo.updateMany({ where: { tripId: trip.id }, data: { updatedAt: new Date(), imageVersion: { increment: 1 } } });
  return { changed };
}

/**
 * A new web address for the trip, made from what was typed and answered as it was saved. It never follows a rename,
 * so it can still say what the title no longer does; links to the old address stop working, with no redirect.
 */
export async function changeTripAddress(trip: EditableTrip, wanted: string): Promise<string> {
  const next = await uniqueSlug(wanted, async (s) => Boolean(await db.trip.findFirst({ where: { slug: s, id: { not: trip.id } }, select: { id: true } })));
  if (next !== trip.slug) await db.trip.update({ where: { id: trip.id }, data: { slug: next } });
  return next;
}

/** Choose (or forget) the picture the trip is known by: one of its own finished photographs. */
export async function setTripCover(trip: EditableTrip, photoId: string | null): Promise<void> {
  if (photoId) {
    const photo = await db.photo.findFirst({ where: { id: photoId, tripId: trip.id }, select: { status: true, trashedAt: true, width: true } });
    if (!photo) throw new ArrangeError("Photo is not on this trip", 404);
    // Still processing, failed, or in the trash: there is no picture to lead with.
    if (!isCoverable(photo)) throw new ArrangeError("Only a finished photo can be the cover", 400);
  }
  await db.trip.update({ where: { id: trip.id }, data: { coverPhotoId: photoId } });
}

/**
 * Admins only. The trip, its activities and tracks go; every photo stays in the album and becomes a photo without a
 * trip. "done" once it is gone, "later" when the worker finishes a big one (see lib/trips/delete).
 */
export async function deleteTripAs(user: Editor, trip: EditableTrip): Promise<"done" | "later"> {
  if (!isAdmin(user)) throw new ArrangeError("Only an admin can delete a trip", 403);
  return deleteTripById(trip.id);
}

/**
 * Take photographs off a trip; they stay in the album with nothing claiming them. Whoever made the trip (or an admin)
 * may tidy it, whatever anyone else put on it; everybody else may take off only the photographs they uploaded.
 */
export async function removePhotosFromTrip(user: Editor, slug: string, asked: string[]): Promise<{ removed: number; notYours: number }> {
  // A trip that is being deleted is not there to be arranged: its photos are already on their way off it.
  const trip = await db.trip.findUnique({ where: { slug, deletingAt: null }, select: { id: true, createdById: true, coverPhotoId: true } });
  if (!trip) throw new ArrangeError("Trip not found", 404);
  const list = canEditContainer(user, trip) ? asked : await editableMediaIds(user, asked);
  if (!list.length) return { removed: 0, notYours: asked.length };
  const r = await db.photo.updateMany({ where: { id: { in: list }, tripId: trip.id }, data: { tripId: null, activityId: null, activitySetById: null } });
  // On no trip, its words are shown at the album's level: what the trip let out under a relaxed check is checked again.
  if (r.count && (await anyRelaxedRelease())) await rejudgeFromAction({ recheck: {} });
  // A cover that is no longer on the trip is no cover at all; the album picks one for itself again.
  if (trip.coverPhotoId && list.includes(trip.coverPhotoId)) await db.trip.update({ where: { id: trip.id }, data: { coverPhotoId: null } });
  return { removed: r.count, notYours: asked.length - list.length };
}
