import type { Viewer } from "@/lib/auth/viewer";
import { canViewMedia, canViewTrip, isPubliclyViewable, type ContainerAccessFields, type ContainerKind, type MediaAccessFields } from "@/lib/auth/access";

/** The fields a media route selects to decide whether it may answer at all: where the item lives, and whether it is
 * in the trash. Spread into a `select`, never an `include`: `trashedAt` is a column, not a relation. */
export const mediaAccessInclude = {
  trashedAt: true,
  trip: { select: { id: true, visibility: true, shareToken: true } },
  activity: { select: { id: true, shareToken: true } },
  collections: { select: { collection: { select: { id: true, visibility: true, shareToken: true } } } },
} as const;

type Loaded = { trashedAt?: Date | null; trip: { id: string; visibility: "PRIVATE" | "LINK" | "PUBLIC"; shareToken: string | null } | null; activity?: { id: string; shareToken: string | null } | null; collections: { collection: { id: string; visibility: "PRIVATE" | "LINK" | "PUBLIC"; shareToken: string | null } }[] };

export function toMediaAccess(photo: Loaded): MediaAccessFields {
  return { trashedAt: photo.trashedAt ?? null, trip: photo.trip, activity: photo.activity ?? null, collections: photo.collections.map((c) => c.collection) };
}

/**
 * Decide whether a media item's bytes may be served. A `?share=<token>&kind=trip|collection` pair stands in for the
 * share cookie (link previews fetch without cookies) and is honoured only when it matches a LINK container that
 * actually holds the item.
 */
export function mediaBytesAllowed(viewer: Viewer, media: MediaAccessFields, share?: { token: string | null; kind: string | null }): boolean {
  if (canViewMedia(viewer, media)) return true;
  // The trash takes an item off every link at once, so a token in the address is refused like a cookie would be.
  if (media.trashedAt) return false;
  if (!share?.token) return false;
  // A link preview fetches the cover with no cookie at all, so the token stands in for one — for an activity too,
  // whose link is the only thing that makes its photographs fetchable.
  if (share.kind === "activity") return Boolean(media.activity?.shareToken) && media.activity!.shareToken === share.token;
  const kind: ContainerKind = share.kind === "collection" ? "collection" : "trip";
  const candidates = kind === "trip" ? (media.trip ? [media.trip] : []) : media.collections;
  return candidates.some((c) => c.visibility === "LINK" && c.shareToken === share.token);
}

/**
 * Whether the trip an item sits in may be named to this viewer beside it. Seeing a photograph is not seeing its
 * trip: one reached through a public collection or an activity's link may come from a private trip, whose name is
 * the family's. The trip's own token in the address counts as its cookie would, as it does for the bytes.
 */
export function mediaTripNameable(viewer: Viewer, trip: ContainerAccessFields | null, share?: { token: string | null; kind: string | null }): boolean {
  if (!trip) return false;
  if (canViewTrip(viewer, trip)) return true;
  const tripToken = share?.token && share.kind !== "collection" && share.kind !== "activity";
  return Boolean(tripToken) && trip.visibility === "LINK" && Boolean(trip.shareToken) && trip.shareToken === share!.token;
}

/**
 * How long anybody may keep a public item's picture without asking again. A public trip can be made private later
 * (a child's photographs, a mistake), and from then on nobody should go on being handed its pictures from a copy:
 * not a proxy or a CDN in front of the site, and not for long a browser that once saw it. So never "a year,
 * immutable", however public it is today: a shared cache keeps it a few minutes, a browser an hour.
 */
export const PUBLIC_MEDIA_CACHE = "public, max-age=3600, s-maxage=300";

/** Cache directive for a media response: shared caches only for items anyone on the internet could fetch anyway, and briefly. */
export function mediaCacheControl(media: MediaAccessFields, versioned: boolean): string {
  if (!versioned) return "private, max-age=0, must-revalidate";
  // The version moves whenever the picture or who may see it changes, so a private copy is kept as long as a public one.
  return isPubliclyViewable(media) ? PUBLIC_MEDIA_CACHE : "private, max-age=31536000, immutable";
}
