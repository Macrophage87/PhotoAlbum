import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { createDeviceToken } from "@/lib/auth/device-token";
import { GET, POST } from "@/app/api/v1/album/share/route";
import { GET as tripItems } from "@/app/api/v1/album/trips/[slug]/route";

const req = (path: string, token?: string, body?: unknown) =>
  new Request(`http://album.test${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

/** The app's Share screen: who can see a trip, a collection or an activity, and its link. */
describe("sharing from the app", () => {
  let token: string, otherToken: string, userId: string, tripId: string, photoId: string, activityId: string;

  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    const otherId = (await db.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    token = (await createDeviceToken(db, userId, "Pixel")).token;
    otherToken = (await createDeviceToken(db, otherId, "Galaxy")).token;
    tripId = (await db.trip.create({ data: { slug: "coast", title: "Coast", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: userId } })).id;
    activityId = (await db.activity.create({ data: { tripId, title: "Walk", type: "HIKE", startTime: new Date("2025-08-11T12:00:00Z"), endTime: new Date("2025-08-11T15:00:00Z") } })).id;
    photoId = (await db.photo.create({ data: { tripId, activityId, uploaderId: userId, originalName: "a", mimeType: "image/jpeg", storageKey: "a", originalPath: "a/o.jpg", sizeBytes: 1, status: "READY", width: 100, height: 80, takenAt: new Date("2025-08-11T13:00:00Z") } })).id;
  });

  it("is refused without a phone's token", async () => {
    expect((await GET(req("/api/v1/album/share?kind=trip&slug=coast"))).status).toBe(401);
    expect((await POST(req("/api/v1/album/share", undefined, { kind: "trip", slug: "coast", visibility: "LINK" }))).status).toBe(401);
  });

  it("says a new trip is for the family only, and that its maker may change that", async () => {
    const body = await (await GET(req("/api/v1/album/share?kind=trip&slug=coast", token))).json();
    expect(body).toMatchObject({ kind: "trip", title: "Coast", visibility: "PRIVATE", link: null, canChange: true });
    expect(body.choices.map((c: { value: string }) => c.value)).toEqual(["PRIVATE", "LINK", "PUBLIC"]);
    expect((await (await GET(req("/api/v1/album/share?kind=trip&slug=coast", otherToken))).json()).canChange).toBe(false);
    expect((await GET(req("/api/v1/album/share?kind=trip&slug=nowhere", token))).status).toBe(404);
  });

  it("makes a link, keeps it, replaces it, and drops it", async () => {
    const before = (await db.photo.findUniqueOrThrow({ where: { id: photoId } })).imageVersion;
    const linked = await (await POST(req("/api/v1/album/share", token, { kind: "trip", slug: "coast", visibility: "LINK" }))).json();
    const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
    expect(trip.visibility).toBe("LINK");
    expect(linked.link).toBe(`${new URL(linked.link).origin}/share/${trip.shareToken}`);
    expect((await db.photo.findUniqueOrThrow({ where: { id: photoId } })).imageVersion).toBeGreaterThan(before);

    const same = await (await POST(req("/api/v1/album/share", token, { kind: "trip", slug: "coast", visibility: "LINK" }))).json();
    expect(same.link).toBe(linked.link);
    const fresh = await (await POST(req("/api/v1/album/share", token, { kind: "trip", slug: "coast", newLink: true }))).json();
    expect(fresh.link).not.toBe(linked.link);

    const closed = await (await POST(req("/api/v1/album/share", token, { kind: "trip", slug: "coast", visibility: "PRIVATE" }))).json();
    expect(closed).toMatchObject({ visibility: "PRIVATE", link: null });
    expect((await db.trip.findUniqueOrThrow({ where: { id: tripId } })).shareToken).toBeNull();
  });

  it("lets only the maker change it", async () => {
    const res = await POST(req("/api/v1/album/share", otherToken, { kind: "trip", slug: "coast", visibility: "PUBLIC" }));
    expect(res.status).toBe(403);
    expect((await db.trip.findUniqueOrThrow({ where: { id: tripId } })).visibility).toBe("PRIVATE");
  });

  it("shares a collection by link", async () => {
    await db.collection.create({ data: { slug: "best", title: "Best", createdById: userId } });
    const body = await (await POST(req("/api/v1/album/share", token, { kind: "collection", slug: "best", visibility: "LINK" }))).json();
    expect(body.link).toMatch(/\/share\/c\/[\w-]+$/);
  });

  it("shares one activity without the rest of its trip, and never makes it public", async () => {
    const body = await (await POST(req("/api/v1/album/share", token, { kind: "activity", slug: "coast", activityId, visibility: "LINK" }))).json();
    expect(body).toMatchObject({ kind: "activity", title: "Walk", visibility: "LINK" });
    expect(body.link).toMatch(/\/share\/a\/[\w-]+$/);
    expect((await db.trip.findUniqueOrThrow({ where: { id: tripId } })).visibility).toBe("PRIVATE");
    expect((await POST(req("/api/v1/album/share", token, { kind: "activity", slug: "coast", activityId, visibility: "PUBLIC" }))).status).toBe(400);
    const off = await (await POST(req("/api/v1/album/share", token, { kind: "activity", slug: "coast", activityId, visibility: "PRIVATE" }))).json();
    expect(off.link).toBeNull();
  });

  it("gives each photo an address to send it on by, without the file's metadata", async () => {
    await db.photo.update({ where: { id: photoId }, data: { renditions: { thumb: { key: "a/thumb.webp", w: 10, h: 8 }, medium: { key: "a/medium.webp", w: 50, h: 40 }, full: { key: "a/edited.webp", w: 100, h: 80 } } } });
    const body = await (await tripItems(req("/api/v1/album/trips/coast", token), { params: Promise.resolve({ slug: "coast" }) })).json();
    expect(body.items[0].send).toMatch(new RegExp(`^/api/photos/${photoId}/edited\\?v=\\d+&view=share$`));
  });

  const version = async (id: string) => (await db.photo.findUniqueOrThrow({ where: { id } })).imageVersion;

  it("lets only the maker share a collection, and leaves it as it was for anybody else", async () => {
    const best = await db.collection.create({ data: { slug: "best", title: "Best", createdById: userId, visibility: "LINK", shareToken: "kept" } });
    await db.collectionItem.create({ data: { collectionId: best.id, photoId, addedById: userId } });
    const before = await version(photoId);
    expect((await POST(req("/api/v1/album/share", otherToken, { kind: "collection", slug: "best", visibility: "PUBLIC" }))).status).toBe(403);
    expect((await POST(req("/api/v1/album/share", otherToken, { kind: "collection", slug: "best", newLink: true }))).status).toBe(403);
    expect(await db.collection.findUniqueOrThrow({ where: { id: best.id } })).toMatchObject({ visibility: "LINK", shareToken: "kept" });
    expect(await version(photoId)).toBe(before);
    // They may still read who can see it, and are told they cannot change it.
    expect(await (await GET(req("/api/v1/album/share?kind=collection&slug=best", otherToken))).json()).toMatchObject({ visibility: "LINK", canChange: false });
  });

  it("lets only the trip's maker share one of its activities", async () => {
    await db.activity.update({ where: { id: activityId }, data: { shareToken: "kept" } });
    const before = await version(photoId);
    expect((await POST(req("/api/v1/album/share", otherToken, { kind: "activity", slug: "coast", activityId, visibility: "PRIVATE" }))).status).toBe(403);
    expect((await POST(req("/api/v1/album/share", otherToken, { kind: "activity", slug: "coast", activityId, newLink: true }))).status).toBe(403);
    expect((await db.activity.findUniqueOrThrow({ where: { id: activityId } })).shareToken).toBe("kept");
    expect(await version(photoId)).toBe(before);
    expect(await (await GET(req(`/api/v1/album/share?kind=activity&slug=coast&activity=${activityId}`, otherToken))).json()).toMatchObject({ visibility: "LINK", canChange: false });
  });

  it("does not find an activity under another trip's address", async () => {
    // Pat made both trips, so only the address is wrong.
    await db.trip.create({ data: { slug: "hills", title: "Hills", startDate: new Date("2025-09-01"), endDate: new Date("2025-09-02"), createdById: userId } });
    expect((await GET(req(`/api/v1/album/share?kind=activity&slug=hills&activity=${activityId}`, token))).status).toBe(404);
    expect((await POST(req("/api/v1/album/share", token, { kind: "activity", slug: "hills", activityId, visibility: "LINK" }))).status).toBe(404);
    expect((await POST(req("/api/v1/album/share", token, { kind: "activity", slug: "coast", visibility: "LINK" }))).status).toBe(404);
    expect((await db.activity.findUniqueOrThrow({ where: { id: activityId } })).shareToken).toBeNull();
  });

  it("has nothing to say about a trip that is being deleted, or its activities", async () => {
    await db.trip.update({ where: { id: tripId }, data: { deletingAt: new Date() } });
    expect((await GET(req("/api/v1/album/share?kind=trip&slug=coast", token))).status).toBe(404);
    expect((await GET(req(`/api/v1/album/share?kind=activity&slug=coast&activity=${activityId}`, token))).status).toBe(404);
    expect((await POST(req("/api/v1/album/share", token, { kind: "trip", slug: "coast", visibility: "PUBLIC" }))).status).toBe(404);
    expect((await POST(req("/api/v1/album/share", token, { kind: "activity", slug: "coast", activityId, visibility: "LINK" }))).status).toBe(404);
    expect(await db.trip.findUniqueOrThrow({ where: { id: tripId } })).toMatchObject({ visibility: "PRIVATE", shareToken: null });
    expect((await db.activity.findUniqueOrThrow({ where: { id: activityId } })).shareToken).toBeNull();
  });

  it("swaps a collection's link for a new one, and gives its photos new addresses each time who can see them changes", async () => {
    const best = await db.collection.create({ data: { slug: "best", title: "Best", createdById: userId } });
    await db.collectionItem.create({ data: { collectionId: best.id, photoId, addedById: userId } });
    const outside = (await db.photo.create({ data: { uploaderId: userId, originalName: "b", mimeType: "image/jpeg", storageKey: "b", originalPath: "b/o.jpg", sizeBytes: 1, status: "READY" } })).id;
    const v0 = await version(photoId);
    const outside0 = await version(outside);
    const linked = await (await POST(req("/api/v1/album/share", token, { kind: "collection", slug: "best", visibility: "LINK" }))).json();
    const v1 = await version(photoId);
    expect(v1).toBeGreaterThan(v0);
    const fresh = await (await POST(req("/api/v1/album/share", token, { kind: "collection", slug: "best", newLink: true }))).json();
    expect(fresh.link).toMatch(/\/share\/c\/[\w-]+$/);
    expect(fresh.link).not.toBe(linked.link);
    expect(fresh.visibility).toBe("LINK");
    expect(await version(photoId)).toBeGreaterThan(v1);
    // A photo that is not in the collection is not touched.
    expect(await version(outside)).toBe(outside0);
    // Asking for a new link on one that has none makes none.
    await POST(req("/api/v1/album/share", token, { kind: "collection", slug: "best", visibility: "PRIVATE" }));
    expect((await (await POST(req("/api/v1/album/share", token, { kind: "collection", slug: "best", newLink: true }))).json()).link).toBeNull();
  });

  it("swaps an activity's link for a new one, and gives its photos new addresses", async () => {
    const elsewhere = (await db.photo.create({ data: { tripId, uploaderId: userId, originalName: "b", mimeType: "image/jpeg", storageKey: "b", originalPath: "b/o.jpg", sizeBytes: 1, status: "READY" } })).id;
    const v0 = await version(photoId);
    const elsewhere0 = await version(elsewhere);
    const linked = await (await POST(req("/api/v1/album/share", token, { kind: "activity", slug: "coast", activityId, visibility: "LINK" }))).json();
    const v1 = await version(photoId);
    expect(v1).toBeGreaterThan(v0);
    const fresh = await (await POST(req("/api/v1/album/share", token, { kind: "activity", slug: "coast", activityId, newLink: true }))).json();
    expect(fresh.link).toMatch(/\/share\/a\/[\w-]+$/);
    expect(fresh.link).not.toBe(linked.link);
    const v2 = await version(photoId);
    expect(v2).toBeGreaterThan(v1);
    // Asked for again as it already is, nothing changes.
    expect((await (await POST(req("/api/v1/album/share", token, { kind: "activity", slug: "coast", activityId, visibility: "LINK" }))).json()).link).toBe(fresh.link);
    expect(await version(photoId)).toBe(v2);
    // The trip's other photos are not the activity's.
    expect(await version(elsewhere)).toBe(elsewhere0);
  });
});
