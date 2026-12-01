import { haversine } from "@/lib/geo/haversine";
import { boundsOf, type Bounds } from "@/lib/geo/bounds";
import type { ColumnarPoints } from "@/lib/tracks/types";

/**
 * What the album keeps back from anybody who is not a signed-in member of the family: a visitor on a public trip,
 * whoever holds a share link, and a member reading a share page as its visitors read it (`?view=share`).
 *
 * Two things, both decided here so every way in (the map's lines and pins, the points behind the charts, a
 * photograph's details, the activity pages, the grids' place names) keeps back the same:
 *
 * - Health. Heart rate, cadence, power and calories are a person's body, not the outing's: a member who turned on
 *   "Send heart rate" did it for the family. They are never sent to a visitor, as columns, as figures or as charts.
 *
 * - Home. A walk recorded from the front door starts and ends at it, and a photograph taken in the garden is pinned
 *   on it. So every track loses its first and last `TRACK_END_TRIM_M` metres for a visitor (and every point within
 *   that distance of where it started or ended, so a loop round the block does not draw the house either), whether or
 *   not anything else is set; and an admin can name private places (a point and a radius, the Admin page's "Hide the
 *   area around home from visitors") inside which no track point and no photograph's place is sent to a visitor at all.
 *
 * Members see everything, as before. Nothing is changed in the album: this is only what a visitor is sent.
 */

/** A circle the album keeps off what visitors are sent. */
export type PrivatePlace = { lat: number; lng: number; radiusM: number };

/** A private place's radius when the admin does not say: enough to cover a street or two either side of a house. */
export const DEFAULT_PRIVATE_RADIUS_M = 500;
/** The smallest and largest radius the Admin page takes. */
export const MIN_PRIVATE_RADIUS_M = 100;
export const MAX_PRIVATE_RADIUS_M = 5000;
/** How much of each end of every track a visitor is not shown, along the way and as the crow flies. */
export const TRACK_END_TRIM_M = 200;

/** Whether a spot is inside any private place. */
export function insidePrivatePlace(lat: number, lng: number, places: readonly PrivatePlace[]): boolean {
  for (const p of places) if (haversine(lat, lng, p.lat, p.lng) <= p.radiusM) return true;
  return false;
}

/**
 * Which points of a track a visitor may be sent, as one flag per point. Dropped: the first and last
 * `TRACK_END_TRIM_M` metres along the way; anything within that distance of the first or last point as the crow
 * flies (a loop, or an out-and-back, passes the door again); and anything inside a private place. A track shorter
 * than both ends together keeps nothing, which is right: all of it is near where it started.
 */
export function visitorKeeps(lat: readonly number[], lng: readonly number[], places: readonly PrivatePlace[]): boolean[] {
  const n = Math.min(lat.length, lng.length);
  const keep = new Array<boolean>(n).fill(false);
  if (n === 0) return keep;
  const along = new Array<number>(n);
  along[0] = 0;
  for (let i = 1; i < n; i++) along[i] = along[i - 1] + haversine(lat[i - 1], lng[i - 1], lat[i], lng[i]);
  const total = along[n - 1];
  const ends: PrivatePlace[] = [
    { lat: lat[0], lng: lng[0], radiusM: TRACK_END_TRIM_M },
    { lat: lat[n - 1], lng: lng[n - 1], radiusM: TRACK_END_TRIM_M },
  ];
  for (let i = 0; i < n; i++) {
    if (along[i] < TRACK_END_TRIM_M || total - along[i] < TRACK_END_TRIM_M) continue;
    if (insidePrivatePlace(lat[i], lng[i], ends) || insidePrivatePlace(lat[i], lng[i], places)) continue;
    keep[i] = true;
  }
  return keep;
}

/** A stored line (`[lat, lng]` pairs, as `Track.simplified` and `Track.overview` hold it) as a visitor is sent it. */
export function lineForVisitors(line: readonly [number, number][], places: readonly PrivatePlace[]): [number, number][] {
  const keep = visitorKeeps(line.map((p) => p[0]), line.map((p) => p[1]), places);
  return line.filter((_, i) => keep[i]);
}

/** The box round what a visitor is sent of a line, so a map's bounds do not give back the ends it trimmed. */
export function boundsForVisitors(line: readonly [number, number][]): Bounds | null {
  return boundsOf(line.map(([lat, lng]) => ({ lat, lng })));
}

/** The columns of a track that are a person's body rather than the outing. */
export const HEALTH_COLUMNS = ["hr", "cad", "pwr"] as const satisfies readonly (keyof ColumnarPoints)[];

/**
 * A track's full-resolution points as a visitor is sent them: no heart rate, cadence or power, and the ends and the
 * private places cut out (see `visitorKeeps`). Every other column is cut to the same points, so the charts still line up.
 */
export function pointsForVisitors(col: ColumnarPoints, places: readonly PrivatePlace[]): ColumnarPoints {
  const keep = visitorKeeps(col.lat, col.lng, places);
  const pick = <T>(a: T[] | undefined): T[] | undefined => (a ? a.filter((_, i) => keep[i]) : undefined);
  const out: ColumnarPoints = { t: pick(col.t)!, lat: pick(col.lat)!, lng: pick(col.lng)! };
  if (col.ele) out.ele = pick(col.ele);
  if (col.spd) out.spd = pick(col.spd);
  if (col.dist) out.dist = pick(col.dist);
  if (col.filled) out.filled = pick(col.filled);
  return out;
}

/** The summary figures that are a person's body rather than the outing. */
export const HEALTH_STATS = ["avgHr", "maxHr", "avgCadence", "maxCadence", "avgPower", "maxPower", "normalizedPower", "calories"] as const;

/** A track's summary as a visitor is sent it: distance, time, climb and speed, and none of the health figures. */
export function statsForVisitors<T extends object>(stats: T): T {
  const out = { ...stats } as Record<string, unknown>;
  for (const k of HEALTH_STATS) if (k in out) out[k] = null;
  return out as T;
}

/**
 * A track as an activity page or card hands it on, for a visitor: its line trimmed and its health figures gone. A
 * member's is handed back as it is.
 */
export function trackForViewer<T extends { simplified: unknown; stats: object | null }>(track: T | null, member: boolean, places: readonly PrivatePlace[]): T | null {
  if (!track || member) return track;
  const line = Array.isArray(track.simplified) ? (track.simplified as [number, number][]) : [];
  return { ...track, simplified: lineForVisitors(line, places), stats: track.stats ? statsForVisitors(track.stats) : null };
}

/** Where a photograph was taken, for a visitor: withheld altogether inside a private place, place name and all. */
export function placeForVisitors<T extends { lat: number | null; lng: number | null; placeName?: string | null }>(photo: T, places: readonly PrivatePlace[]): T {
  if (photo.lat === null || photo.lng === null || !insidePrivatePlace(photo.lat, photo.lng, places)) return photo;
  return { ...photo, lat: null, lng: null, ...("placeName" in photo ? { placeName: null } : {}) };
}
