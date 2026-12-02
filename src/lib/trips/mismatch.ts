import { haversine } from "@/lib/geo/haversine";
import { formatDay } from "@/lib/time/format";
import type { LocalDay } from "@/lib/time/local-day";
import type { TripVisibility } from "@/generated/prisma/enums";

/**
 * Days on a trip that look like another trip's: a day of Italy filed onto Scotland by a slip of the "Move" button.
 *
 * Nothing here reads the database; it is handed what the album knows about the trips (mismatch-facts.ts gathers it)
 * and answers which of a trip's days, or which of its activities, probably belong somewhere else, and where.
 *
 * It looks at three things, and asks only when two of them agree:
 *  - when: the day falls outside the trip's dates (a day either side still counts, as it does for filing by date:
 *    the ride that goes on past midnight, the camera left on home time);
 *  - where: the day's photographs were taken far from where the rest of the trip was. "The rest" is the largest
 *    stretch of the trip's days that join up (each within reach of the next), so a road trip or a trip through
 *    several countries is one stretch, however far it went in all, and a day somewhere else stands apart from it;
 *  - which other trip fits: the day falls on another trip's dates and its photographs were taken near that trip's
 *    places (or have no places to say otherwise).
 *
 * Far on its own is a flight home or a day out; outside the dates on its own is a trip whose dates were typed a day
 * short, or old photographs put there on purpose. Neither is asked about. What is asked about is a day that another
 * trip fits better (it names that trip), or a day that is both outside the dates and far away (it names none).
 * Whatever a member answered "these belong here" to is remembered on the trip (`kept`) and not asked about again.
 */

/** Below this distance nothing is "far", however tight the rest of the trip is: a day out is not another trip. */
export const FAR_KM = 300;
/** A day is far when it is this many times the trip's usual distance from one day to the next, and at least FAR_KM. */
export const HOP_FACTOR = 3;
/** How many photographs of a day must carry a real position (the camera's, or one a member pinned) to place it. */
export const MIN_LOCATED = 2;
/** Days either side of a trip's dates that still count as on it. */
export const DAY_SLACK = 1;

export type TripFacts = { id: string; slug: string; title: string; startDay: LocalDay; endDay: LocalDay; visibility: TripVisibility; kept: string[] };
/** Photographs of one trip, one day and one activity (or none): how many, how many placed, and their middle place. */
export type Bunch = { tripId: string; day: LocalDay; activityId: string | null; items: number; located: number; lat: number | null; lng: number | null };
/** A recorded route, by the day it started on, with the middle of the area it covers. */
export type TrackFact = { id: string; tripId: string; day: LocalDay; activityId: string | null; lat: number; lng: number };
export type ActivityFact = { id: string; tripId: string; title: string; day: LocalDay };
export type Facts = { trips: TripFacts[]; bunches: Bunch[]; tracks: TrackFact[]; activities: ActivityFact[] };

export type Suggestion = {
  tripId: string;
  /** "day:2025-08-03" or "activity:<id>": what is moved, and what "they belong here" remembers. */
  key: string;
  day: LocalDay;
  activity: { id: string; title: string } | null;
  /** Photographs and clips. */
  items: number;
  /** Recorded routes that would go with them. */
  routes: number;
  /** The trip it most likely belongs to, when one fits. */
  likely: { id: string; slug: string; title: string; visibility: TripVisibility } | null;
  /** Outside the trip's dates; how far it was from the rest of the trip, when that is known and far. */
  outsideDates: boolean;
  farKm: number | null;
};

type Place = { day: LocalDay; lat: number; lng: number; days: number; items: number };
type Shape = { places: Place[]; main: Place[]; reach: number };

export const dayKey = (day: LocalDay) => `day:${day}`;
export const activityKey = (id: string) => `activity:${id}`;

const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => haversine(a.lat, a.lng, b.lat, b.lng) / 1000;

/** The middle value, each value counting `weight` times: one stray position cannot drag a day's place away. */
export function weightedMedian(values: { v: number; w: number }[]): number | null {
  const list = values.filter((x) => x.w > 0 && Number.isFinite(x.v)).sort((a, b) => a.v - b.v);
  const total = list.reduce((s, x) => s + x.w, 0);
  if (!total) return null;
  let seen = 0;
  for (const x of list) {
    seen += x.w;
    if (seen * 2 >= total) return x.v;
  }
  return list[list.length - 1].v;
}

