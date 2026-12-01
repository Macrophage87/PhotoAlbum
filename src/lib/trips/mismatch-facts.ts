import { db } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { dateColumnToDay, localDayInZone, photoDay } from "@/lib/time/local-day";
import { localTakenAtSql, tripZoneFixes } from "@/lib/time/local-day-sql";
import { DAY_SLACK, findMismatches, sayIncoming, judgeIncoming, outOfPlace, shiftDay, weightedMedian, type Bunch, type Facts, type Suggestion, type TripFacts } from "./mismatch";

/**
 * What the album knows about its trips, read for the check in mismatch.ts: each trip's dates, its photographs
 * gathered by day and activity with the middle of their real positions, its routes and its activities.
 *
 * A position counts only when it is the camera's own, a sidecar's or one a member pinned. One worked out from the
 * trip's own route says nothing about whether the photograph is the trip's, and a guess from the picture is a guess.
 */

const REAL_POSITION = Prisma.sql`p.lat IS NOT NULL AND p.lng IS NOT NULL AND p."gpsSource" IN ('EXIF', 'SIDECAR', 'MANUAL')`;

/** Facts for these trips (every trip when null). */
export async function loadFacts(tripIds: string[] | null): Promise<Facts> {
  if (tripIds && !tripIds.length) return { trips: [], bunches: [], tracks: [], activities: [] };
  const only = tripIds ? { id: { in: tripIds } } : {};
  const trips = await db.trip.findMany({ where: { deletingAt: null, ...only }, select: { id: true, slug: true, title: true, startDate: true, endDate: true, timezone: true, visibility: true, wrongTripKept: true } });
  if (!trips.length) return { trips: [], bunches: [], tracks: [], activities: [] };
  const ids = trips.map((t) => t.id);
  const zone = new Map(trips.map((t) => [t.id, t.timezone]));
  const local = localTakenAtSql(await tripZoneFixes());
  const [bunches, tracks, activities] = await Promise.all([
    db.$queryRaw<Bunch[]>`
      SELECT p."tripId" AS "tripId", to_char(${local}, 'YYYY-MM-DD') AS day, p."activityId" AS "activityId",
        count(*)::int AS items,
        (count(*) FILTER (WHERE ${REAL_POSITION}))::int AS located,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY p.lat) FILTER (WHERE ${REAL_POSITION}) AS lat,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY p.lng) FILTER (WHERE ${REAL_POSITION}) AS lng
      FROM "Photo" p JOIN "Trip" t ON t.id = p."tripId"
      WHERE p."tripId" IN (${Prisma.join(ids)}) AND p."takenAt" IS NOT NULL AND p."trashedAt" IS NULL AND p.status <> 'FAILED'
      GROUP BY 1, 2, 3`,
    db.track.findMany({ where: { tripId: { in: ids } }, select: { id: true, tripId: true, startTime: true, minLat: true, maxLat: true, minLng: true, maxLng: true, activity: { select: { id: true } } } }),
    db.activity.findMany({ where: { tripId: { in: ids } }, select: { id: true, tripId: true, title: true, startTime: true } }),
  ]);
  return {
    trips: trips.map((t): TripFacts => ({ id: t.id, slug: t.slug, title: t.title, startDay: dateColumnToDay(t.startDate), endDay: dateColumnToDay(t.endDate), visibility: t.visibility, kept: t.wrongTripKept })),
    bunches: bunches.map((b) => ({ ...b, lat: b.lat === null ? null : Number(b.lat), lng: b.lng === null ? null : Number(b.lng) })),
    tracks: tracks.map((t) => ({ id: t.id, tripId: t.tripId, day: localDayInZone(t.startTime, zone.get(t.tripId) ?? "UTC"), activityId: t.activity?.id ?? null, lat: (t.minLat + t.maxLat) / 2, lng: (t.minLng + t.maxLng) / 2 })),
    activities: activities.map((a) => ({ id: a.id, tripId: a.tripId, title: a.title, day: localDayInZone(a.startTime, zone.get(a.tripId) ?? "UTC") })),
  };
}

const merge = (a: Facts, b: Facts): Facts => {
  const seen = new Set(a.trips.map((t) => t.id));
  const keep = <T extends { tripId: string }>(list: T[]) => list.filter((x) => !seen.has(x.tripId));
  return { trips: [...a.trips, ...b.trips.filter((t) => !seen.has(t.id))], bunches: [...a.bunches, ...keep(b.bunches)], tracks: [...a.tracks, ...keep(b.tracks)], activities: [...a.activities, ...keep(b.activities)] };
};

