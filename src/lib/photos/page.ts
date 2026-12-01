import { db } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { favouriteOrderSql } from "@/lib/favourites/queries";
import { photoCardSelect, type PhotoCard } from "./queries";
import { NOT_TRASHED } from "@/lib/photos/trash";
import { NO_FILTER, type GalleryFilter } from "./filters";
import { boundingBox, MILE_IN_METRES, NO_PICKER_FILTER, type PickerFilter } from "./picker-filter";
import { personsSql, personsWhere } from "@/lib/people/in-photos";
import { dropPrivatePlaceMatches, publicMediaSql, visitorMatchWithoutPlaceSql } from "@/lib/search/query";
import { loadPrivatePlaces } from "@/lib/privacy/places";
import { cursorWhere, encodeCursor, type KeyColumn } from "./keyset";
import { inLocalYearSql, localTakenAtSql, tripZoneFixes } from "@/lib/time/local-day-sql";

/** Gallery pages load this many items at a time; the client asks for the next page by cursor. */
export const GALLERY_PAGE = 240;

export type PhotoPage = { photos: PhotoCard[]; nextCursor: string | null; total: number };

/** How a gallery is ordered: favourites first (the default), or straight through in the order the photos were taken. */
/** Favourites first; by when they were taken, earliest first ("taken"); or latest first ("newest"). */
export type PhotoOrder = "favorites" | "taken" | "newest";

/**
 * Where a word search is asked: one trip, the photographs on no trip (`tripId: null`), one collection, or — with
 * none of those — the whole album, which for anybody but a member is only what sits somewhere public.
 */
export type MatchScope = { tripId?: string | null; collectionId?: string; publicOnly?: boolean; /** Only items with a position: a map's words are asked of what it can show. */ placed?: boolean };

/** More matches than this for one set of words is a word that means nothing; the best-ranked are kept. */
export const MATCH_LIMIT = 5000;

/**
 * Which items a search matches, as a list of ids.
 *
 * The same index the search page uses — captions, titles, the helper's description and tags, and for members the
 * notes and the names of the people in the picture — plus the file's own name, because "DSC_0421" is sometimes all
 * anyone remembers. A separate query rather than a join so both ways of ordering a gallery can use it unchanged.
 *
 * Asked inside its scope, so a common word cannot crowd a trip's own matches out of the list: the limit applies
 * to what is in the trip, and what it keeps is the best-ranked rather than whatever the database reached first.
 */
