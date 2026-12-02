import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { canViewCollection, canViewTrip } from "@/lib/auth/access";
import { buildCollectionMapPayload, buildCollectionMapView, buildMapPayload, buildMapView, type MapPhotos } from "@/lib/map/geojson";
import { parseGalleryFilter } from "@/lib/photos/filters";
import { CAST_LINK_MS, castKey, castKeys, readCastLink, signCastLink } from "@/lib/cast/link";

/**
 * A map on the television: the album's, a trip's (or one of its activities') or a collection's, following the map on
 * the phone. The television cannot sign in, so, as for a photo, the phone is given an address the album has signed
 * (see `lib/cast/link`): good for an hour, for that one map, and only as the member who asked for it would see it.
 * Its answer is what a television needs to draw the map and no more: the routes, thinned, and where photographs
 * were taken, as points without names or ids, at most a couple of thousand of them.
 */
export type CastMapScope = { kind: "album" } | { kind: "trip"; slug: string; activity?: string | null } | { kind: "collection"; slug: string };

/** The most photographs, and points along the routes, a television is sent: a Chromecast has little memory. */
export const CAST_MAP_POINTS = 2000;
export const CAST_MAP_LINE_POINTS = 6000;
const PER_LINE = 400;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SLUG = /^[a-z0-9-]{1,120}$/;

/** What is signed: the member, and which map. Never a photograph's id, so neither kind of address opens the other. */
function signedName(userId: string, scope: CastMapScope): string {
  const slug = scope.kind === "album" ? "" : scope.slug;
  const activity = scope.kind === "trip" ? scope.activity ?? "" : "";
  return `map:${userId}:${scope.kind}:${slug}:${activity}`;
}

/** The address a television fetches the map from, signed for this member and this map. */
export async function castMapUrl(userId: string, scope: CastMapScope, now = Date.now(), life = CAST_LINK_MS): Promise<string> {
  const q = new URLSearchParams({ u: userId, of: scope.kind });
  if (scope.kind !== "album") q.set("slug", scope.slug);
  if (scope.kind === "trip" && scope.activity) q.set("activity", scope.activity);
  q.set("cast", signCastLink(await castKey(), signedName(userId, scope), now + life));
  return `/api/cast/map?${q.toString()}`;
}

/** Which map an address names, or null when it names none properly. */
export function readCastMapScope(sp: URLSearchParams): CastMapScope | null {
  const of = sp.get("of");
  const slug = sp.get("slug") ?? "";
  const activity = sp.get("activity");
  if (of === "album") return { kind: "album" };
  if (!SLUG.test(slug)) return null;
  if (of === "collection") return { kind: "collection", slug };
  if (of === "trip") {
    if (activity !== null && !ID.test(activity)) return null;
    return { kind: "trip", slug, activity };
  }
  return null;
}

/** Which map the phone is asking for, from the member route's question (`?trip=` or `?collection=`, else the album's). */
export function askedCastMapScope(sp: URLSearchParams): CastMapScope | "bad" {
  const trip = sp.get("trip");
  const collection = sp.get("collection");
  const activity = sp.get("activity");
  if (trip && collection) return "bad";
  if (trip) return SLUG.test(trip) && (activity === null || ID.test(activity)) ? { kind: "trip", slug: trip, activity } : "bad";
  if (collection) return SLUG.test(collection) ? { kind: "collection", slug: collection } : "bad";
  return { kind: "album" };
}

/** Whether this member may see this map at all, as the album's own map routes decide it. */
export async function mayCastMap(viewer: Viewer, scope: CastMapScope): Promise<boolean> {
  if (viewer.kind !== "user") return false;
  if (scope.kind === "trip") {
    const trip = await db.trip.findUnique({ where: { slug: scope.slug, deletingAt: null }, select: { id: true, visibility: true, shareToken: true } });
    return Boolean(trip && canViewTrip(viewer, trip));
  }
  if (scope.kind === "collection") {
    const collection = await db.collection.findUnique({ where: { slug: scope.slug }, select: { id: true, visibility: true, shareToken: true } });
    return Boolean(collection && canViewCollection(viewer, collection));
  }
  return true;
}

/** A route thinned to at most `most` points, its ends kept. */
export function thin(line: number[][], most: number): number[][] {
  if (line.length <= most) return line;
  const step = (line.length - 1) / (most - 1);
  const out: number[][] = [];
  for (let i = 0; i < most - 1; i++) out.push(line[Math.round(i * step)]!);
  out.push(line[line.length - 1]!);
  return out;
}

const round = (x: number) => Math.round(x * 1e5) / 1e5;