/** The middle of a set of bunches (by how many placed photographs each has); null when too few are placed. */
function middleOf(bunches: Bunch[]): { lat: number; lng: number; located: number } | null {
  const placed = bunches.filter((b) => b.located > 0 && b.lat !== null && b.lng !== null);
  const located = placed.reduce((s, b) => s + b.located, 0);
  if (located < MIN_LOCATED) return null;
  const lat = weightedMedian(placed.map((b) => ({ v: b.lat!, w: b.located })));
  const lng = weightedMedian(placed.map((b) => ({ v: b.lng!, w: b.located })));
  return lat === null || lng === null ? null : { lat, lng, located };
}

/** Where a group was: its photographs' middle, or failing that the middle of its routes. */
function whereOf(bunches: Bunch[], tracks: TrackFact[]): { lat: number; lng: number } | null {
  const fromPhotos = middleOf(bunches);
  if (fromPhotos) return fromPhotos;
  if (!tracks.length) return null;
  return { lat: weightedMedian(tracks.map((t) => ({ v: t.lat, w: 1 })))!, lng: weightedMedian(tracks.map((t) => ({ v: t.lng, w: 1 })))! };
}

/** A trip's places, one per day that can be placed. */
function placesOf(facts: Facts, tripId: string): Place[] {
  const days = new Map<LocalDay, { bunches: Bunch[]; tracks: TrackFact[] }>();
  const at = (day: LocalDay) => days.get(day) ?? days.set(day, { bunches: [], tracks: [] }).get(day)!;
  for (const b of facts.bunches) if (b.tripId === tripId) at(b.day).bunches.push(b);
  for (const t of facts.tracks) if (t.tripId === tripId) at(t.day).tracks.push(t);
  const places: Place[] = [];
  for (const [day, d] of days) {
    const w = whereOf(d.bunches, d.tracks);
    if (w) places.push({ day, ...w, days: 1, items: d.bunches.reduce((s, b) => s + b.items, 0) });
  }
  return places;
}

/**
 * How a trip's days hang together. `reach` is how far apart two days may be and still be one stretch of travel: at
 * least FAR_KM, and HOP_FACTOR times the trip's usual distance from a day to its nearest other day, so a road trip's
 * long drives do not break it up. `main` is the biggest stretch (most days; then most photographs).
 */
function shapeOf(places: Place[]): Shape {
  if (places.length < 2) return { places, main: places, reach: FAR_KM };
  const nearest = places.map((p, i) => Math.min(...places.filter((_, j) => j !== i).map((q) => km(p, q))));
  const usual = weightedMedian(nearest.map((v) => ({ v, w: 1 })))!;
  const reach = Math.max(FAR_KM, HOP_FACTOR * usual);
  // Stretches: days joined, one to the next, by hops shorter than `reach`.
  const parent = places.map((_, i) => i);
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  for (let i = 0; i < places.length; i++) for (let j = i + 1; j < places.length; j++) if (km(places[i], places[j]) < reach) parent[root(i)] = root(j);
  const stretches = new Map<number, Place[]>();
  for (let i = 0; i < places.length; i++) (stretches.get(root(i)) ?? stretches.set(root(i), []).get(root(i))!).push(places[i]);
  const size = (s: Place[]) => [s.length, s.reduce((n, p) => n + p.items, 0)];
  const main = [...stretches.values()].sort((a, b) => {
    const [da, ia] = size(a), [db, ib] = size(b);
    return db - da || ib - ia;
  })[0];
  return { places, main, reach };
}

const within = (day: LocalDay, trip: TripFacts, slack = DAY_SLACK) => shiftDay(trip.startDay, -slack) <= day && day <= shiftDay(trip.endDay, slack);

/** A calendar day moved by whole days. */
export function shiftDay(day: LocalDay, by: number): LocalDay {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}

const nearestKm = (at: { lat: number; lng: number }, places: Place[]) => (places.length ? Math.min(...places.map((p) => km(at, p))) : null);

type Group = { key: string; day: LocalDay; activity: { id: string; title: string } | null; items: number; routes: number; at: { lat: number; lng: number } | null };

/** How well another trip fits a group: 3 its dates and its places, 2 its places alone, 1 its dates alone; 0 not. */
type Fit = { trip: TripFacts; strength: number; distance: number | null };

/**
 * The verdict on one group of a trip: a suggestion, or null when there is not enough to ask. `onTrip` says the group
 * is already on the trip, so its own day's place is left out of "the rest of the trip"; a batch only being put there
 * is measured against every day the trip has.
 */
