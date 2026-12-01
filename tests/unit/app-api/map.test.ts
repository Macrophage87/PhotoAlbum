import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { createDeviceToken } from "@/lib/auth/device-token";
import { GET as albumMap } from "@/app/api/v1/album/map/route";
import { GET as mapPhotos } from "@/app/api/v1/album/map/photos/route";
import { GET as tripMap } from "@/app/api/v1/album/trips/[slug]/map/route";
import { GET as collectionMap } from "@/app/api/v1/album/collections/[slug]/map/route";

const req = (path: string, token?: string) => new Request(`http://album.test${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const slug = (s: string) => ({ params: Promise.resolve({ slug: s }) });

/** The app's maps: where the family's photographs were taken, and its tracks, for members only. */
describe("maps in the app", () => {
  let token: string, userId: string, tripId: string, otherTripId: string, ids: Record<string, string>;

  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    token = (await createDeviceToken(db, userId, "Pixel")).token;
    tripId = (await db.trip.create({ data: { slug: "coast", title: "Coast", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: userId } })).id;
    otherTripId = (await db.trip.create({ data: { slug: "hills", title: "Hills", startDate: new Date("2025-09-10"), endDate: new Date("2025-09-12"), createdById: userId } })).id;
    const trackId = (
      await db.track.create({
        data: { tripId, uploaderId: userId, source: "GPX", name: "Walk", startTime: new Date("2025-08-11T12:00:00Z"), endTime: new Date("2025-08-11T15:00:00Z"), pointCount: 2, minLat: 44, maxLat: 44.1, minLng: -68.1, maxLng: -68, simplified: [[44, -68], [44.1, -68.1]], pointsBlob: new Uint8Array(0) },
      })
    ).id;
    await db.activity.create({ data: { tripId, title: "Walk", type: "HIKE", startTime: new Date("2025-08-11T12:00:00Z"), endTime: new Date("2025-08-11T15:00:00Z"), trackId } });
    const photo = async (name: string, data: Record<string, unknown>) =>
      (await db.photo.create({ data: { originalName: `${name}.jpg`, mimeType: "image/jpeg", storageKey: name, originalPath: `${name}/o.jpg`, sizeBytes: 1, status: "READY", uploaderId: userId, caption: `The ${name} one`, takenAt: new Date("2025-08-11T13:00:00Z"), ...data } })).id;
    ids = {
      placed: await photo("placed", { tripId, lat: 44.05, lng: -68.05 }),
      unplaced: await photo("unplaced", { tripId }),
      elsewhere: await photo("elsewhere", { tripId: otherTripId, lat: 45, lng: -70 }),
      trashed: await photo("trashed", { tripId, lat: 44, lng: -68, trashedAt: new Date(), trashedById: userId, trashReason: "BLURRY" }),
    };
    const collectionId = (await db.collection.create({ data: { slug: "best", title: "Best", createdById: userId } })).id;
    await db.collectionItem.create({ data: { collectionId, photoId: ids.elsewhere, addedById: userId } });
  });

  it("is refused without a phone's token, even for a public trip", async () => {
    await db.trip.update({ where: { id: tripId }, data: { visibility: "PUBLIC" } });
    expect((await albumMap(req("/api/v1/album/map"))).status).toBe(401);
    expect((await tripMap(req("/api/v1/album/trips/coast/map"), slug("coast"))).status).toBe(401);
    expect((await collectionMap(req("/api/v1/album/collections/best/map"), slug("best"))).status).toBe(401);
    expect((await mapPhotos(req(`/api/v1/album/map/photos?ids=${ids.placed}`))).status).toBe(401);
  });

  it("draws every private trip's placed photographs on the album's map for a member", async () => {
    const body = await (await albumMap(req("/api/v1/album/map", token))).json();
    expect(body.photos.complete).toBe(true);
    expect(body.photos.points.map((p: unknown[]) => p[0]).sort()).toEqual([ids.placed, ids.elsewhere].sort());
    expect(body.total).toBe(2);
    expect(body.tracks.features).toHaveLength(1);
    // Drawn on the website's own basemap, in the default theme's colours.
    expect(body.basemap.style.sources.basemap.tiles[0]).toMatch(/\{z\}\/\{x\}\/\{y\}/);
    expect(body.colours).toMatchObject({ track: expect.stringMatching(/^#/), marker: expect.stringMatching(/^#/), cluster: expect.stringMatching(/^#/) });
  });

  it("draws one trip's photographs and its track, the line in longitude then latitude", async () => {
    const body = await (await tripMap(req("/api/v1/album/trips/coast/map", token), slug("coast"))).json();
    expect(body.photos.points.map((p: unknown[]) => p[0])).toEqual([ids.placed]);
    const line = body.tracks.features[0];
    expect(line.properties).toMatchObject({ activityTitle: "Walk", source: "GPX" });
    expect(line.geometry.coordinates).toEqual([[-68, 44], [-68.1, 44.1]]);
    expect(body.bounds).not.toBeNull();
    expect((await tripMap(req("/api/v1/album/trips/nowhere/map", token), slug("nowhere"))).status).toBe(404);
  });

  it("draws a collection's photographs and no tracks", async () => {
    const body = await (await collectionMap(req("/api/v1/album/collections/best/map", token), slug("best"))).json();
    expect(body.photos.points.map((p: unknown[]) => p[0])).toEqual([ids.elsewhere]);
    expect(body.tracks.features).toEqual([]);
    expect((await collectionMap(req("/api/v1/album/collections/nowhere/map", token), slug("nowhere"))).status).toBe(404);
  });

  it("answers a view with only the photographs in it, and refuses a bad one", async () => {
    const view = await (await albumMap(req("/api/v1/album/map?bbox=-69,43,-67,45&zoom=8", token))).json();
    expect(view.points.map((p: unknown[]) => p[0])).toEqual([ids.placed]);
    expect((await albumMap(req("/api/v1/album/map?bbox=-69,43&zoom=8", token))).status).toBe(400);
  });

  it("describes a tapped pin, but never one in the trash", async () => {
    const body = await (await mapPhotos(req(`/api/v1/album/map/photos?ids=${ids.placed},${ids.trashed}`, token))).json();
    expect(body.photos).toHaveLength(1);
    expect(body.photos[0]).toMatchObject({ id: ids.placed, caption: "The placed one", trip: { slug: "coast", title: "Coast" }, activityTitle: null, uploadedBy: "Pat" });
    expect(body.photos[0].mediumUrl).toMatch(new RegExp(`^/api/photos/${ids.placed}/medium`));
    expect((await mapPhotos(req("/api/v1/album/map/photos", token))).status).toBe(400);
  });
});
