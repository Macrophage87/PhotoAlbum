import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import type { Viewer } from "@/lib/auth/viewer";
import { visibleTripsWhere } from "@/lib/auth/access";
import { photoCardSelect, type PhotoCard } from "@/lib/photos/queries";
import { filterIsActive, parseGalleryFilter, type GalleryFilter } from "@/lib/photos/filters";
import { narrowedWhere, timelineIds } from "@/lib/timeline/queries";
import type { TimelineOrder } from "@/lib/timeline/order";
import { searchParamsObject } from "@/lib/search-params";
import { APP_PAGE } from "./album";
import { afterCursor, decodeCursor, encodeCursor, type KeyColumn } from "@/lib/photos/keyset";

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
 *
 * Paged by position (the last photograph's date and id, see lib/photos/keyset), so a page far back costs what the
 * first does, and an index in that order (see the photo_timeline_order_index migration) serves it. The whole count
 * is made once, for the first page, and carried in the cursor after it. A plain number from an older app is still
 * read as an offset.
 */
export async function albumTimelinePage(viewer: Viewer, filter: GalleryFilter, order: TimelineOrder, from: number | string | null): Promise<{ photos: PhotoCard[]; total: number; next: string | null }> {
  const restrict = filterIsActive(filter) ? await timelineIds(filter, null, { personsInWhere: true }) : null;
  if (restrict && restrict.length === 0) return { photos: [], total: 0, next: null };
  const where = { tripId: { not: null }, trip: visibleTripsWhere(viewer), ...narrowedWhere(filter, restrict) };
  const sort: "asc" | "desc" = order === "oldest" ? "asc" : "desc";
  const columns: KeyColumn[] = [{ field: "takenAt", dir: sort, nullsLast: true }];
  const orderBy: Prisma.PhotoOrderByWithRelationInput[] = [{ takenAt: { sort, nulls: "last" } }, { id: sort }];
  const offset = typeof from === "number" ? from : from && /^\d+$/.test(from) ? Math.min(Number(from), 2 ** 31 - 1) : null;
  const cursor = offset === null && typeof from === "string" ? readCursor(from, columns) : null;
  const [photos, total] = await Promise.all([
    db.photo.findMany({ where: cursor ? { AND: [where, afterCursor(cursor.pos, columns)] } : where, orderBy, skip: offset ?? 0, take: APP_PAGE + 1, select: photoCardSelect }),
    cursor ? Promise.resolve(cursor.total) : db.photo.count({ where }),
  ]);
  const more = photos.length > APP_PAGE;
  const page = more ? photos.slice(0, APP_PAGE) : photos;
  return { photos: page, total, next: more ? `${encodeCursor(page.at(-1)!, columns)}~${total}` : null };
}

/** A cursor this wrote: a position, then "~" and the count made for the first page. Null for anything else. */
function readCursor(raw: string, columns: KeyColumn[]): { pos: { values: (Date | null)[]; id: string }; total: number } | null {
  const [key, count] = raw.split("~");
  const pos = key ? decodeCursor(key, columns) : null;
  const total = Number(count);
  return pos && Number.isSafeInteger(total) && total >= 0 ? { pos, total } : null;
}

/** Photo cards for a list of ids, in the list's own order; any that are gone are left out. */
export async function cardsInOrder(ids: string[]): Promise<PhotoCard[]> {
  if (!ids.length) return [];
  const rows = await db.photo.findMany({ where: { id: { in: ids } }, select: photoCardSelect });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is PhotoCard => Boolean(r));
}