export async function idsMatching(q: string, opts: { member: boolean; scope?: MatchScope; limit?: number }): Promise<string[]> {
  const scope = opts.scope ?? {};
  const limit = opts.limit ?? MATCH_LIMIT;
  // The words are looked for as typed: a % or an _ in them is a character, not a pattern.
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  // Members match what members read; anybody else only what anybody may, so a name or a note never picks out a photograph.
  const column = opts.member ? Prisma.sql`p."searchVectorMembers"` : Prisma.sql`p."searchVector"`;
  const titled = opts.member ? Prisma.sql`(p.title ILIKE ${like} OR p."membersTitle" ILIKE ${like})` : Prisma.sql`p.title ILIKE ${like}`;
  const within: Prisma.Sql[] = [];
  if (scope.tripId !== undefined) within.push(scope.tripId === null ? Prisma.sql`p."tripId" IS NULL` : Prisma.sql`p."tripId" = ${scope.tripId}`);
  if (scope.collectionId) within.push(Prisma.sql`EXISTS (SELECT 1 FROM "CollectionItem" ci WHERE ci."photoId" = p.id AND ci."collectionId" = ${scope.collectionId})`);
  if (scope.publicOnly) within.push(publicMediaSql());
  if (scope.placed) within.push(Prisma.sql`p.lat IS NOT NULL AND p.lng IS NOT NULL`);
  // A visitor does not find a photograph inside a private place by its place name (see visitorMatchWithoutPlaceSql).
  const places = opts.member ? [] : await loadPrivatePlaces();
  const withoutPlace = places.length
    ? Prisma.sql`(${visitorMatchWithoutPlaceSql(Prisma.sql`qq.query`)} OR p."originalName" ILIKE ${like} OR p.caption ILIKE ${like} OR ${titled})`
    : Prisma.sql`TRUE`;
  const found = await db.$queryRaw<{ id: string; lat: number | null; lng: number | null; matchesWithoutPlace: boolean }[]>`
    SELECT p.id, p.lat, p.lng, ${withoutPlace} AS "matchesWithoutPlace" FROM "Photo" p, LATERAL (SELECT websearch_to_tsquery('english', ${q}) || websearch_to_tsquery('simple', ${q}) AS query) qq
    WHERE p."trashedAt" IS NULL AND ${within.length ? Prisma.join(within, " AND ") : Prisma.sql`TRUE`}
      AND (${column} @@ qq.query OR p."originalName" ILIKE ${like} OR p.caption ILIKE ${like} OR ${titled})
    ORDER BY ts_rank_cd(${column}, qq.query) DESC, p.id
    LIMIT ${limit + 1}`;
  const rows = dropPrivatePlaceMatches(found, places);
  // Kept quiet from the viewer, who sees the best-ranked matches; said here, without the words (somebody's search is
  // theirs), so a limit that is too low is noticed.
  if (found.length > limit) console.warn(`[search] a word search matched more than ${limit} items in its scope; the best-ranked ${limit} are used`);
  return rows.slice(0, limit).map((r) => r.id);
}

/**
 * Which items fall in a given year *where they were taken*. A photograph taken on New Year's Eve in Maine is a
 * photograph from that year, not from the next one because UTC had already turned over — so it is read on its own
 * offset, else in its trip's zone (see `inLocalYearSql`). Answered as ids so that both ways of ordering a gallery,
 * and the count beside it, agree exactly on what is in it.
 */
export async function idsInLocalYear(tripId: string | null, year: number): Promise<string[]> {
  const zoneFixes = await tripZoneFixes();
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM "Photo" p LEFT JOIN "Trip" t ON t.id = p."tripId"
    WHERE p."trashedAt" IS NULL
      AND ${tripId ? Prisma.sql`p."tripId" = ${tripId}` : Prisma.sql`TRUE`}
      AND ${inLocalYearSql(year, zoneFixes)}`;
  return rows.map((r) => r.id);
}

/**
 * Which items were taken between two days, inclusive, *where they were taken* (see `localTakenAtSql`); either end may
 * be open. The instant is first narrowed a day wider each side, so the index on it does the work.
 */
export async function idsInLocalDays(from: string | null, to: string | null): Promise<string[]> {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const start = from && day.test(from) ? from : null;
  const end = to && day.test(to) ? to : null;
  if (!start && !end) return [];
  const zoneFixes = await tripZoneFixes();
  const local = localTakenAtSql(zoneFixes);
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM "Photo" p LEFT JOIN "Trip" t ON t.id = p."tripId"
    WHERE p."trashedAt" IS NULL AND p."takenAt" IS NOT NULL
      AND ${start ? Prisma.sql`p."takenAt" >= ${start}::date - interval '1 day' AND ${local} >= ${start}::date` : Prisma.sql`TRUE`}
      AND ${end ? Prisma.sql`p."takenAt" < ${end}::date + interval '2 days' AND ${local} < ${end}::date + interval '1 day'` : Prisma.sql`TRUE`}`;
  return rows.map((r) => r.id);
}

/** Everything in every list, and nothing else. */
export function intersectIds(lists: string[][]): string[] {
  if (!lists.length) return [];
  return lists.reduce((acc, list) => {
    const here = new Set(list);
    return acc.filter((id) => here.has(id));
  });
}

