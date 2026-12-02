import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { encodePoints } from "@/lib/tracks/encode";
import { haversine } from "@/lib/geo/haversine";
import { TRACK_END_TRIM_M } from "@/lib/privacy/visitors";
import { resetTestDb } from "../helpers/reset";

vi.hoisted(() => { process.env.APP_URL = process.env.APP_URL || "https://album.example"; });
// Who is asking: an anonymous visitor holding whatever share cookies the test hands them, or a member.
const who = vi.hoisted(() => ({ member: false, tokens: new Map<string, string>() }));
vi.mock("@/lib/auth/viewer", () => ({
  SHARE_COOKIE_PREFIX: "share_",
  getViewer: async () => (who.member ? { kind: "user", user: { id: "m", email: "m@example.com", name: null, role: "MEMBER" }, shareTokens: who.tokens } : { kind: "anonymous", user: null, shareTokens: who.tokens }),
  requireAdminOrThrow: async () => ({ id: "admin" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { GET as trackPoints } from "@/app/api/tracks/[id]/points/route";
import { GET as tripGeojson } from "@/app/api/trips/[slug]/geojson/route";
import { GET as activityGeojson } from "@/app/api/activities/[id]/geojson/route";
import { GET as photoInfo } from "@/app/api/photos/[id]/info/route";
import { GET as tripPhotos } from "@/app/api/trips/[slug]/photos/route";
import { forgetMapStates } from "@/lib/map/cache";
import { activitiesForViewer, placesForViewer } from "@/lib/privacy/places";
import { tripSlides } from "@/lib/photos/slideshow";
import { addPrivatePlace } from "@/lib/privacy/manage";
import { GET as tripDownload } from "@/app/api/trips/[slug]/download/route";
import { generateMetadata as activityLinkPreview } from "@/app/share/a/[token]/page";

const ctx = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
const req = (path: string) => new Request(`https://album.example${path}`);
const at = (m: number) => new Date(Date.UTC(2025, 7, 11, 10, m));

// A ride that leaves the front door, goes four kilometres north and comes back a little to the east.
const HOME = { lat: 44.3, lng: -68.2 };
const route = [...Array.from({ length: 81 }, (_, i) => ({ lat: HOME.lat + i * 0.00045, lng: HOME.lng })), ...Array.from({ length: 81 }, (_, i) => ({ lat: HOME.lat + (80 - i) * 0.00045, lng: HOME.lng + 0.0001 }))];

describe("what a visitor to a public trip is sent", () => {
  let trackId: string, activityId: string, atHome: string, away: string;

  beforeEach(async () => {
    await resetTestDb();
    forgetMapStates();
    who.member = false;
    who.tokens = new Map();
    const u = await db.user.create({ data: { email: "jo@example.com", name: "Jo", role: "ADMIN" } });
    const trip = await db.trip.create({ data: { slug: "ride", title: "Ride", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: u.id, visibility: "PUBLIC" } });
    const pts = route.map((p, i) => ({ t: at(0).getTime() + i * 10_000, ...p, hr: 151, cad: 88, pwr: 222 }));
    const { blob, startTime, endTime } = encodePoints(pts);
    const track = await db.track.create({
      data: {
        tripId: trip.id, uploaderId: u.id, source: "FIT", name: "ride.fit", startTime, endTime, pointCount: pts.length, minLat: HOME.lat, maxLat: HOME.lat + 0.036, minLng: HOME.lng, maxLng: HOME.lng + 0.0001,
        simplified: pts.map((p) => [p.lat, p.lng]), pointsBlob: new Uint8Array(blob), hasHeartRate: true, hasCadence: true, hasPower: true,
        stats: { create: { distanceM: 8000, movingTimeS: 1600, elapsedTimeS: 1620, avgHr: 151, maxHr: 177, avgCadence: 88, avgPower: 222, maxPower: 555, normalizedPower: 233, calories: 666 } },
      },
    });
    trackId = track.id;
    activityId = (await db.activity.create({ data: { tripId: trip.id, title: "Morning ride", type: "BIKE", startTime: at(0), endTime: at(30), trackId: track.id, shareToken: "ride-token" } })).id;
    const photo = (name: string, lat: number, placeName: string) =>
      db.photo.create({ data: { uploaderId: u.id, tripId: trip.id, activityId, originalName: name, mimeType: "image/jpeg", storageKey: name, originalPath: `${name}/o.jpg`, sizeBytes: 1, status: "READY", lat, lng: HOME.lng, placeName, gpsSource: "EXIF", takenAt: at(5), width: 10, height: 10 } });
    atHome = (await photo("garden.jpg", HOME.lat + 0.0005, "12 Elm Street")).id;
    away = (await photo("summit.jpg", HOME.lat + 0.03, "Cadillac Mountain")).id;
  });

  const points = async (query = "") => (await (await trackPoints(req(`/api/tracks/${trackId}/points${query}`), ctx({ id: trackId }))).json()).points;
  const home = async () => addPrivatePlace({ label: "Home", where: `${HOME.lat}, ${HOME.lng}`, radiusM: 500, adminId: "admin" });

  it("track points: no health columns, and not the ends of the ride", async () => {
    const col = await points();
    expect(col.hr).toBeUndefined();
    expect(col.cad).toBeUndefined();
    expect(col.pwr).toBeUndefined();
    expect(col.lat.length).toBeGreaterThan(0);
    for (let i = 0; i < col.lat.length; i++) expect(haversine(col.lat[i], col.lng[i], HOME.lat, HOME.lng)).toBeGreaterThanOrEqual(TRACK_END_TRIM_M);
    // A member sees it all, and a member reading it as a share page's visitors do does not.
    who.member = true;
    const all = await points();
    expect(all.hr).toHaveLength(route.length);
    expect((await points("?view=share")).hr).toBeUndefined();
  });

  it("track points: nothing inside a private place", async () => {
    await home();
    const col = await points();
    for (let i = 0; i < col.lat.length; i++) expect(haversine(col.lat[i], col.lng[i], HOME.lat, HOME.lng)).toBeGreaterThan(500);
  });

  it("the trip's map: the line trimmed, its box drawn round what is left, and no pin inside a private place", async () => {
    await home();
    const body = await (await tripGeojson(req("/api/trips/ride/geojson"), ctx({ slug: "ride" }))).json();
    const line: [number, number][] = body.tracks.features[0].geometry.coordinates;
    for (const [lng, lat] of line) expect(haversine(lat, lng, HOME.lat, HOME.lng)).toBeGreaterThan(500);
    expect(body.bounds[0][1]).toBeGreaterThan(HOME.lat + 0.004);
    expect(body.photos.points.map((p: [string]) => p[0])).toEqual([away]);
    // A member's map is as it always was.
    who.member = true;
    const member = await (await tripGeojson(req("/api/trips/ride/geojson"), ctx({ slug: "ride" }))).json();
    expect(member.photos.points.map((p: [string]) => p[0]).sort()).toEqual([atHome, away].sort());
    expect(member.tracks.features[0].geometry.coordinates).toHaveLength(route.length);
  });

  it("a private place added after a visitor's map was worked out is honoured at once", async () => {
    const before = await (await tripGeojson(req("/api/trips/ride/geojson"), ctx({ slug: "ride" }))).json();
    expect(before.photos.points).toHaveLength(2);
    await home();
    const after = await (await tripGeojson(req("/api/trips/ride/geojson"), ctx({ slug: "ride" }))).json();
    expect(after.photos.points.map((p: [string]) => p[0])).toEqual([away]);
  });

  it("an activity's link: its map trimmed, and no photograph inside a private place", async () => {
    await home();
    who.tokens.set(`activity_${activityId}`, "ride-token");
    const body = await (await activityGeojson(req(`/api/activities/${activityId}/geojson`), ctx({ id: activityId }))).json();
    expect(body.photos.features.map((f: { properties: { id: string } }) => f.properties.id)).toEqual([away]);
    for (const [lng, lat] of body.tracks.features[0].geometry.coordinates) expect(haversine(lat, lng, HOME.lat, HOME.lng)).toBeGreaterThan(500);
    expect(body.bounds[0][1]).toBeGreaterThan(HOME.lat + 0.004);
  });

  it("a photograph's details: no spot and no place name inside a private place", async () => {
    await home();
    const info = async (id: string) => (await (await photoInfo(req(`/api/photos/${id}/info`), ctx({ id }))).json()) as { lat: number | null; lng: number | null; placeName: string | null };
    expect(await info(atHome)).toMatchObject({ lat: null, lng: null, placeName: null });
    expect(await info(away)).toMatchObject({ placeName: "Cadillac Mountain" });
    expect((await info(away)).lat).not.toBeNull();
    who.member = true;
    expect(await info(atHome)).toMatchObject({ placeName: "12 Elm Street" });
  });

  it("the gallery's tiles, slideshow, activity cards and activity pages: no place name at home, no health figures", async () => {
    await home();
    const tiles = (await (await tripPhotos(new NextRequest("https://album.example/api/trips/ride/photos"), ctx({ slug: "ride" }))).json()).photos as { id: string; placeName: string | null }[];
    expect(tiles.find((t) => t.id === atHome)?.placeName).toBeNull();
    expect(tiles.find((t) => t.id === away)?.placeName).toBe("Cadillac Mountain");
    const trip = await db.trip.findUniqueOrThrow({ where: { slug: "ride" } });
    const slides = await tripSlides(trip.id, false);
    expect(slides.find((s) => s.id === atHome)?.place).toBeNull();
    expect((await tripSlides(trip.id, true)).find((s) => s.id === atHome)?.place).toBe("12 Elm Street");
    const activity = await db.activity.findUniqueOrThrow({ where: { id: activityId }, include: { track: { select: { simplified: true, stats: true } } } });
    const [shown] = await activitiesForViewer([activity], false);
    expect(shown.track!.stats).toMatchObject({ avgHr: null, maxHr: null, avgPower: null, calories: null, distanceM: 8000 });
    expect(JSON.stringify(shown.track!.stats)).not.toMatch(/151|177|666|555/);
    const [mine] = await activitiesForViewer([activity], true);
    expect(mine.track!.stats).toMatchObject({ avgHr: 151, calories: 666 });
    const photos = await db.photo.findMany({ where: { id: atHome } });
    expect((await placesForViewer(photos, false))[0]).toMatchObject({ lat: null, lng: null, placeName: null });
  });

  it("a link's preview card: no health figures and no coordinates", async () => {
    const meta = await activityLinkPreview({ params: Promise.resolve({ token: "ride-token" }) } as never);
    const text = JSON.stringify(meta);
    expect(meta.title).toBe("Morning ride");
    expect(text).not.toMatch(/bpm|heart|kcal|\b151\b|\b666\b/i);
    expect(text).not.toContain("44.3");
    expect(text).not.toContain("12 Elm Street");
  });

  it("downloads: a visitor is given no zip of the trip at all", async () => {
    const res = await tripDownload(req("/api/trips/ride/download"), ctx({ slug: "ride" }) as never);
    expect(res.status).not.toBe(200);
    expect(res.headers.get("content-type") ?? "").not.toContain("zip");
  });
});
