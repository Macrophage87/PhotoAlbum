import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { createDeviceToken } from "@/lib/auth/device-token";
import { GET, POST } from "@/app/api/v1/album/photos/[id]/route";
import { POST as favourite } from "@/app/api/v1/album/photos/[id]/favourite/route";
import { POST as trash } from "@/app/api/v1/album/photos/[id]/trash/route";

const req = (path: string, token?: string, body?: unknown) =>
  new Request(`http://album.test${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

/** The app's photo viewer: one item's details, its heart, its caption and the trash. */
describe("one photo from the app", () => {
  let token: string, otherToken: string, adminToken: string, userId: string, otherId: string, photoId: string;

  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    otherId = (await db.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    const adminId = (await db.user.create({ data: { email: "jo@example.com", name: "Jo", role: "ADMIN" } })).id;
    token = (await createDeviceToken(db, userId, "Pixel")).token;
    otherToken = (await createDeviceToken(db, otherId, "Galaxy")).token;
    adminToken = (await createDeviceToken(db, adminId, "Tablet")).token;
    const tripId = (await db.trip.create({ data: { slug: "coast", title: "Coast", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), timezone: "America/New_York", createdById: userId } })).id;
    const activityId = (await db.activity.create({ data: { tripId, title: "Walk", type: "HIKE", startTime: new Date("2025-08-11T12:00:00Z"), endTime: new Date("2025-08-11T15:00:00Z") } })).id;
    photoId = (await db.photo.create({ data: { tripId, activityId, uploaderId: userId, originalName: "beach.heic", mimeType: "image/heic", storageKey: "a", originalPath: "a/o.heic", sizeBytes: 2 * 1024 * 1024, status: "READY", width: 4032, height: 3024, camera: "Pixel 8", exif: { fNumber: 1.8, iso: 50, exposureTime: 0.002 }, takenAt: new Date("2025-08-11T13:00:00Z"), tzOffsetMin: -240, takenAtSource: "EXIF_OFFSET", lat: 41.5, lng: -70.6, gpsSource: "EXIF", placeName: "Menemsha", caption: "Lunch" } })).id;
    const collectionId = (await db.collection.create({ data: { slug: "best", title: "Best", createdById: otherId } })).id;
    await db.collectionItem.create({ data: { collectionId, photoId, addedById: otherId } });
  });

  it("is refused without a phone's token", async () => {
    expect((await GET(req(`/api/v1/album/photos/${photoId}`), ctx(photoId))).status).toBe(401);
    expect((await POST(req(`/api/v1/album/photos/${photoId}`, undefined, { caption: "x" }), ctx(photoId))).status).toBe(401);
    expect((await favourite(req(`/api/v1/album/photos/${photoId}/favourite`, undefined, { on: true }), ctx(photoId))).status).toBe(401);
    expect((await trash(req(`/api/v1/album/photos/${photoId}/trash`, undefined, { reason: "BLURRY" }), ctx(photoId))).status).toBe(401);
    expect((await db.photo.findUniqueOrThrow({ where: { id: photoId } })).trashedAt).toBeNull();
  });

  it("describes it as the website's panel does, and says what this member may do", async () => {
    const res = await GET(req(`/api/v1/album/photos/${photoId}`, token), ctx(photoId));
    expect(res.status).toBe(200);
    const { photo, trashReasons } = await res.json();
    expect(photo).toMatchObject({
      caption: "Lunch", taken: "Mon, Aug 11, 2025 · 9:00 AM", takenFrom: "from the camera", uploadedBy: "Pat", camera: "Pixel 8", exposure: "1/500s · f/1.8 · ISO 50",
      size: "4032 × 3024 · 2.0 MB", trip: { slug: "coast", title: "Coast" }, activity: "Walk", collections: [{ slug: "best", title: "Best" }],
      favourite: { mine: false, count: 0 }, canEdit: true, canEditTitle: true, canTrash: true, trashed: false,
      save: { fileName: "beach.heic", mime: "image/heic" }, page: `/photos/${photoId}`,
    });
    expect(photo.place).toMatchObject({ name: "Menemsha", lat: 41.5, estimated: false });
    expect(photo.save.url).toMatch(new RegExp(`^/api/photos/${photoId}/original\\?v=`));
    expect(trashReasons[0]).toMatchObject({ value: "BLURRY" });
    const theirs = (await (await GET(req(`/api/v1/album/photos/${photoId}`, otherToken), ctx(photoId))).json()).photo;
    expect(theirs).toMatchObject({ canEdit: false, canEditTitle: false, canTrash: true });
    expect((await GET(req("/api/v1/album/photos/nothing", token), ctx("nothing"))).status).toBe(404);
  });

  it("offers the edited copy to save when someone has edited it", async () => {
    await db.photo.update({ where: { id: photoId }, data: { edits: { rotate: 90 }, renditions: { full: { key: "a/full.webp", width: 4032, height: 3024 } } } });
    const { photo } = await (await GET(req(`/api/v1/album/photos/${photoId}`, token), ctx(photoId))).json();
    expect(photo.save).toMatchObject({ fileName: "beach.webp", mime: "image/webp" });
    expect(photo.save.url).toMatch(/\/edited\?v=/);
  });

  it("marks and unmarks this member's heart", async () => {
    const on = await (await favourite(req(`/api/v1/album/photos/${photoId}/favourite`, otherToken, { on: true }), ctx(photoId))).json();
    expect(on.favourite).toEqual({ mine: true, count: 1 });
    expect((await (await GET(req(`/api/v1/album/photos/${photoId}`, token), ctx(photoId))).json()).photo.favourite).toEqual({ mine: false, count: 1 });
    const off = await (await favourite(req(`/api/v1/album/photos/${photoId}/favourite`, otherToken, { on: false }), ctx(photoId))).json();
    expect(off.favourite).toEqual({ mine: false, count: 0 });
    expect((await favourite(req(`/api/v1/album/photos/${photoId}/favourite`, token, { on: "yes" }), ctx(photoId))).status).toBe(400);
    expect((await favourite(req("/api/v1/album/photos/nothing/favourite", token, { on: true }), ctx("nothing"))).status).toBe(404);
  });

  it("lets only the uploader or an admin change the caption and title", async () => {
    const refused = await POST(req(`/api/v1/album/photos/${photoId}`, otherToken, { caption: "Mine now", title: "Ha" }), ctx(photoId));
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toMatch(/uploaded this/);
    expect(await db.photo.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ caption: "Lunch", title: null });

    const saved = await (await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "  Lunch on the dock  ", title: "Mail boat" }), ctx(photoId))).json();
    expect(saved.photo).toMatchObject({ caption: "Lunch on the dock", title: "Mail boat" });
    expect(await db.photo.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ caption: "Lunch on the dock", title: "Mail boat", titleByHelper: false });

    // Without a title only the caption changes; an empty caption clears it.
    await POST(req(`/api/v1/album/photos/${photoId}`, adminToken, { caption: "" }), ctx(photoId));
    expect(await db.photo.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ caption: null, title: "Mail boat" });

    expect((await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "x".repeat(1001) }), ctx(photoId))).status).toBe(400);
    expect((await POST(req("/api/v1/album/photos/nothing", token, { caption: "x" }), ctx("nothing"))).status).toBe(404);
  });

  it("leaves an embedded video's title to its link, as the website does", async () => {
    await db.photo.update({ where: { id: photoId }, data: { kind: "EXTERNAL_VIDEO", title: "Regatta" } });
    await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Race day", title: "Changed" }), ctx(photoId));
    expect(await db.photo.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ caption: "Race day", title: "Regatta" });
  });

  it("lets any member move it to the trash with a reason, and keeps it for an admin to restore", async () => {
    expect((await trash(req(`/api/v1/album/photos/${photoId}/trash`, otherToken, {}), ctx(photoId))).status).toBe(400);
    expect((await trash(req(`/api/v1/album/photos/${photoId}/trash`, otherToken, { reason: "OTHER", note: " " }), ctx(photoId))).status).toBe(400);
    expect((await db.photo.findUniqueOrThrow({ where: { id: photoId } })).trashedAt).toBeNull();

    const res = await trash(req(`/api/v1/album/photos/${photoId}/trash`, otherToken, { reason: "DUPLICATE", note: "same as the next" }), ctx(photoId));
    expect(res.status).toBe(200);
    expect((await res.json()).photo).toMatchObject({ trashed: true, canTrash: false, save: null });
    expect(await db.photo.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ trashedById: otherId, trashReason: "DUPLICATE", trashNote: "same as the next" });
    expect((await trash(req("/api/v1/album/photos/nothing/trash", token, { reason: "BLURRY" }), ctx("nothing"))).status).toBe(404);
  });
});
