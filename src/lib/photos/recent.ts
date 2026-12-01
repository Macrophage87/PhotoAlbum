import { db } from "@/lib/db";
import { NOT_TRASHED } from "@/lib/photos/trash";
import { photoCardSelect, type PhotoCard } from "@/lib/photos/queries";

/** How far back "New this week" can be asked to look, in days. */
export const RECENT_SPANS = [7, 30] as const;
export type RecentSpan = (typeof RECENT_SPANS)[number];
/** The most of one trip's new photos shown on the page; the rest are a link to the trip away. */
export const RECENT_PER_GROUP = 40;
const RECENT_MOST = 1000;

export type RecentGroup = {
  /** null: the photos that are on no trip yet. */
  trip: { slug: string; title: string } | null;
  photos: PhotoCard[];
  /** All of this trip's new ones, of which `photos` may be only the newest. */
  count: number;
  newest: Date;
};

export function parseRecentSpan(raw: unknown): RecentSpan {
  return RECENT_SPANS.find((d) => String(d) === raw) ?? 7;
}

/**
 * What was added to the album lately, for a member ("New this week", and where the weekly email's button lands):
 * every finished item added in the last `days`, grouped by trip, the trip with the newest additions first. The ones
 * on no trip are a group of their own, so a photo that matched no trip is never missing from it.
 */
export async function recentlyAdded(days: number, now = new Date()): Promise<RecentGroup[]> {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const where = { ...NOT_TRASHED, status: "READY" as const, createdAt: { gte: since }, OR: [{ tripId: null }, { trip: { deletingAt: null } }] };
  const [rows, counts] = await Promise.all([
    db.photo.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: RECENT_MOST,
      select: { ...photoCardSelect, createdAt: true, tripId: true },
    }),
    db.photo.groupBy({ by: ["tripId"], where, _count: { _all: true } }),
  ]);
  const tripIds = [...new Set(rows.map((r) => r.tripId).filter((id): id is string => Boolean(id)))];
  const trips = new Map((await db.trip.findMany({ where: { id: { in: tripIds } }, select: { id: true, slug: true, title: true } })).map((t) => [t.id, t]));
  const total = new Map(counts.map((c) => [c.tripId ?? "", c._count._all]));

  const groups = new Map<string, RecentGroup>();
  for (const row of rows) {
    const key = row.tripId ?? "";
    const trip = row.tripId ? trips.get(row.tripId) : null;
    if (row.tripId && !trip) continue;
    let group = groups.get(key);
    if (!group) {
      group = { trip: trip ? { slug: trip.slug, title: trip.title } : null, photos: [], count: total.get(key) ?? 0, newest: row.createdAt };
      groups.set(key, group);
    }
    if (group.photos.length < RECENT_PER_GROUP) group.photos.push(row);
  }
  // Rows come newest first, so the groups do too.
  return [...groups.values()];
}
