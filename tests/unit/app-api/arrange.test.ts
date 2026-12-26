import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const queued = vi.hoisted(() => [] as { queue: string; data: unknown }[]);
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async (queue: string, data: unknown) => void queued.push({ queue, data }) }));

import { createDeviceToken } from "@/lib/auth/device-token";
import { GET as settings, POST as save } from "@/app/api/v1/album/arrange/route";
import { POST as address } from "@/app/api/v1/album/arrange/address/route";
import { GET as covers, POST as cover } from "@/app/api/v1/album/arrange/cover/route";
import { POST as remove } from "@/app/api/v1/album/arrange/remove/route";
import { POST as destroy } from "@/app/api/v1/album/arrange/delete/route";
import { GET as order, POST as reorder } from "@/app/api/v1/album/arrange/order/route";
import { GET as candidates } from "@/app/api/v1/album/arrange/add/route";
import { POST as widening } from "@/app/api/v1/album/arrange/widening/route";

const req = (path: string, token?: string, body?: unknown) =>
  new Request(`http://album.test${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

/** The app's arranging screen: a trip's or a collection's settings, cover, address, contents, order and deletion. */
describe("arranging from the app", () => {
  let token: string, otherToken: string, adminToken: string, userId: string, otherId: string, tripId: string, collectionId: string;
  let mine: string, theirs: string, early: string;

  const photo = (data: Record<string, unknown>) =>
    db.photo.create({ data: { uploaderId: userId, originalName: "a.jpg", mimeType: "image/jpeg", storageKey: "a", originalPath: "a/o.jpg", sizeBytes: 1, status: "READY", width: 100, height: 80, ...data } });

  beforeEach(async () => {
    await resetTestDb();
    queued.length = 0;
    userId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    otherId = (await db.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    const adminId = (await db.user.create({ data: { email: "ada@example.com", name: "Ada", role: "ADMIN" } })).id;
    token = (await createDeviceToken(db, userId, "Pixel")).token;
    otherToken = (await createDeviceToken(db, otherId, "Galaxy")).token;
    adminToken = (await createDeviceToken(db, adminId, "Tablet")).token;
    tripId = (await db.trip.create({ data: { slug: "coast", title: "Coast", description: "Sea air.", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), timezone: "Europe/London", createdById: userId } })).id;
    collectionId = (await db.collection.create({ data: { slug: "best", title: "Best", createdById: userId } })).id;
    mine = (await photo({ tripId, takenAt: new Date("2025-08-12T13:00:00Z") })).id;
    early = (await photo({ tripId, takenAt: new Date("2025-08-11T09:00:00Z") })).id;
    theirs = (await photo({ uploaderId: otherId, takenAt: new Date("2025-08-13T09:00:00Z") })).id;
    await db.collectionItem.createMany({ data: [{ collectionId, photoId: mine, position: 0, addedById: userId }, { collectionId, photoId: theirs, position: 1, addedById: otherId }, { collectionId, photoId: early, position: 2, addedById: userId }] });
  });

  it("is refused without a phone's token", async () => {
    expect((await settings(req("/api/v1/album/arrange?kind=trip&slug=coast"))).status).toBe(401);
    expect((await save(req("/api/v1/album/arrange", undefined, { kind: "trip", slug: "coast", title: "X" }))).status).toBe(401);
    expect((await address(req("/x", undefined, { kind: "trip", slug: "coast", address: "x" }))).status).toBe(401);
    expect((await cover(req("/x", undefined, { kind: "trip", slug: "coast", photoId: null }))).status).toBe(401);
    expect((await covers(req("/x?kind=trip&slug=coast"))).status).toBe(401);
    expect((await remove(req("/x", undefined, { kind: "trip", slug: "coast", photoIds: [mine] }))).status).toBe(401);
    expect((await destroy(req("/x", undefined, { kind: "trip", slug: "coast" }))).status).toBe(401);
    expect((await order(req("/x?slug=best"))).status).toBe(401);
    expect((await reorder(req("/x", undefined, { slug: "best", byDate: true }))).status).toBe(401);
    expect((await candidates(req("/x?kind=trip&slug=coast"))).status).toBe(401);
    expect((await widening(req("/x", undefined, { kind: "trip", slug: "coast", photoIds: [mine] }))).status).toBe(401);
  });

  it("tells whoever made a trip its settings, and anybody else only that they may not change it", async () => {
    const body = await (await settings(req("/api/v1/album/arrange?kind=trip&slug=coast", token))).json();
    expect(body).toMatchObject({ kind: "trip", slug: "coast", title: "Coast", canChange: true, canDelete: false, description: "Sea air.", startDate: "2025-08-10", endDate: "2025-08-16", timezone: "Europe/London", participants: [], photos: 2, coverChosen: false });
    expect(body.cover.id).toBe(early);
    expect(body.zones).toContain("Europe/London");
    expect(body.members.map((m: { label: string }) => m.label)).toEqual(["Ada", "Pat", "Sam"]);
    expect(body.deleteWarning).toContain("the photos are kept");
    const other = await (await settings(req("/api/v1/album/arrange?kind=trip&slug=coast", otherToken))).json();
    expect(other).toEqual({ kind: "trip", slug: "coast", id: tripId, title: "Coast", canChange: false });
    expect((await (await settings(req("/api/v1/album/arrange?kind=collection&slug=best", adminToken))).json())).toMatchObject({ canChange: true, canDelete: true, photos: 3 });
    expect((await settings(req("/api/v1/album/arrange?kind=trip&slug=nowhere", token))).status).toBe(404);
    expect((await settings(req("/api/v1/album/arrange?kind=place&slug=coast", token))).status).toBe(400);
  });

  it("saves a trip's words, days, zone and who was there, and judges them as the website does", async () => {
    const saved = await (await save(req("/api/v1/album/arrange", token, { kind: "trip", slug: "coast", title: "Coast walk", description: "Pat led the way.", startDate: "2025-08-09", endDate: "2025-08-17", timezone: "America/New_York", participants: [otherId, "nobody"] }))).json();
    expect(saved).toMatchObject({ title: "Coast walk", description: "Pat led the way.", startDate: "2025-08-09", endDate: "2025-08-17", timezone: "America/New_York", participants: [otherId] });
    const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
    // A description naming somebody is for the family, as it is when typed on the website.
    expect(trip.descriptionMembersOnly).toBe(true);
    expect(trip.descriptionByHelper).toBe(false);
    // A new title is judged again in the background.
    expect(JSON.stringify(queued)).toContain(tripId);

    // Left out, the description and who was there stay as they are; an empty list means everyone.
    await save(req("/api/v1/album/arrange", token, { kind: "trip", slug: "coast", title: "Coast walk" }));
    expect((await db.trip.findUniqueOrThrow({ where: { id: tripId } })).description).toBe("Pat led the way.");
    const cleared = await (await save(req("/api/v1/album/arrange", token, { kind: "trip", slug: "coast", title: "Coast walk", description: "", participants: [] }))).json();
    expect(cleared).toMatchObject({ description: "", participants: [] });

    const bad = await save(req("/api/v1/album/arrange", token, { kind: "trip", slug: "coast", title: "Coast", startDate: "2025-08-20", endDate: "2025-08-10" }));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/on or after/);
    expect((await save(req("/api/v1/album/arrange", token, { kind: "trip", slug: "coast", title: "  " }))).status).toBe(400);
  });

  it("keeps a trip's helper description the helper's when it is saved unchanged, and its visibility alone", async () => {
    await db.trip.update({ where: { id: tripId }, data: { descriptionByHelper: true, visibility: "LINK", shareToken: "tok" } });
    await save(req("/api/v1/album/arrange", token, { kind: "trip", slug: "coast", title: "Coast", description: "Sea air." }));
    expect(await db.trip.findUniqueOrThrow({ where: { id: tripId } })).toMatchObject({ descriptionByHelper: true, visibility: "LINK", shareToken: "tok" });
  });

  it("refuses to change a trip or a collection for anybody but whoever made it, or an admin", async () => {
    expect((await save(req("/api/v1/album/arrange", otherToken, { kind: "trip", slug: "coast", title: "Mine now" }))).status).toBe(403);
    expect((await save(req("/api/v1/album/arrange", otherToken, { kind: "collection", slug: "best", title: "Mine now" }))).status).toBe(403);
    expect((await address(req("/x", otherToken, { kind: "trip", slug: "coast", address: "mine" }))).status).toBe(403);
    expect((await cover(req("/x", otherToken, { kind: "collection", slug: "best", photoId: theirs }))).status).toBe(403);
    expect((await covers(req("/x?kind=trip&slug=coast", otherToken))).status).toBe(403);
    expect((await reorder(req("/x", otherToken, { slug: "best", byDate: true }))).status).toBe(403);
    expect((await order(req("/x?slug=best", otherToken))).status).toBe(403);
    expect((await db.trip.findUniqueOrThrow({ where: { id: tripId } })).title).toBe("Coast");
    expect((await db.collection.findUniqueOrThrow({ where: { id: collectionId } })).arrangedAt).toBeNull();
    // An admin may.
    expect((await (await save(req("/api/v1/album/arrange", adminToken, { kind: "collection", slug: "best", title: "The best" }))).json()).title).toBe("The best");
  });

  it("saves a collection's words, judging a new title again", async () => {
    const saved = await (await save(req("/api/v1/album/arrange", token, { kind: "collection", slug: "best", title: "Best of all", description: "The good ones." }))).json();
    expect(saved).toMatchObject({ kind: "collection", title: "Best of all", description: "The good ones.", canChange: true });
    expect(JSON.stringify(queued)).toContain(collectionId);
  });

  it("changes the web address, and the old one stops working", async () => {
    await db.trip.create({ data: { slug: "seaside", title: "Other", startDate: new Date("2025-01-01"), endDate: new Date("2025-01-02"), createdById: userId } });
    const moved = await (await address(req("/x", token, { kind: "trip", slug: "coast", address: "Seaside" }))).json();
    expect(moved.slug).toBe("seaside-2");
    expect((await db.trip.findUniqueOrThrow({ where: { id: tripId } })).slug).toBe("seaside-2");
    expect((await settings(req("/api/v1/album/arrange?kind=trip&slug=coast", token))).status).toBe(404);
    expect((await (await address(req("/x", token, { kind: "collection", slug: "best", address: "Favourites!" }))).json()).slug).toBe("favourites");
    expect((await address(req("/x", token, { kind: "collection", slug: "favourites", address: "   " }))).status).toBe(400);
  });

  it("chooses a cover from the trip's own finished photos, and forgets it", async () => {
    const page = await (await covers(req("/x?kind=trip&slug=coast", token))).json();
    expect(page.photos.map((p: { id: string }) => p.id)).toEqual([early, mine]);
    const chosen = await (await cover(req("/x", token, { kind: "trip", slug: "coast", photoId: mine }))).json();
    expect(chosen).toMatchObject({ coverChosen: true, cover: { id: mine } });
    expect((await cover(req("/x", token, { kind: "trip", slug: "coast", photoId: theirs }))).status).toBe(404);
    const processing = (await photo({ tripId, status: "PROCESSING", width: null })).id;
    expect((await cover(req("/x", token, { kind: "trip", slug: "coast", photoId: processing }))).status).toBe(400);
    expect(await (await cover(req("/x", token, { kind: "trip", slug: "coast", photoId: null }))).json()).toMatchObject({ coverChosen: false, cover: { id: early } });
    expect((await (await cover(req("/x", token, { kind: "collection", slug: "best", photoId: theirs }))).json()).cover.id).toBe(theirs);
  });

  it("takes photos out of a collection: anything for whoever made it, only their own for anybody else", async () => {
    expect(await (await remove(req("/x", otherToken, { kind: "collection", slug: "best", photoIds: [mine, theirs] }))).json()).toEqual({ removed: 1, notYours: 1 });
    expect((await db.collectionItem.findMany({ where: { collectionId } })).map((i) => i.photoId).sort()).toEqual([early, mine].sort());
    await db.collection.update({ where: { id: collectionId }, data: { coverPhotoId: mine } });
    expect(await (await remove(req("/x", token, { kind: "collection", slug: "best", photoIds: [mine] }))).json()).toEqual({ removed: 1, notYours: 0 });
    expect((await db.collection.findUniqueOrThrow({ where: { id: collectionId } })).coverPhotoId).toBeNull();
    // Still in the album.
    expect(await db.photo.count({ where: { id: mine } })).toBe(1);
    expect((await remove(req("/x", token, { kind: "collection", slug: "nowhere", photoIds: [mine] }))).status).toBe(404);
  });

  it("takes photos off a trip, leaving them in the album", async () => {
    expect(await (await remove(req("/x", otherToken, { kind: "trip", slug: "coast", photoIds: [mine] }))).json()).toEqual({ removed: 0, notYours: 1 });
    expect(await (await remove(req("/x", token, { kind: "trip", slug: "coast", photoIds: [mine] }))).json()).toEqual({ removed: 1, notYours: 0 });
    expect((await db.photo.findUniqueOrThrow({ where: { id: mine } })).tripId).toBeNull();
  });

  it("puts a collection in order by hand and by date", async () => {
    const before = await (await order(req("/x?slug=best", token))).json();
    expect(before.arranged).toBe(false);
    expect(before.items.map((i: { id: string }) => i.id)).toEqual([mine, theirs, early]);
    const ids = before.items.map((i: { itemId: string }) => i.itemId);
    const by = await (await reorder(req("/x", token, { slug: "best", itemIds: [ids[2], ids[0], ids[1]] }))).json();
    expect(by.items.map((i: { id: string }) => i.id)).toEqual([early, mine, theirs]);
    expect((await db.collection.findUniqueOrThrow({ where: { id: collectionId } })).arrangedAt).not.toBeNull();
    await reorder(req("/x", token, { slug: "best", itemIds: [ids[1], ids[0], ids[2]] }));
    const dated = await (await reorder(req("/x", token, { slug: "best", byDate: true }))).json();
    expect(dated.items.map((i: { id: string }) => i.id)).toEqual([early, mine, theirs]);
    expect((await reorder(req("/x", token, { slug: "best" }))).status).toBe(400);
  });

  it("deletes only for an admin, keeping every photo", async () => {
    expect((await destroy(req("/x", token, { kind: "trip", slug: "coast" }))).status).toBe(403);
    expect((await destroy(req("/x", otherToken, { kind: "collection", slug: "best" }))).status).toBe(403);
    expect(await db.trip.count({ where: { id: tripId } })).toBe(1);
    expect(await (await destroy(req("/x", adminToken, { kind: "trip", slug: "coast" }))).json()).toEqual({ done: "done" });
    expect(await db.trip.count({ where: { id: tripId } })).toBe(0);
    expect((await db.photo.findUniqueOrThrow({ where: { id: mine } })).tripId).toBeNull();
    expect(await (await destroy(req("/x", adminToken, { kind: "collection", slug: "best" }))).json()).toEqual({ done: "done" });
    expect(await db.collection.count()).toBe(0);
    expect(await db.photo.count()).toBe(3);
    expect((await destroy(req("/x", adminToken, { kind: "collection", slug: "best" }))).status).toBe(404);
  });

  it("offers photos from the rest of the album to add, saying which are the member's own", async () => {
    const page = await (await candidates(req("/x?kind=trip&slug=coast", otherToken))).json();
    expect(page.items.map((i: { id: string; mine: boolean }) => [i.id, i.mine])).toEqual([[theirs, true]]);
    const loose = await (await candidates(req("/x?kind=collection&slug=best&loose=1", token))).json();
    expect(loose.items).toEqual([]);
    expect((await candidates(req("/x?kind=trip&slug=nowhere", token))).status).toBe(404);
  });

  it("offers an activity the photos from its own trip, or from the whole album, found by id", async () => {
    const activityId = (await db.activity.create({ data: { tripId, title: "Walk", type: "HIKE", startTime: new Date("2025-08-11T08:00:00Z"), endTime: new Date("2025-08-11T10:00:00Z") } })).id;
    await db.photo.update({ where: { id: early }, data: { activityId } });
    const ids = async (path: string) => (await (await candidates(req(path, token))).json()).items.map((i: { id: string }) => i.id).sort();
    // What is already on the activity is not offered; the trip's other photo and the rest of the album are.
    expect(await ids(`/x?kind=activity&id=${activityId}`)).toEqual([mine, theirs].sort());
    expect(await ids(`/x?kind=activity&id=${activityId}&trip=${tripId}`)).toEqual([mine]);
    // A trip and a collection can be named by id too, as the app's add page knows them.
    expect(await ids(`/x?kind=trip&id=${tripId}`)).toEqual([theirs]);
    expect(await ids(`/x?kind=collection&id=${collectionId}`)).toEqual([]);
    expect((await candidates(req("/x?kind=activity&slug=coast", token))).status).toBe(400);
    expect((await candidates(req("/x?kind=activity&id=nowhere", token))).status).toBe(404);
    // An activity is judged by its trip: putting a photo there shows it to whoever sees the trip.
    await db.trip.update({ where: { id: tripId }, data: { visibility: "PUBLIC" } });
    const loose = (await photo({})).id;
    expect((await (await widening(req("/x", token, { kind: "activity", id: activityId, photoIds: [loose] }))).json()).warnings.length).toBeGreaterThan(0);
    // An admin may not choose somebody else's where more people would see it than do now: Sam's is on no trip.
    const forAdmin = await (await candidates(req(`/x?kind=activity&id=${activityId}`, adminToken))).json();
    expect(forAdmin.items.find((i: { id: string }) => i.id === theirs).mine).toBe(false);
    await db.trip.update({ where: { id: tripId }, data: { visibility: "PRIVATE" } });
    const narrow = await (await candidates(req(`/x?kind=activity&id=${activityId}`, adminToken))).json();
    expect(narrow.items.find((i: { id: string }) => i.id === theirs).mine).toBe(true);
    await db.trip.update({ where: { id: tripId }, data: { deletingAt: new Date() } });
    expect((await candidates(req(`/x?kind=activity&id=${activityId}`, token))).status).toBe(404);
  });

  it("warns before photos are put somewhere more people can see", async () => {
    await db.collection.update({ where: { id: collectionId }, data: { visibility: "PUBLIC" } });
    const other = (await photo({})).id;
    const said = await (await widening(req("/x", token, { kind: "collection", slug: "best", photoIds: [other] }))).json();
    expect(said.warnings.length).toBeGreaterThan(0);
    expect((await (await widening(req("/x", token, { kind: "trip", slug: "coast", photoIds: [mine] }))).json()).warnings).toEqual([]);
  });

  const version = async (id: string) => (await db.photo.findUniqueOrThrow({ where: { id } })).imageVersion;

  it("has no trip to arrange once it is being deleted, for its maker or an admin", async () => {
    await db.trip.update({ where: { id: tripId }, data: { deletingAt: new Date(), coverPhotoId: mine } });
    for (const who of [token, adminToken]) {
      expect((await settings(req("/api/v1/album/arrange?kind=trip&slug=coast", who))).status).toBe(404);
      expect((await save(req("/api/v1/album/arrange", who, { kind: "trip", slug: "coast", title: "Still here" }))).status).toBe(404);
      expect((await address(req("/x", who, { kind: "trip", slug: "coast", address: "elsewhere" }))).status).toBe(404);
      expect((await covers(req("/x?kind=trip&slug=coast", who))).status).toBe(404);
      expect((await cover(req("/x", who, { kind: "trip", slug: "coast", photoId: early }))).status).toBe(404);
      expect((await cover(req("/x", who, { kind: "trip", slug: "coast", photoId: null }))).status).toBe(404);
      expect((await remove(req("/x", who, { kind: "trip", slug: "coast", photoIds: [mine] }))).status).toBe(404);
      expect((await candidates(req("/x?kind=trip&slug=coast", who))).status).toBe(404);
      expect((await widening(req("/x", who, { kind: "trip", slug: "coast", photoIds: [theirs] }))).status).toBe(404);
    }
    // Deleting it a second time is not offered either: it is already on its way.
    expect((await destroy(req("/x", adminToken, { kind: "trip", slug: "coast" }))).status).toBe(404);
    // Nothing above changed it.
    expect(await db.trip.findUniqueOrThrow({ where: { id: tripId } })).toMatchObject({ title: "Coast", slug: "coast", coverPhotoId: mine });
    expect((await db.photo.findUniqueOrThrow({ where: { id: mine } })).tripId).toBe(tripId);
  });

  it("lets a trip's maker take off somebody else's photo, and anybody else only their own", async () => {
    const samsOnTrip = (await photo({ uploaderId: otherId, tripId })).id;
    const activityId = (await db.activity.create({ data: { tripId, title: "Walk", type: "HIKE", startTime: new Date("2025-08-11T08:00:00Z"), endTime: new Date("2025-08-11T10:00:00Z") } })).id;
    await db.photo.update({ where: { id: samsOnTrip }, data: { activityId, activitySetById: otherId } });
    // Sam, who did not make the trip: his own comes off, Pat's does not.
    expect(await (await remove(req("/x", otherToken, { kind: "trip", slug: "coast", photoIds: [samsOnTrip, mine] }))).json()).toEqual({ removed: 1, notYours: 1 });
    expect(await db.photo.findUniqueOrThrow({ where: { id: samsOnTrip } })).toMatchObject({ tripId: null, activityId: null, activitySetById: null });
    expect((await db.photo.findUniqueOrThrow({ where: { id: mine } })).tripId).toBe(tripId);
    // Pat, who made it, takes off another of Sam's.
    const another = (await photo({ uploaderId: otherId, tripId })).id;
    expect(await (await remove(req("/x", token, { kind: "trip", slug: "coast", photoIds: [another] }))).json()).toEqual({ removed: 1, notYours: 0 });
    expect((await db.photo.findUniqueOrThrow({ where: { id: another } })).tripId).toBeNull();
    // One that is on no trip, or on another, is not counted as taken off.
    expect(await (await remove(req("/x", token, { kind: "trip", slug: "coast", photoIds: [theirs] }))).json()).toEqual({ removed: 0, notYours: 0 });
    expect(await db.photo.count()).toBe(5);
  });

  it("forgets a trip's cover when that photo is taken off it, and keeps it otherwise", async () => {
    await db.trip.update({ where: { id: tripId }, data: { coverPhotoId: mine } });
    await remove(req("/x", token, { kind: "trip", slug: "coast", photoIds: [early] }));
    expect((await db.trip.findUniqueOrThrow({ where: { id: tripId } })).coverPhotoId).toBe(mine);
    await remove(req("/x", token, { kind: "trip", slug: "coast", photoIds: [mine] }));
    expect((await db.trip.findUniqueOrThrow({ where: { id: tripId } })).coverPhotoId).toBeNull();
  });

  it("counts only what was really in a collection as taken out, and leaves any other photo untouched", async () => {
    const outside = (await photo({})).id;
    const before = { outside: await version(outside), mine: await version(mine) };
    expect(await (await remove(req("/x", token, { kind: "collection", slug: "best", photoIds: [outside] }))).json()).toEqual({ removed: 0, notYours: 0 });
    expect(await version(outside)).toBe(before.outside);
    expect(await (await remove(req("/x", token, { kind: "collection", slug: "best", photoIds: [outside, mine, "no-such-photo"] }))).json()).toEqual({ removed: 1, notYours: 0 });
    expect(await version(outside)).toBe(before.outside);
    // What did leave it has a new address, since who may fetch it can have changed.
    expect(await version(mine)).toBeGreaterThan(before.mine);
    expect(await db.collectionItem.count({ where: { collectionId } })).toBe(2);
    // Taking the same one out again takes nothing.
    const after = await version(mine);
    expect(await (await remove(req("/x", token, { kind: "collection", slug: "best", photoIds: [mine] }))).json()).toEqual({ removed: 0, notYours: 0 });
    expect(await version(mine)).toBe(after);
  });

  it("deletes a trip's activities and routes with it, and gives a deleted collection's photos new addresses", async () => {
    const track = await db.track.create({ data: { tripId, uploaderId: userId, source: "GPX", name: "Walk", startTime: new Date("2025-08-11T08:00:00Z"), endTime: new Date("2025-08-11T10:00:00Z"), pointCount: 2, minLat: 0, maxLat: 1, minLng: 0, maxLng: 1, simplified: [], pointsBlob: Buffer.from([1]), stats: { create: { distanceM: 10, movingTimeS: 5, elapsedTimeS: 6 } } } });
    const activity = await db.activity.create({ data: { tripId, trackId: track.id, title: "Walk", type: "HIKE", startTime: track.startTime, endTime: track.endTime } });
    await db.photo.update({ where: { id: early }, data: { activityId: activity.id } });
    const before = { mine: await version(mine), theirs: await version(theirs) };
    const loose = (await photo({})).id;
    const looseBefore = await version(loose);

    expect(await (await destroy(req("/x", adminToken, { kind: "trip", slug: "coast" }))).json()).toEqual({ done: "done" });
    expect(await db.trip.count({ where: { id: tripId } })).toBe(0);
    expect(await db.activity.count()).toBe(0);
    expect(await db.track.count()).toBe(0);
    expect(await db.trackStats.count()).toBe(0);
    expect(await db.photo.findUniqueOrThrow({ where: { id: early } })).toMatchObject({ tripId: null, activityId: null });
    // Still in the collection they were in.
    expect(await db.collectionItem.count({ where: { collectionId } })).toBe(3);

    const midway = { mine: await version(mine), theirs: await version(theirs) };
    expect(midway.mine).toBeGreaterThanOrEqual(before.mine);
    expect(await (await destroy(req("/x", adminToken, { kind: "collection", slug: "best" }))).json()).toEqual({ done: "done" });
    expect(await version(mine)).toBeGreaterThan(midway.mine);
    expect(await version(theirs)).toBeGreaterThan(midway.theirs);
    expect(await version(loose)).toBe(looseBefore);
    expect(await db.collectionItem.count()).toBe(0);
    expect(await db.photo.count()).toBe(4);
  });
});
