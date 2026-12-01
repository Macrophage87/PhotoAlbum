import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { DEFAULT_PRIVATE_RADIUS_M, MAX_PRIVATE_RADIUS_M, MIN_PRIVATE_RADIUS_M } from "./visitors";

/** At most this many private places: a home or two, a grandparent's, a school. */
export const MAX_PRIVATE_PLACES = 10;

/**
 * "44.3, -68.2", "44.3 -68.2", or a map link with the two numbers in it (Google's `@44.3,-68.2,15z` or `?q=44.3,-68.2`,
 * OpenStreetMap's `#map=15/44.3/-68.2`): whatever an admin is likely to paste. Null when it is none of these.
 */
export function parseWhere(text: string): { lat: number; lng: number } | null {
  const t = text.trim();
  const osm = /#map=\d+(?:\.\d+)?\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/.exec(t);
  const pair = osm ?? /(-?\d{1,3}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)/.exec(t);
  if (!pair) return null;
  const lat = Number(pair[1]);
  const lng = Number(pair[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return null;
  // A street's width is all the precision a circle of hundreds of metres needs.
  return { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5 };
}

/** The radius the admin chose, held to what the form offers. */
export function parseRadius(raw: unknown): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PRIVATE_RADIUS_M;
  return Math.min(MAX_PRIVATE_RADIUS_M, Math.max(MIN_PRIVATE_RADIUS_M, n));
}

/** An address looked up with the album's address lookup, when it is on: the first answer, or null. */
async function lookUp(address: string): Promise<{ lat: number; lng: number } | null> {
  const e = env();
  if (!e.GEOCODER_ENABLED) return null;
  const u = new URL(e.GEOCODER_URL);
  u.searchParams.set("q", address.slice(0, 200));
  u.searchParams.set("format", "jsonv2");
  u.searchParams.set("limit", "1");
  u.searchParams.set("addressdetails", "0");
  try {
    const res = await fetch(u, { headers: { "user-agent": `FamilyAlbum/1.0 (${new URL(e.APP_URL).host})`, accept: "application/json" }, signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) return null;
    const [hit] = (await res.json()) as { lat?: string; lon?: string }[];
    return hit ? parseWhere(`${hit.lat}, ${hit.lon}`) : null;
  } catch {
    return null;
  }
}

export type AddPlaceResult = { ok: true } | { ok: false; message: string };

/** Add a private place from the Admin page's form: where (a pin, a map link or an address), how far round, and a name. */
export async function addPrivatePlace(input: { label: string; where: string; radiusM: unknown; adminId: string }): Promise<AddPlaceResult> {
  const where = input.where.trim();
  if (!where) return { ok: false, message: "Say where it is: an address, or the two numbers from a map pin." };
  if ((await db.privatePlace.count()) >= MAX_PRIVATE_PLACES) return { ok: false, message: `There are already ${MAX_PRIVATE_PLACES} hidden areas. Remove one first.` };
  const spot = parseWhere(where) ?? (await lookUp(where));
  if (!spot) return { ok: false, message: "That place could not be found. Try the two numbers from a map pin, like 44.30, -68.20." };
  const label = input.label.trim().slice(0, 60) || "Home";
  await db.privatePlace.create({ data: { label, lat: spot.lat, lng: spot.lng, radiusM: parseRadius(input.radiusM), createdById: input.adminId } });
  return { ok: true };
}

export async function removePrivatePlace(id: string): Promise<void> {
  await db.privatePlace.deleteMany({ where: { id } });
}

export async function listPrivatePlaces() {
  return db.privatePlace.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, label: true, lat: true, lng: true, radiusM: true } });
}
