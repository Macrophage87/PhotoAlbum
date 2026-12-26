import { z } from "zod";
import { db } from "@/lib/db";
import { canEditContainer, isAdmin, type Editor } from "@/lib/auth/ownership";
import { getApiViewer, type ViewerUser } from "@/lib/auth/viewer";
import { photoUrl } from "@/lib/photos/urls";
import { familyMembers } from "@/lib/people/members";
import { coverFor, chosenTripCover } from "@/lib/trips/queries";
import { coverPhotoSelect } from "@/lib/photos/cover";
import { NOT_TRASHED } from "@/lib/photos/trash";
import { chosenCollectionCover, collectionCoverFor } from "@/lib/collections/queries";
import { dateColumnToDay } from "@/lib/time/local-day";
import { COMMON_ZONES } from "@/lib/time/zones";
import { ArrangeError } from "./common";

/**
 * What the phone app's arranging screen is told about a trip or a collection, and the plumbing its routes share.
 * Only whoever made it (or an admin) is told more than its title and that they may not change it, as only they
 * reach the website's settings page.
 */

export type ArrangeKind = "trip" | "collection";
export const kindSchema = z.enum(["trip", "collection"]);
export const slugSchema = z.string().min(1).max(200);

/** What the app's "Add from the album" can add to: a trip or a collection, or one of a trip's activities. */
export const addKindSchema = z.enum(["trip", "collection", "activity"]);

/** Where photos already in the album are being put from the app, as the picker and its warnings need it. */
export type AddTarget = {
  kind: "trip" | "collection" | "activity";
  id: string;
  tripId: string | null;
  /** Who sees what is put there: the trip's (an activity's trip's) or the collection's own setting. */
  visibility: "PRIVATE" | "LINK" | "PUBLIC";
  /** What `othersMayGoTo` measures against: the trip, or the collection. */
  placeId: string;
};

/**
 * The trip, collection or activity named by `kind` and either its `slug` or its `id` (an activity has only an id),
 * or the answer to give when there is none. A trip being deleted, or an activity on one, is not there to add to.
 */
export async function findAddTarget(kind: unknown, slug: unknown, id: unknown): Promise<AddTarget | Response> {
  const k = addKindSchema.safeParse(kind);
  const bySlug = slugSchema.safeParse(slug);
  const byId = slugSchema.safeParse(id);
  if (!k.success || (!bySlug.success && !byId.success) || (k.data === "activity" && !byId.success)) {
    return Response.json({ error: "Say which trip, activity or collection." }, { status: 400 });
  }
  const which = bySlug.success && k.data !== "activity" ? { slug: bySlug.data } : { id: byId.success ? byId.data : "" };
  if (k.data === "trip") {
    const trip = await db.trip.findFirst({ where: { ...which, deletingAt: null }, select: { id: true, visibility: true } });
    return trip ? { kind: "trip", id: trip.id, tripId: trip.id, visibility: trip.visibility, placeId: trip.id } : Response.json({ error: "Trip not found" }, { status: 404 });
  }
  if (k.data === "collection") {
    const collection = await db.collection.findFirst({ where: which, select: { id: true, visibility: true } });
    return collection ? { kind: "collection", id: collection.id, tripId: null, visibility: collection.visibility, placeId: collection.id } : Response.json({ error: "Collection not found" }, { status: 404 });
  }
  const activity = await db.activity.findFirst({ where: { id: byId.success ? byId.data : "", trip: { deletingAt: null } }, select: { id: true, tripId: true, trip: { select: { visibility: true } } } });
  return activity ? { kind: "activity", id: activity.id, tripId: activity.tripId, visibility: activity.trip.visibility, placeId: activity.tripId } : Response.json({ error: "Activity not found" }, { status: 404 });
}

/** The member the phone's token belongs to, or the answer to give anybody else. */
export async function apiMember(request: Request): Promise<ViewerUser | Response> {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  return viewer.user;
}

/** A refusal said as the album says it; anything else is a fault, left to fail loudly. */
export function arrangeFailed(err: unknown): Response {
  if (err instanceof ArrangeError) return Response.json({ error: err.message }, { status: err.status });
  throw err;
}

/** A JSON body, or null when it is not one. */
export async function jsonBody(request: Request): Promise<unknown> {
  return request.json().catch(() => null);
}

/** What happens on deleting it, in the words the website's settings page uses. */
export function deleteWarning(kind: ArrangeKind, title: string, photos: number): string {
  return kind === "trip"
    ? `Delete "${title}"? Its activities and tracks are removed permanently; the photos are kept and become unassigned. This cannot be undone. The ${photos} photo${photos === 1 ? "" : "s"} stay in the album and move to photos without a trip, where they can be filed again.`
    : `Delete "${title}"? Photos are kept. This cannot be undone. The ${photos} photo${photos === 1 ? "" : "s"} stay in the album and on their trips.`;
}

type Cover = { id: string; imageVersion: number } | null;
const coverOf = (c: Cover) => (c ? { id: c.id, thumb: photoUrl(c, "thumb"), medium: photoUrl(c, "medium") } : null);

/** A trip's or a collection's settings, as its arranging screen shows them. */
export async function readArrangement(user: Editor, kind: ArrangeKind, slug: string) {
  if (kind === "trip") {
    const trip = await db.trip.findUnique({
      where: { slug, deletingAt: null },
      include: { coverPhoto: coverPhotoSelect, participants: { select: { id: true } }, _count: { select: { photos: { where: NOT_TRASHED } } } },
    });
    if (!trip) throw new ArrangeError("Trip not found", 404);
    if (!canEditContainer(user, trip)) return { kind, slug: trip.slug, id: trip.id, title: trip.title, canChange: false as const };
    const cover = await coverFor(trip);
    return {
      kind,
      slug: trip.slug,
      id: trip.id,
      title: trip.title,
      canChange: true as const,
      canDelete: isAdmin(user),
      description: trip.description ?? "",
      startDate: dateColumnToDay(trip.startDate),
      endDate: dateColumnToDay(trip.endDate),
      timezone: trip.timezone,
      zones: COMMON_ZONES.includes(trip.timezone) ? COMMON_ZONES : [trip.timezone, ...COMMON_ZONES],
      participants: trip.participants.map((p) => p.id),
      members: await familyMembers(),
      cover: coverOf(cover),
      coverChosen: Boolean(chosenTripCover(trip)),
      photos: trip._count.photos,
      deleteWarning: deleteWarning(kind, trip.title, trip._count.photos),
    };
  }
  const collection = await db.collection.findUnique({
    where: { slug },
    include: { coverPhoto: coverPhotoSelect, _count: { select: { items: { where: { photo: NOT_TRASHED } } } } },
  });
  if (!collection) throw new ArrangeError("Collection not found", 404);
  if (!canEditContainer(user, collection)) return { kind, slug: collection.slug, id: collection.id, title: collection.title, canChange: false as const };
  const [cover, chosen] = await Promise.all([collectionCoverFor(collection), chosenCollectionCover(collection)]);
  return {
    kind,
    slug: collection.slug,
    id: collection.id,
    title: collection.title,
    canChange: true as const,
    canDelete: isAdmin(user),
    description: collection.description ?? "",
    cover: coverOf(cover),
    coverChosen: Boolean(chosen),
    photos: collection._count.items,
    arranged: Boolean(collection.arrangedAt),
    deleteWarning: deleteWarning(kind, collection.title, collection._count.items),
  };
}