/**
 * How far down a favourites-first list a cursor says we are: a whole number of rows, never less than none. Anything
 * else in the address — a negative, a fraction, a word, a number too big to be a row — is the first page, not an
 * error from the database.
 */
export function offsetCursor(cursor: string | null | undefined): number {
  const n = Math.floor(Number(cursor ?? 0));
  return Number.isSafeInteger(n) ? Math.min(Math.max(0, n), 2 ** 31 - 1) : 0;
}

/** By when they were taken, the undated last, then when they arrived: the order the date-ordered grids page in. */
const takenOrder = (dir: "asc" | "desc"): KeyColumn[] => [{ field: "takenAt", dir, nullsLast: true }, { field: "createdAt", dir }];

/** One page of a trip's gallery in capture order, with a cursor (the last item's id) for the next page. */
export async function tripPhotoPage(tripId: string, opts: { uploaderId?: string; cursor?: string | null; take?: number; viewerId?: string | null; order?: PhotoOrder; filter?: GalleryFilter; /** Finished items only, as a visitor is shown them: nothing still processing or failed. */ readyOnly?: boolean; /** Only these, for re-reading photos a gallery already holds; any that no longer belong here are left out. */ ids?: string[] } = {}): Promise<PhotoPage> {
  const take = opts.take ?? GALLERY_PAGE;
  // `uploaderId` predates the filter and still works on its own, so a link somebody kept goes on working.
  const filter: GalleryFilter = { ...NO_FILTER, ...opts.filter, uploaderId: opts.filter?.uploaderId ?? opts.uploaderId ?? null };
  const lists: string[][] = [];
  if (opts.ids) lists.push(opts.ids);
  if (filter.q) lists.push(await idsMatching(filter.q, { member: filter.member, scope: { tripId } }));
  if (filter.year) lists.push(await idsInLocalYear(tripId, filter.year));
  const restrict = lists.length ? intersectIds(lists) : null;
  // Nothing matched: say so without asking the database a question whose answer is already known.
  if (restrict && restrict.length === 0) return { photos: [], nextCursor: null, total: 0 };

  const where: Prisma.PhotoWhereInput = {
    tripId,
    ...NOT_TRASHED,
    ...(filter.uploaderId ? { uploaderId: filter.uploaderId } : {}),
    ...(filter.kind ? { kind: filter.kind } : {}),
    ...(filter.activityId ? { activityId: filter.activityId } : {}),
    // Who is in them, asked inside the query rather than as every one of their ids (see `personsWhere`).
    ...personsWhere(filter.personIds),
    ...(restrict ? { id: { in: restrict } } : {}),
    status: { in: opts.readyOnly ? ["READY"] : ["READY", "PENDING", "PROCESSING", "FAILED"] },
  };
  // Favourites first is a member's order, and a member's is the only one that names who is looking (`viewerId`).
  // Anybody else would learn from it what the family hearted, so they get the order the day happened in.
  const order = (opts.order ?? "favorites") === "favorites" && !opts.viewerId ? "taken" : (opts.order ?? "favorites");
  if (order === "favorites") {
    // Favourites lead, then the family's, then the order the day happened in. The cursor is how far down the list
    // we are: the sort key is computed, so there is nothing stable to key from, and a page is 240 rows.
    const skip = offsetCursor(opts.cursor);
    const [ids, total] = await Promise.all([
      db.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM "Photo" p
        WHERE p."tripId" = ${tripId} AND p."trashedAt" IS NULL
          AND ${opts.readyOnly ? Prisma.sql`p.status = 'READY'` : Prisma.sql`p.status IN ('READY', 'PENDING', 'PROCESSING', 'FAILED')`}
          AND ${filter.uploaderId ? Prisma.sql`p."uploaderId" = ${filter.uploaderId}` : Prisma.sql`TRUE`}
          AND ${filter.kind ? Prisma.sql`p.kind = ${filter.kind}::"MediaKind"` : Prisma.sql`TRUE`}
          AND ${filter.activityId ? Prisma.sql`p."activityId" = ${filter.activityId}` : Prisma.sql`TRUE`}
          AND ${restrict ? Prisma.sql`p.id IN (${Prisma.join(restrict)})` : Prisma.sql`TRUE`}
          AND ${personsSql(filter.personIds)}
        ${favouriteOrderSql("photo", "p", opts.viewerId ?? null, Prisma.sql`p."takenAt" ASC NULLS LAST, p."createdAt" ASC, p.id ASC`)}
        LIMIT ${take + 1} OFFSET ${skip}`,
      db.photo.count({ where }),
    ]);
    const more = ids.length > take;
    const wanted = (more ? ids.slice(0, take) : ids).map((i) => i.id);
    const rows = await db.photo.findMany({ where: { id: { in: wanted } }, select: photoCardSelect });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const photos = wanted.map((id) => byId.get(id)).filter((p): p is PhotoCard => Boolean(p));
    return { photos, nextCursor: more ? String(skip + take) : null, total };
  }
  // Latest first still leaves the undated at the end: "no date" is neither early nor late.
  const dir = order === "newest" ? "desc" : "asc";
  const columns = takenOrder(dir);
  const [photos, total] = await Promise.all([
    db.photo.findMany({
      where: { AND: [where, await cursorWhere(opts.cursor, columns, where)] },
      orderBy: [{ takenAt: { sort: dir, nulls: "last" } }, { createdAt: dir }, { id: dir }],
      select: { ...photoCardSelect, createdAt: true },
      take: take + 1,
    }),
    db.photo.count({ where }),
  ]);
  const more = photos.length > take;
  const page = more ? photos.slice(0, take) : photos;
  return { photos: page, nextCursor: more ? encodeCursor(page[page.length - 1], columns) : null, total };
}

/** Where the picked photographs are going, so the picker never offers what is already there. */
export type PickerTarget = { kind: "collection"; id: string } | { kind: "trip"; id: string } | { kind: "activity"; id: string };

/**
 * Which photographs are within a distance of a point.
 *
 * Answered as ids, like the search, so it composes with everything else the picker can ask. The box comes first so
 * the index on the two columns does the coarse work; the real great-circle distance is then measured on what the
 * box let through, because a box is not a circle and its corners are half again as far away as its sides.
 */
export async function idsNear(near: { lat: number; lng: number; miles: number }): Promise<string[]> {
  const box = boundingBox(near.lat, near.lng, near.miles);
  const metres = near.miles * MILE_IN_METRES;
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM "Photo" p
    WHERE p."trashedAt" IS NULL AND p.lat IS NOT NULL AND p.lng IS NOT NULL
      AND p.lat BETWEEN ${box.latMin} AND ${box.latMax}
      AND p.lng BETWEEN ${box.lngMin} AND ${box.lngMax}
      AND 2 * 6371008.8 * asin(sqrt(
            power(sin((radians(p.lat) - radians(${near.lat})) / 2), 2)
            + cos(radians(${near.lat})) * cos(radians(p.lat)) * power(sin((radians(p.lng) - radians(${near.lng})) / 2), 2)
          )) <= ${metres}`;
  return rows.map((r) => r.id);
}

/**
 * Photographs that could be added to a trip or a collection, newest first.
 *
 * Whatever is already in the target is never offered. Everything else the filter asks is either a plain column or
 * an id list — words, and a distance from a point — and where two are asked at once only what satisfies both is
 * kept, so the count beside the grid always matches what is in it.
 */
export async function candidatePhotoPage(target: PickerTarget, filter: PickerFilter = NO_PICKER_FILTER, opts: { cursor?: string | null; take?: number } = {}): Promise<PhotoPage> {
  const take = opts.take ?? GALLERY_PAGE;
  const lists: string[][] = [];
  // The picker is a member's, choosing from the whole album.
  if (filter.q) lists.push(await idsMatching(filter.q, { member: true }));
  if (filter.near) lists.push(await idsNear(filter.near));
  // The days asked for are days on the photographs' own clocks, as every date in the album is: the fireworks at
  // 9 pm on the Fourth in Ohio are on the Fourth, though UTC had already turned over.
  if (filter.from || filter.to) lists.push(await idsInLocalDays(filter.from ?? null, filter.to ?? null));
  const restrict = lists.length ? intersectIds(lists) : null;
  if (restrict && restrict.length === 0) return { photos: [], nextCursor: null, total: 0 };

  // Gathered as a list rather than as one object: two of these ask about the trip, and a second `tripId` key in an
  // object literal would quietly replace the first — which is how the picker came to hide what it was built to
  // offer. `not` is spelled out with the null case beside it because SQL's `<>` is not true of a null, so asking
  // for "not this trip" on its own leaves out everything on no trip at all.
  const and: Prisma.PhotoWhereInput[] = [
    target.kind === "collection"
      ? { collections: { none: { collectionId: target.id } } }
      : target.kind === "activity"
        ? { OR: [{ activityId: null }, { activityId: { not: target.id } }] }
        : { OR: [{ tripId: null }, { tripId: { not: target.id } }] },
  ];
  // Nothing has claimed these: no trip, and in no collection. The pile that most wants tidying away.
  if (filter.loose) and.push({ tripId: null, collections: { none: {} } });
  else if (filter.trip === "none") and.push({ tripId: null });
  else if (filter.trip) and.push({ tripId: filter.trip });
  if (filter.kind) and.push({ kind: filter.kind });
  if (filter.uploaderId) and.push({ uploaderId: filter.uploaderId });
  if (restrict) and.push({ id: { in: restrict } });
  // Who is in them, asked inside the query (see `personsWhere`); two names means the photographs they are both on.
  if (filter.personIds.length) and.push(personsWhere(filter.personIds));

  const where: Prisma.PhotoWhereInput = { status: "READY", ...NOT_TRASHED, AND: and };
  const columns = takenOrder("desc");
  const [photos, total] = await Promise.all([
    db.photo.findMany({
      where: { AND: [where, await cursorWhere(opts.cursor, columns, where)] },
      orderBy: [{ takenAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }],
      select: { ...photoCardSelect, createdAt: true },
      take: take + 1,
    }),
    db.photo.count({ where }),
  ]);
  const more = photos.length > take;
  const page = more ? photos.slice(0, take) : photos;
  return { photos: page, nextCursor: more ? encodeCursor(page[page.length - 1], columns) : null, total };
}

/** How many the overview page shows. */
export const OVERVIEW_SAMPLE = 10;

/**
 * A handful of a trip's photographs, chosen afresh every time the page is opened.
 *
 * The overview used to show the ten most recent, which meant the same ten for ever once a trip was over — the last
 * afternoon of a fortnight, again and again, while the other nine hundred were never seen by anyone who did not go
 * looking. Picking at random turns the overview into a way of coming across things again.
 *
 * `ORDER BY random()` reads the trip's rows to sort them, which is the right trade at family scale: a trip is
 * hundreds or a few thousand photographs, and the alternatives all bias the choice or go stale.
 */
export async function randomTripPhotos(tripId: string, take = OVERVIEW_SAMPLE): Promise<PhotoCard[]> {
  const ids = await db.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM "Photo" p
    WHERE p."tripId" = ${tripId} AND p."trashedAt" IS NULL AND p.status = 'READY'
    ORDER BY random()
    LIMIT ${take}`;
  if (!ids.length) return [];
  const rows = await db.photo.findMany({ where: { id: { in: ids.map((i) => i.id) } }, select: photoCardSelect });
  // Keep the order the database chose, so the shuffle is a shuffle rather than capture order in disguise.
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((i) => byId.get(i.id)).filter((p): p is PhotoCard => Boolean(p));
}