/** The whole map, seen from far off, for when it holds too many photographs to send one by one. */
const WORLD = { west: -180, south: -85, east: 180, north: 85, zoom: 2 };

export type CastMapData = {
  /** Each route as [lng, lat] points, with its colour. */
  lines: { colour: string; points: number[][] }[];
  /** Photographs one by one, as [lng, lat]. */
  pins: number[][];
  /** Photographs grouped where there are too many: where, and how many. */
  groups: { at: number[]; n: number }[];
  /** West, south, east, north, or null when nothing is on the map. */
  bounds: number[] | null;
};

/**
 * The map as the television draws it, when the address is the album's own signature for this member and this map
 * and its time is not up; otherwise a refusal. The member must still be a member who may see that map.
 */
export async function castMapData(sp: URLSearchParams, now = Date.now()): Promise<Response> {
  const headers = { "Cache-Control": "private, no-store" };
  const refused = () => Response.json({ error: "Unauthorized" }, { status: 401, headers });
  const scope = readCastMapScope(sp);
  const userId = sp.get("u") ?? "";
  if (!scope || !ID.test(userId)) return refused();
  // Any of the album's current keys, as for a photograph's address, so a key rotation does not stop a map mid-show.
  const name = signedName(userId, scope);
  if (!(await castKeys()).some((key) => readCastLink(key, name, sp.get("cast"), now))) return refused();
  const found = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true, name: true, role: true, removingAt: true } });
  // A member being removed is signed out everywhere, and so is every map they put on a television.
  if (!found || found.removingAt) return refused();
  const viewer: Viewer = { kind: "user", user: { id: found.id, email: found.email, name: found.name, role: found.role }, shareTokens: new Map() };
  if (!(await mayCastMap(viewer, scope))) return refused();

  const filter = parseGalleryFilter({}, { member: true, inTrip: scope.kind === "trip" });
  let photos: MapPhotos;
  let tracks: { geometry: { coordinates: number[][] }; properties: Record<string, unknown> }[] = [];
  let bounds: number[] | null = null;
  if (scope.kind === "collection") {
    const collection = (await db.collection.findUnique({ where: { slug: scope.slug }, select: { id: true } }))!;
    const payload = await buildCollectionMapPayload(viewer, collection.id, filter);
    photos = payload.photos.complete ? payload.photos : await buildCollectionMapView(viewer, collection.id, filter, WORLD);
    bounds = payload.bounds ? [payload.bounds[0][0], payload.bounds[0][1], payload.bounds[1][0], payload.bounds[1][1]] : null;
  } else {
    const tripId = scope.kind === "trip" ? (await db.trip.findUnique({ where: { slug: scope.slug }, select: { id: true } }))!.id : undefined;
    const payload = await buildMapPayload(viewer, tripId, filter);
    photos = payload.photos.complete ? payload.photos : await buildMapView(viewer, tripId, filter, WORLD);
    tracks = payload.tracks.features as unknown as typeof tracks;
    if (scope.kind === "trip" && scope.activity) tracks = tracks.filter((t) => t.properties.activityId === scope.activity);
    bounds = payload.bounds ? [payload.bounds[0][0], payload.bounds[0][1], payload.bounds[1][0], payload.bounds[1][1]] : null;
  }

  let budget = CAST_MAP_LINE_POINTS;
  const lines: CastMapData["lines"] = [];
  for (const t of tracks) {
    const coordinates = t.geometry.coordinates;
    if (coordinates.length < 2 || budget < 2) continue;
    const points = thin(coordinates, Math.min(PER_LINE, budget)).map(([lng, lat]) => [round(lng!), round(lat!)]);
    budget -= points.length;
    lines.push({ colour: typeof t.properties.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(t.properties.color) ? t.properties.color : "#2563eb", points });
  }
  // An activity's map opens on its route.
  if (scope.kind === "trip" && scope.activity && lines.length) {
    const all = lines.flatMap((l) => l.points);
    bounds = [Math.min(...all.map((p) => p[0]!)), Math.min(...all.map((p) => p[1]!)), Math.max(...all.map((p) => p[0]!)), Math.max(...all.map((p) => p[1]!))];
  }
  const data: CastMapData = {
    lines,
    pins: photos.points.slice(0, CAST_MAP_POINTS).map((p) => [round(p[1]), round(p[2])]),
    groups: photos.cells.slice(0, CAST_MAP_POINTS).map((c) => ({ at: [round(c.at[0]), round(c.at[1])], n: c.n })),
    bounds,
  };
  return Response.json(data, { headers });
}
