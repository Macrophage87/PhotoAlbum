import { Prisma } from "@/generated/prisma/client";
import type { MediaKind } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { visibleContainersWhere } from "@/lib/auth/access";
import { embedText, mlConfigured, vectorLiteral } from "@/lib/ml/client";
import { peopleInPhotos, type FilterPerson } from "@/lib/people/in-photos";
import { inLocalYearSql, localYearSql, tripZoneFixes } from "@/lib/time/local-day-sql";
import { photoDay } from "@/lib/time/local-day";
import { formatDay } from "@/lib/time/format";
import { loadPrivatePlaces } from "@/lib/privacy/places";
import { insidePrivatePlace, type PrivatePlace } from "@/lib/privacy/visitors";

export type SearchParams = { q: string; tripId?: string; collectionId?: string; uploaderId?: string; personIds?: string[]; year?: number; kind?: MediaKind };

export type SearchHit = {
  id: string;
  kind: MediaKind;
  status: "READY";
  caption: string | null;
  title: string | null;
  originalName: string;
  externalId: string | null;
  externalStatus: string | null;
  durationS: number | null;
  width: number | null;
  height: number | null;
  takenAt: Date | null;
  tzOffsetMin: number | null;
  updatedAt: Date;
  imageVersion: number;
  gpsSource: string | null;
  tripSlug: string | null;
  tripTitle: string | null;
  /** Its trip's zone, only to read the day it was taken on when it has no offset of its own; never shown. */
  tripTimezone: string | null;
  /** Members only; null for anonymous viewers. */
  uploaderName: string | null;
  rank: number;
  /** Plain text with [[ ]] around matches; never HTML from the database. */
  snippet: string;
};

/** The date beside a hit: the day it was taken where it was taken (see `photoDay`), as "Dec 31, 2025". */
export function hitWhen(h: Pick<SearchHit, "takenAt" | "tzOffsetMin" | "tripTimezone">): string | null {
  return h.takenAt ? formatDay(photoDay(h.takenAt, h.tzOffsetMin, h.tripTimezone ?? "UTC"), "shortYear") : null;
}

export const MAX_QUERY_LENGTH = 200;

/** Weight of the keyword score against the semantic score. One constant; change it only when the query test set motivates it. */
export const KEYWORD_WEIGHT = 0.7;
/** Below this cosine similarity a semantic-only neighbour is not worth showing. */
export const SEMANTIC_FLOOR = 0.3;

/** Blend a keyword rank (any scale, normalised by the best hit) with a cosine similarity in [0, 1]. Pure, for the tests. */
export function blendScore(keywordRank: number, bestKeywordRank: number, similarity: number | null): number {
  const kw = bestKeywordRank > 0 ? keywordRank / bestKeywordRank : 0;
  const sem = similarity === null ? 0 : Math.max(0, similarity);
  return KEYWORD_WEIGHT * kw + (1 - KEYWORD_WEIGHT) * sem;
}

/** Trim and cap the raw query; Postgres' websearch parser copes with quotes, minus and OR on its own. */
export function normalizeQuery(q: string): string {
  return q.replace(/\s+/g, " ").trim().slice(0, MAX_QUERY_LENGTH);
}

/** SQL restricting media to what the viewer may see on a global surface; share cookies never widen it, and
 * nothing in the trash is searchable by anyone. */
export function visibilitySql(viewer: Viewer): Prisma.Sql {
  if (viewer.kind === "user") return Prisma.sql`p."trashedAt" IS NULL`;
  return Prisma.sql`p."trashedAt" IS NULL AND ${publicMediaSql()}`;
}

/**
 * Items in a PUBLIC trip or a PUBLIC collection, as `p`. Written as two IN lists rather than correlated EXISTS
 * clauses joined by OR, which the planner runs once per photograph (and hands to the JIT on a large album).
 */
export function publicMediaSql(): Prisma.Sql {
  return Prisma.sql`(p."tripId" IN (SELECT pt.id FROM "Trip" pt WHERE pt.visibility = 'PUBLIC') OR p.id IN (SELECT pci."photoId" FROM "CollectionItem" pci JOIN "Collection" pc ON pc.id = pci."collectionId" WHERE pc.visibility = 'PUBLIC'))`;
}

/**
 * A visitor is never told the place name of a photograph taken inside a private place (see placeForVisitors), so
 * such a photograph must not be found by it either. This says whether `p` matches `query` in the visitors' search
 * text as it would be without its place name (photo_search_base builds "searchVector"); a caller drops a match
 * that fails it when the photograph is inside a private place (`insidePrivatePlace`, on the same rule as the map).
 */