/**
 * The other trips a group on these days could belong to: those whose dates are near any of them. When a day is
 * both outside the trip's dates and far away, another trip can fit it by its places alone, so every trip is read.
 */
async function candidatesFor(days: string[], everything: boolean, except: string[]): Promise<Facts> {
  if (!days.length) return { trips: [], bunches: [], tracks: [], activities: [] };
  if (everything) return loadFacts(null);
  const sorted = [...days].sort();
  const from = new Date(`${shiftDay(sorted[0], -DAY_SLACK - 1)}T00:00:00Z`);
  const to = new Date(`${shiftDay(sorted[sorted.length - 1], DAY_SLACK + 1)}T00:00:00Z`);
  const near = await db.trip.findMany({ where: { deletingAt: null, id: { notIn: except }, startDate: { lte: to }, endDate: { gte: from } }, select: { id: true } });
  return loadFacts(near.map((t) => t.id));
}

/**
 * What on this trip probably belongs on another trip. The trip is read first, and other trips only when one of its
 * days looks out of place at all (outside its dates, or far from the rest), which on most trips is never.
 */
export async function mismatchesForTrip(tripId: string): Promise<Suggestion[]> {
  const own = await loadFacts([tripId]);
  if (!own.trips.length) return [];
  // Judged against nothing but itself, a day is out of place when it is outside the dates or far: only then is it
  // worth reading the trips it might belong to.
  const alone = outOfPlace(own, tripId);
  if (!alone.length) return [];
  const facts = merge(own, await candidatesFor(alone.map((s) => s.day), alone.some((s) => s.outsideDates && s.far), [tripId]));
  return findMismatches(facts, [tripId]);
}

/** For the Admin page: each trip with something that looks like another trip's, and how much, biggest first. */
export async function mismatchesEverywhere(): Promise<{ slug: string; title: string; groups: number; items: number }[]> {
  const facts = await loadFacts(null);
  const byTrip = new Map<string, { groups: number; items: number }>();
  for (const s of findMismatches(facts)) {
    const t = byTrip.get(s.tripId) ?? byTrip.set(s.tripId, { groups: 0, items: 0 }).get(s.tripId)!;
    t.groups += 1;
    t.items += s.items;
  }
  return facts.trips.filter((t) => byTrip.has(t.id)).map((t) => ({ slug: t.slug, title: t.title, ...byTrip.get(t.id)! })).sort((a, b) => b.items - a.items);
}

/**
 * What to say before a batch is put on a trip when it looks like another trip's: one sentence for each day of it
 * that does (at most three), or nothing. Asked, never enforced: the member may know better.
 */
export async function mismatchOnMove(photoIds: string[], tripId: string | null): Promise<string[]> {
  if (!tripId || !photoIds.length) return [];
  const dest = await db.trip.findUnique({ where: { id: tripId, deletingAt: null }, select: { id: true, timezone: true } });
  if (!dest) return [];
  const photos = await db.photo.findMany({
    where: { id: { in: photoIds }, tripId: { not: tripId }, takenAt: { not: null }, trashedAt: null },
    select: { takenAt: true, tzOffsetMin: true, lat: true, lng: true, gpsSource: true },
  });
  if (!photos.length) return [];
  // The batch by the day it would show under on that trip, each day with the middle of its real positions.
  const byDay = new Map<string, typeof photos>();
  for (const p of photos) {
    const day = photoDay(p.takenAt!, p.tzOffsetMin, dest.timezone);
    (byDay.get(day) ?? byDay.set(day, []).get(day)!).push(p);
  }
  const incoming: Bunch[] = [...byDay].map(([day, list]) => {
    const placed = list.filter((p) => p.lat !== null && p.lng !== null && (p.gpsSource === "EXIF" || p.gpsSource === "SIDECAR" || p.gpsSource === "MANUAL"));
    return {
      tripId,
      day,
      activityId: null,
      items: list.length,
      located: placed.length,
      lat: weightedMedian(placed.map((p) => ({ v: p.lat!, w: 1 }))),
      lng: weightedMedian(placed.map((p) => ({ v: p.lng!, w: 1 }))),
    };
  });
  const own = await loadFacts([tripId]);
  if (!own.trips.length) return [];
  const t = own.trips[0];
  // Another trip can fit by its places alone only where the dates are not this trip's: only then is every trip read.
  const outside = [...byDay.keys()].some((d) => d < shiftDay(t.startDay, -DAY_SLACK) || d > shiftDay(t.endDay, DAY_SLACK));
  const facts = merge(own, await candidatesFor([...byDay.keys()], outside, [tripId]));
  const found = judgeIncoming(facts, t, incoming);
  return found.slice(0, 3).map((s) => sayIncoming(s, t.title));
}
