import type { PhotoCard } from "@/lib/photos/queries";
import type { FavouriteState } from "@/lib/favourites/queries";
import { fullSizeUrl, photoUrl } from "@/lib/photos/urls";
import type { GridPhoto } from "./PhotoGrid";
import { readableDescription, readableTitle, type TextFields } from "@/lib/photos/readable-text";
import { canEditMedia } from "@/lib/auth/ownership";
import type { ViewerUser } from "@/lib/auth/viewer";
import { formatDay } from "@/lib/time/format";
import { photoDay } from "@/lib/time/local-day";
import { scanShareable } from "@/lib/media/mime";

/**
 * Uploader names are part of the members-only layer: pass `member` only for signed-in viewers. A member who has not
 * set a name on their account page is shown by the part of their address before the @.
 */
export function uploaderLabel(name: string | null | undefined, email?: string | null): string {
  return name?.trim() || email?.split("@")[0]?.trim() || "a family member";
}

/**
 * `member` is the signed-in member the tile is drawn for, or null for anybody else (a share page's viewer included):
 * it opens the members-only layer, and says whether tagging from the lightbox is theirs to do.
 */
const KIND_WORD: Record<string, string> = { PHOTO: "Photo", VIDEO: "Video", EXTERNAL_VIDEO: "Video", SCAN: "3D scan" };

/**
 * Alt text for an item with no caption or title, for anybody outside the family. The file's own name is the
 * family's — phones and people write names, places and dates into it — so a stranger's screen reader hears what the
 * item is and, where the album knows it, the day it was taken.
 */
export function outsiderAlt(p: { kind: string; takenAt: Date | null; tzOffsetMin: number | null; trip?: { timezone: string } | null; placeName?: string | null }): string {
  const what = KIND_WORD[p.kind] ?? "Photo";
  const day = takenDay(p);
  const at = p.placeName?.trim() ? ` at ${p.placeName.trim()}` : "";
  return day ? `${what} taken ${formatDay(day, "long")}${at}` : `${what}${at}`;
}

/** The first sentence of a description, short enough to be heard before the next tile: alt text, not the whole story. */
export function firstSentence(text: string | null | undefined, max = 160): string | null {
  const t = text?.trim().replace(/\s+/g, " ");
  if (!t) return null;
  const end = t.search(/[.!?](\s|$)/);
  const one = end >= 0 ? t.slice(0, end + 1) : t;
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}\u2026` : one;
}

export type AltSource = Pick<TextFields, "title" | "membersTitle" | "caption" | "context" | "annotation" | "annotationMembersOnly"> & Parameters<typeof outsiderAlt>[0];

/**
 * What a screen reader hears for an item, everywhere it is shown: its caption, else its title, else the first
 * sentence of the description this viewer may read (the helper's, or for members their notes), else what it is, when
 * and where. Never the file's own name: to a member it is "IMG underscore 2024…", and to anybody else it is the
 * family's, since phones and people write names into it.
 */
export function altFor(p: AltSource, member: boolean): string {
  return p.caption?.trim() || readableTitle(p, member) || firstSentence(readableDescription(p, member)) || outsiderAlt(p);
}

/** The day it was taken where it was taken (see `photoDay`): its own offset, else its trip's zone, else UTC. */
export function takenDay(p: { takenAt: Date | null; tzOffsetMin: number | null; trip?: { timezone: string } | null }): string | null {
  return p.takenAt ? photoDay(p.takenAt, p.tzOffsetMin, p.trip?.timezone ?? "UTC") : null;
}

/** "2019–2025", or "2025" for one year: the years these were taken where they were taken, or null when none is dated. */
export function takenYearSpan(items: Parameters<typeof takenDay>[0][]): string | null {
  const years = items.flatMap((p) => takenDay(p)?.slice(0, 4) ?? []).sort();
  if (!years.length) return null;
  return years[0] === years[years.length - 1] ? years[0] : `${years[0]}–${years[years.length - 1]}`;
}

export function toGridPhoto(p: PhotoCard, badge?: string | null, viewer: Pick<ViewerUser, "id" | "role"> | null = null, favourite?: FavouriteState | null): GridPhoto {
  const member = viewer !== null;
  // The helper's title that names somebody is a member's to read; anybody else sees the item's own title or none.
  const title = readableTitle(p, member);
  return {
    uploadedBy: member ? uploaderLabel(p.uploader?.name, p.uploader?.email) : null,
    // Tagging (and a scan's first still) changes the item, so it is its uploader's and an admin's, as on its page.
    canTag: member && p.status === "READY" && canEditMedia(viewer, p),
    // A tile that could not be processed is opened, retried or removed by the same people; nobody else is shown it.
    canManage: member && canEditMedia(viewer, p),
    collections: member ? p.collections.map((c) => c.collection) : [],
    youtubeId: p.kind === "EXTERNAL_VIDEO" ? p.externalId : null,
    videoUrl: p.kind === "VIDEO" && p.status === "READY" ? photoUrl(p, "video") : null,
    // A scan has no picture of its own until somebody has opened it once: until then the tile says what it is.
    // Outside the family a scan is given only as a copy cleaned of its metadata, and a format that cannot be cleaned not at all.
    scan: p.kind === "SCAN" ? { format: p.scanFormat, modelUrl: photoUrl(p, "model"), hasPoster: Boolean(p.renditions), withheld: !member && !scanShareable(p.scanFormat) } : null,
    // The full-size view follows the picture as it is now; only a member is linked to the file as uploaded.
    originalUrl: p.kind === "PHOTO" && p.status === "READY" ? fullSizeUrl(p, member) : null,
    durationS: p.durationS,
    title,
    unavailable: p.externalStatus === "UNAVAILABLE",
    id: p.id,
    status: p.status,
    thumbUrl: photoUrl(p, "thumb"),
    mediumUrl: photoUrl(p, "medium"),
    width: p.width,
    height: p.height,
    // A panorama carries the long rendition it is panned across, so a tile and the lightbox can both show it whole.
    panorama: p.panorama ? { projection: p.panoProjection, panoUrl: photoUrl(p, "pano") } : null,
    caption: p.caption,
    alt: altFor(p, member),
    badge: badge ?? (p.gpsSource === "TRACK" ? "from track" : null),
    // The day only, worked out here: the trip's zone stays on the server, and the tile needs nothing finer.
    takenDay: takenDay(p),
    placeName: p.placeName,
    favourite: member ? favourite ?? null : null,
  };
}