export function visitorMatchWithoutPlaceSql(query: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(p."placeName" IS NULL OR photo_search_base(jsonb_populate_record(p, '{"placeName": null}'::jsonb)) @@ ${query})`;
}

/** Rows of a visitor's word search, less those found only by the place name of a photograph inside a private place. */
export function dropPrivatePlaceMatches<T extends { lat: number | null; lng: number | null; matchesWithoutPlace: boolean }>(rows: T[], places: readonly PrivatePlace[]): Omit<T, "lat" | "lng" | "matchesWithoutPlace">[] {
  return rows
    .filter((r) => r.matchesWithoutPlace || r.lat === null || r.lng === null || !insidePrivatePlace(r.lat, r.lng, places))
    .map((r) => {
      const hit: Partial<T> = { ...r };
      delete hit.lat;
      delete hit.lng;
      delete hit.matchesWithoutPlace;
      return hit as Omit<T, "lat" | "lng" | "matchesWithoutPlace">;
    });
}

/**
 * The words a hit is shown with, and the title it goes by, for this viewer. Members read the notes and the helper's
 * members-only title; anybody else reads the family's caption and title, and the helper's caption only where it was
 * written from nothing members-only. The same split as the two search columns, so a snippet never shows a stranger
 * what their search could not have matched.
 */
export function hitTextSql(member: boolean): { title: Prisma.Sql; snippetSource: Prisma.Sql } {
  if (member) return { title: Prisma.sql`COALESCE(NULLIF(btrim(p.title), ''), p."membersTitle")`, snippetSource: Prisma.sql`concat_ws(' · ', p.caption, COALESCE(NULLIF(btrim(p.title), ''), p."membersTitle"), p.context, p.annotation->>'caption')` };
  return { title: Prisma.sql`p.title`, snippetSource: Prisma.sql`concat_ws(' · ', p.caption, p.title, CASE WHEN NOT p."annotationMembersOnly" THEN p.annotation->>'caption' END)` };
}

/**
 * Keyword search. Members query the column that also carries names and notes; anonymous visitors query the base
 * column, so neither enters their ranking. The uploader filter is a members-only control and is ignored otherwise.
 *
 * The semantic half is members-only too: an item's text embedding is built from everything members may read about
 * it, notes and names included, so a stranger's query compared against it would be ranked by what they may not see.
 */
/** Whether anything beyond the words narrows a search: then it runs without words, as the timeline's filters do. */
export function hasSearchFilter(params: Pick<SearchParams, "tripId" | "collectionId" | "uploaderId" | "personIds" | "year" | "kind">, member: boolean): boolean {
  return Boolean(params.tripId || params.collectionId || (member && (params.uploaderId || params.personIds?.length)) || params.year || params.kind);
}

export async function searchMedia(viewer: Viewer, params: SearchParams, limit = 120, embed: ((q: string) => Promise<number[] | null>) | null = defaultEmbed): Promise<SearchHit[]> {
  return (await searchMediaWithStatus(viewer, params, limit, embed)).hits;
}

/**
 * `searchMedia`, saying also whether the results may be partial: the sidecar that finds photos by meaning did not
 * answer in time (it is busy with an import's faces, or loading its models after a quiet spell), so only the words
 * were matched. The search never waits on it longer than QUERY_EMBED_DEADLINE_MS.
 */
export async function searchMediaWithStatus(viewer: Viewer, params: SearchParams, limit = 120, embed: ((q: string) => Promise<number[] | null>) | null = defaultEmbed): Promise<{ hits: SearchHit[]; partial: boolean }> {
  const q = normalizeQuery(params.q);
  const member = viewer.kind === "user";
  // A filter alone ("Who is in it: Grandma", "Year: 2019") is a search too, newest first; only nothing at all is not.
  if (!q && !hasSearchFilter(params, member)) return { hits: [], partial: false };
  const queryVec = q && member && embed ? await embed(q) : null;
  const partial = Boolean(q) && member && embed === defaultEmbed && mlConfigured() && queryVec === null;
  const column = member ? Prisma.sql`p."searchVectorMembers"` : Prisma.sql`p."searchVector"`;
  const filters: Prisma.Sql[] = [];
  if (params.tripId) filters.push(Prisma.sql`p."tripId" = ${params.tripId}`);
  if (params.collectionId) filters.push(Prisma.sql`EXISTS (SELECT 1 FROM "CollectionItem" ci2 WHERE ci2."photoId" = p.id AND ci2."collectionId" = ${params.collectionId})`);
  if (member && params.uploaderId) filters.push(Prisma.sql`p."uploaderId" = ${params.uploaderId}`);
  // Somebody is on a photograph whether a member named the face or the animal matcher's guess about a pet was
  // confirmed; asking for Biscuit has to find both, or half of Biscuit's photographs quietly go missing. Several
  // names is one of these each, so they all have to be in it rather than any one of them.
  if (member)
    for (const personId of params.personIds ?? [])
      filters.push(Prisma.sql`(EXISTS (SELECT 1 FROM "Face" f2 WHERE f2."photoId" = p.id AND f2."personId" = ${personId} AND f2.status = 'CONFIRMED')
        OR EXISTS (SELECT 1 FROM "AnimalDetection" a2 WHERE a2."photoId" = p.id AND a2."personId" = ${personId} AND a2.status = 'CONFIRMED'))`);
  // The year where it was taken, on the one rule for a photograph's clock (`t` is its trip, joined below).
  if (params.year) filters.push(inLocalYearSql(params.year, await tripZoneFixes()));
  if (params.kind) filters.push(Prisma.sql`p.kind = ${params.kind}::"MediaKind"`);
  const where = filters.length ? Prisma.join(filters, " AND ") : Prisma.sql`TRUE`;
  const text = hitTextSql(member);
  const uploader = member ? Prisma.sql`COALESCE(NULLIF(u.name, ''), split_part(u.email, '@', 1))` : Prisma.sql`NULL`;
  // A private trip's title is members-only metadata: anonymous visitors see the trip of a hit only when they may open that trip.
  // Same rule as canViewTrip: a held share cookie counts only while the trip is LINK and the token still matches.
  const shareTokens = [...viewer.shareTokens.entries()].filter(([k]) => k.startsWith("trip_")).map(([, v]) => v);
  const tripVisible = member ? Prisma.sql`TRUE` : shareTokens.length ? Prisma.sql`(t.visibility = 'PUBLIC' OR (t.visibility = 'LINK' AND t."shareToken" IN (${Prisma.join(shareTokens)})))` : Prisma.sql`t.visibility = 'PUBLIC'`;
  // Semantic half: cosine similarity of the query embedding to the item's description embedding, when both exist.
  const similarity = queryVec ? Prisma.sql`CASE WHEN p."textEmbedding" IS NULL THEN NULL ELSE 1 - (p."textEmbedding" <=> ${vectorLiteral(queryVec)}::vector) END` : Prisma.sql`NULL::float`;
  const match = !q
    ? Prisma.sql`TRUE`
    : queryVec
      ? Prisma.sql`(${column} @@ query OR (p."textEmbedding" IS NOT NULL AND 1 - (p."textEmbedding" <=> ${vectorLiteral(queryVec)}::vector) >= ${SEMANTIC_FLOOR}))`
      : Prisma.sql`${column} @@ query`;
  const rank = q ? Prisma.sql`ts_rank_cd(${column}, query)` : Prisma.sql`0::float4`;
  const places = !member && q ? await loadPrivatePlaces() : [];
  const withoutPlace = places.length ? visitorMatchWithoutPlaceSql(Prisma.sql`query`) : Prisma.sql`TRUE`;
  const snippet = q ? Prisma.sql`ts_headline('english', ${text.snippetSource}, query, 'MaxWords=18, MinWords=6, StartSel=[[, StopSel=]], MaxFragments=1')` : Prisma.sql`''::text`; // no words, nothing to quote: an empty snippet, never NULL (the type and its readers expect a string)
  const rows = await db.$queryRaw<(SearchHit & { similarity: number | null; lat: number | null; lng: number | null; matchesWithoutPlace: boolean })[]>`
    SELECT p.id, p.kind, p.status, p.caption, ${text.title} AS title, p."originalName", p."externalId", p."externalStatus", p."durationS", p.width, p.height,
           p."takenAt", p."tzOffsetMin", p."updatedAt", p."imageVersion", p."gpsSource",
           CASE WHEN ${tripVisible} THEN t.slug END AS "tripSlug", CASE WHEN ${tripVisible} THEN t.title END AS "tripTitle", t.timezone AS "tripTimezone", ${uploader} AS "uploaderName",
           ${rank} AS rank,
           ${similarity} AS similarity,
           ${snippet} AS snippet,
           p.lat, p.lng, ${withoutPlace} AS "matchesWithoutPlace"
    FROM "Photo" p
    LEFT JOIN "Trip" t ON t.id = p."tripId"
    LEFT JOIN "User" u ON u.id = p."uploaderId",
    LATERAL (SELECT websearch_to_tsquery('english', ${q}) || websearch_to_tsquery('simple', ${q}) AS query) qq
    WHERE p.status = 'READY' AND ${match} AND ${visibilitySql(viewer)} AND ${where}
      -- A trip that is being deleted is gone from every page already; its photos are found again once they are off it.
      AND (p."tripId" IS NULL OR t."deletingAt" IS NULL)
    ORDER BY rank DESC, p."takenAt" DESC NULLS LAST
    LIMIT ${limit * 2}
  `;
  const found = dropPrivatePlaceMatches(rows, places);
  const best = found.reduce((m, r) => Math.max(m, Number(r.rank)), 0);
  const hits = found
    .map((r) => ({ ...r, rank: blendScore(Number(r.rank), best, r.similarity === null ? null : Number(r.similarity)) }))
    .sort((a, b) => b.rank - a.rank || (b.takenAt?.getTime() ?? 0) - (a.takenAt?.getTime() ?? 0))
    .slice(0, limit);
  return { hits, partial };
}

/**
 * How long a search waits for the sidecar to turn the words into a vector. It runs one model call at a time, so
 * behind a batch of face detection, or after unloading its models, it can take many seconds: the words are matched
 * meanwhile, and the search goes ahead without the meaning rather than leave somebody looking at a blank page.
 */
export const QUERY_EMBED_DEADLINE_MS = 1500;
/** Recent queries' vectors, so the same search again (paging, a filter changed) does not ask the sidecar twice. */
const QUERY_VECTOR_CACHE = 200;
const vectors = new Map<string, number[]>();

/** The query embedding from the sidecar, or null when it is not configured or not answering in time (keyword-only then). */
async function defaultEmbed(q: string): Promise<number[] | null> {
  if (!mlConfigured()) return null;
  const key = q.toLowerCase();
  const known = vectors.get(key);
  if (known) {
    // Most recently used last, so the oldest is the one dropped.
    vectors.delete(key);
    vectors.set(key, known);
    return known;
  }
  try {
    const v = (await embedText([q], AbortSignal.timeout(QUERY_EMBED_DEADLINE_MS)))[0] ?? null;
    if (v) {
      vectors.set(key, v);
      if (vectors.size > QUERY_VECTOR_CACHE) vectors.delete(vectors.keys().next().value!);
    }
    return v;
  } catch {
    return null;
  }
}

export type SearchFacets = {
  trips: { id: string; title: string }[];
  collections: { id: string; title: string }[];
  /** Empty for anonymous viewers: the member list is never served to them. */
  uploaders: { id: string; name: string | null; email: string }[];
  /** Members only: every confirmed person and pet who has not opted out. */
  people: FilterPerson[];
  years: number[];
};

/** Filter options built from the viewer's visible set only. */
export async function searchFacets(viewer: Viewer): Promise<SearchFacets> {
  const member = viewer.kind === "user";
  const zoneFixes = await tripZoneFixes();
  const [trips, collections, uploaders, people, years] = await Promise.all([
    db.trip.findMany({ where: { ...visibleContainersWhere(viewer), deletingAt: null }, orderBy: { startDate: "desc" }, select: { id: true, title: true } }),
    db.collection.findMany({ where: visibleContainersWhere(viewer), orderBy: { title: "asc" }, select: { id: true, title: true } }),
    member ? db.user.findMany({ where: { photos: { some: {} } }, orderBy: { name: "asc" }, select: { id: true, name: true, email: true } }) : Promise.resolve([]),
    member ? peopleInPhotos() : Promise.resolve([]),
    db.$queryRaw<{ year: number }[]>`
      SELECT DISTINCT ${localYearSql(zoneFixes)} AS year
      FROM "Photo" p LEFT JOIN "Trip" t ON t.id = p."tripId"
      WHERE p."takenAt" IS NOT NULL AND p.status = 'READY' AND ${visibilitySql(viewer)}
      ORDER BY year DESC`,
  ]);
  return { trips, collections, uploaders, people, years: years.map((y) => y.year) };
}
