import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { visibleTripsWhere } from "@/lib/auth/access";
import { photoCardSelect, type PhotoCard } from "@/lib/photos/queries";
import { filterIsActive, parseGalleryFilter, type GalleryFilter } from "@/lib/photos/filters";
import { narrowedWhere, timelineIds } from "@/lib/timeline/queries";
import type { TimelineOrder } from "@/lib/timeline/order";
import { searchParamsObject } from "@/lib/search-params";
import { APP_PAGE } from "./album";

/**
 * The app's ways of looking through the whole album at once, as the website's Timeline, Search, Favorites and
 * "Photos without a trip" pages do. Each is built on the same query the page uses, so the phone is shown what the
 * website would show the same member, and nothing more.
 */

/** A member's filter read off the app's address, the same way the website's pages read theirs. */
export function appFilter(url: URL): GalleryFilter {
  return parseGalleryFilter(searchParamsObject(url.searchParams), { member: true });
}

/**
 * A page of the whole album's timeline: every finished photograph on a trip the viewer may open, narrowed as the
 * website's Timeline narrows it, newest or oldest first. The website shows it a trip at a time; the phone shows it
 * as one run of days, so it is asked of all those trips at once, with the same id lists and the same plain columns.
 * Undated ones come last whichever way it runs, as on the website.
 */
export async function albumTimelinePage(viewer: Viewer, filter: GalleryFilter, order: TimelineOrder, from: number): Promise<{ photos: PhotoCard[]; total: number; next: number | null }> {
  const restrict = filterIsActive(filter) ? await timelineIds(filter, null) : null;
  if (restrict && restrict.length === 0) return { photos: [], total: 0, next: null };
  const where = { tripId: { not: null }, trip: visibleTripsWhere(viewer), ...narrowedWhere(filter, restrict) };
  const sort = order === "oldest" ? "asc" : "desc";
  const [photos, total] = await Promise.all([
    db.photo.findMany({ where, orderBy: [{ takenAt: { sort, nulls: "last" } }, { id: sort }], skip: from, take: APP_PAGE, select: photoCardSelect }),
    db.photo.count({ where }),
  ]);
  return { photos, total, next: from + photos.length < total ? from + photos.length : null };
}

/** Photo cards for a list of ids, in the list's own order; any that are gone are left out. */
export async function cardsInOrder(ids: string[]): Promise<PhotoCard[]> {
  if (!ids.length) return [];
  const rows = await db.photo.findMany({ where: { id: { in: ids } }, select: photoCardSelect });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is PhotoCard => Boolean(r));
}