export function judge(group: Group, trip: TripFacts, shape: Shape, others: { trip: TripFacts; shape: Shape }[], onTrip = true): Suggestion | null {
  if (trip.kept.includes(group.key)) return null;
  if (!group.items && !group.routes) return null;
  const inDates = within(group.day, trip);
  // Far from the rest of the trip: from the nearest day of its main stretch other than the group's own day.
  const rest = onTrip ? shape.main.filter((p) => p.day !== group.day) : shape.main;
  const fromRest = group.at && rest.length ? nearestKm(group.at, rest)! : null;
  const far = fromRest !== null && fromRest >= shape.reach;
  const fits: Fit[] = [];
  for (const o of others) {
    if (o.trip.id === trip.id) continue;
    const dates = within(group.day, o.trip);
    const distance = group.at ? nearestKm(group.at, o.shape.places) : null;
    const near = distance !== null && distance < o.shape.reach && (fromRest === null || distance < fromRest);
    // Its places known and nowhere near: whatever its dates say, it is not that trip.
    const contradicted = distance !== null && !near;
    let strength = 0;
    if (dates && near) strength = 3;
    else if (near && !inDates && far) strength = 2;
    else if (dates && !contradicted && !inDates) strength = 1;
    if (strength) fits.push({ trip: o.trip, strength, distance });
  }
  fits.sort((a, b) => b.strength - a.strength || (a.distance ?? Infinity) - (b.distance ?? Infinity));
  const best = fits[0];
  // Two trips that fit only by their dates, with nothing to choose between them: which one is not known.
  const unsure = best && fits.length > 1 && fits[1].strength === best.strength && best.distance === null;
  const against = !inDates || far;
  const named = best && against && !unsure ? best.trip : null;
  if (!named && !(against && (best || (!inDates && far)))) return null;
  return {
    tripId: trip.id,
    key: group.key,
    day: group.day,
    activity: group.activity,
    items: group.items,
    routes: group.routes,
    likely: named ? { id: named.id, slug: named.slug, title: named.title, visibility: named.visibility } : null,
    outsideDates: !inDates,
    farKm: far ? Math.round(fromRest!) : null,
  };
}

/** A trip's days, and each of its activities, as groups to judge. */
function groupsOf(facts: Facts, tripId: string): { days: Group[]; activities: (Group & { inDay: LocalDay })[] } {
  const byDay = new Map<LocalDay, { bunches: Bunch[]; tracks: TrackFact[] }>();
  const at = (day: LocalDay) => byDay.get(day) ?? byDay.set(day, { bunches: [], tracks: [] }).get(day)!;
  for (const b of facts.bunches) if (b.tripId === tripId) at(b.day).bunches.push(b);
  for (const t of facts.tracks) if (t.tripId === tripId) at(t.day).tracks.push(t);
  const days: Group[] = [...byDay].map(([day, d]) => ({
    key: dayKey(day),
    day,
    activity: null,
    items: d.bunches.reduce((s, b) => s + b.items, 0),
    routes: d.tracks.length,
    at: whereOf(d.bunches, d.tracks),
  }));
  const activities = facts.activities.filter((a) => a.tripId === tripId).map((a) => {
    const bunches = facts.bunches.filter((b) => b.activityId === a.id);
    const tracks = facts.tracks.filter((t) => t.activityId === a.id);
    return { key: activityKey(a.id), day: a.day, inDay: a.day, activity: { id: a.id, title: a.title }, items: bunches.reduce((s, b) => s + b.items, 0), routes: tracks.length, at: whereOf(bunches, tracks) };
  });
  return { days, activities };
}

/**
 * What on these trips probably belongs on another trip: each day that does, then each activity on a day that did
 * not (an outing whose photographs and route are somewhere else from the rest of that day). `tripIds` narrows which
 * trips are judged; every trip in `facts` is still a candidate for where things belong.
 */
export function findMismatches(facts: Facts, tripIds?: string[]): Suggestion[] {
  const shapes = new Map(facts.trips.map((t) => [t.id, shapeOf(placesOf(facts, t.id))]));
  const others = facts.trips.map((t) => ({ trip: t, shape: shapes.get(t.id)! }));
  const out: Suggestion[] = [];
  for (const trip of facts.trips) {
    if (tripIds && !tripIds.includes(trip.id)) continue;
    const shape = shapes.get(trip.id)!;
    const { days, activities } = groupsOf(facts, trip.id);
    const flagged = new Set<LocalDay>();
    for (const g of days.sort((a, b) => a.day.localeCompare(b.day))) {
      const s = judge(g, trip, shape, others);
      if (s) {
        out.push(s);
        flagged.add(g.day);
      }
    }
    for (const g of activities) {
      // Asked about with its day, or answered with it: "the 3rd belongs here" covers what was done that day.
      if (flagged.has(g.inDay) || trip.kept.includes(dayKey(g.inDay)) || !g.at) continue;
      // An activity is judged only by where it was; its day's dates were judged with the day.
      const s = judge(g, trip, shape, others);
      if (s && s.farKm !== null) out.push(s);
    }
  }
  return out;
}

/**
 * A trip's days and activities that are out of place by its own lights alone (outside its dates, or far from the
 * rest of it), whatever has been answered about them. Only when there are any is it worth reading other trips.
 */
export function outOfPlace(facts: Facts, tripId: string): { day: LocalDay; outsideDates: boolean; far: boolean }[] {
  const trip = facts.trips.find((t) => t.id === tripId);
  if (!trip) return [];
  const shape = shapeOf(placesOf(facts, tripId));
  const { days, activities } = groupsOf(facts, tripId);
  return [...days, ...activities]
    .filter((g) => !trip.kept.includes(g.key) && !trip.kept.includes(dayKey(g.day)))
    .map((g) => {
      const rest = shape.main.filter((p) => p.day !== g.day);
      const from = g.at && rest.length ? nearestKm(g.at, rest) : null;
      return { day: g.day, outsideDates: !within(g.day, trip), far: from !== null && from >= shape.reach };
    })
    .filter((g) => g.outsideDates || g.far);
}

/** Groups of photographs being put on a trip, judged as they would be once there (see mismatch-facts.ts). */
export function judgeIncoming(facts: Facts, trip: TripFacts, incoming: Bunch[]): Suggestion[] {
  const shape = shapeOf(placesOf(facts, trip.id));
  const others = facts.trips.map((t) => ({ trip: t, shape: shapeOf(placesOf(facts, t.id)) }));
  const byDay = new Map<LocalDay, Bunch[]>();
  for (const b of incoming) (byDay.get(b.day) ?? byDay.set(b.day, []).get(b.day)!).push(b);
  const out: Suggestion[] = [];
  // What the member is doing now is their answer to any earlier question, so `kept` is not consulted here.
  const fresh = { ...trip, kept: [] };
  for (const [day, bunches] of [...byDay].sort(([a], [b]) => a.localeCompare(b))) {
    const s = judge({ key: dayKey(day), day, activity: null, items: bunches.reduce((n, b) => n + b.items, 0), routes: 0, at: whereOf(bunches, []) }, fresh, shape, others, false);
    if (s) out.push(s);
  }
  return out;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "34 photos", "34 photos and 1 route", "1 route". */
export function describeWhat(s: Pick<Suggestion, "items" | "routes">): string {
  const parts = [...(s.items ? [plural(s.items, "photo")] : []), ...(s.routes ? [plural(s.routes, "route")] : [])];
  return parts.join(" and ");
}

/** "about 1,800 km" */
export const aboutKm = (n: number) => `about ${(n >= 100 ? Math.round(n / 100) * 100 : Math.round(n)).toLocaleString("en-US")} km`;

/** What is being asked about, with its day: "34 photos from August 3, 2025", "The activity “Boat to Capri”". */
function whatAndWhen(s: Suggestion): { text: string; one: boolean } {
  if (s.activity) return { text: `The activity “${s.activity.title}” (${describeWhat(s) || "nothing in it yet"}, ${formatDay(s.day)})`, one: true };
  return { text: `${describeWhat(s)} from ${formatDay(s.day)}`, one: s.items + s.routes === 1 };
}

/** Why it was asked, plainly: "that day is not one of the trip's days, and it was about 1,800 km from the rest of it". */
export function why(s: Suggestion): string {
  const parts: string[] = [];
  if (s.outsideDates) parts.push("that day is not one of the trip's days");
  const they = s.activity || s.items + s.routes === 1 ? "it was" : "they were";
  if (s.farKm !== null) parts.push(`${they} ${aboutKm(s.farKm)} from the rest of the trip`);
  return parts.join(", and ");
}

/** On the trip's own page: "34 photos from August 3, 2025 look like they are from Italy 2025, not this trip." */
export function sayOnTrip(s: Suggestion): string {
  const { text, one } = whatAndWhen(s);
  if (s.likely) return `${text} ${one ? "looks like it is" : "look like they are"} from ${s.likely.title}, not this trip.`;
  return `${text} may not belong on this trip: ${why(s)}.`;
}

/** Before a batch is put on a trip: "34 photos from August 3, 2025 look like they are from Italy 2025, not Scotland 2024." */
export function sayIncoming(s: Suggestion, title: string): string {
  const { text, one } = whatAndWhen(s);
  if (s.likely) return `${text} ${one ? "looks like it is" : "look like they are"} from ${s.likely.title}, not ${title}.`;
  return `${text} may not belong on ${title}: ${why(s)}.`;
}
