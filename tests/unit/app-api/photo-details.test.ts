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

  it("lets the uploader write notes and change the helper's description, as the website's forms do", async () => {
    // Before the helper has described it there are only the notes to write.
    const before = (await (await GET(req(`/api/v1/album/photos/${photoId}`, token), ctx(photoId))).json()).photo;
    expect(before).toMatchObject({ notes: null, helperDescription: null, canEditDescription: false });
    const noted = await (await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch", notes: "  Grandma's 80th at the dock  " }), ctx(photoId))).json();
    expect(noted.photo).toMatchObject({ notes: "Grandma's 80th at the dock", description: "Grandma's 80th at the dock", helperDescription: null });
    const row = await db.photo.findUniqueOrThrow({ where: { id: photoId } });
    expect(row.context).toBe("Grandma's 80th at the dock");
    // New notes ask the helper to describe it again.
    expect(row.contextUpdatedAt).not.toBeNull();
    const refused = await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch", description: "Something" }), ctx(photoId));
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toMatch(/notes/);

    // Notes left out stay as they are.
    await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch" }), ctx(photoId));
    expect((await db.photo.findUniqueOrThrow({ where: { id: photoId } })).context).toBe("Grandma's 80th at the dock");

    // Once it has, its description is the member's to change; the rest of the helper's text is kept.
    await db.photo.update({ where: { id: photoId }, data: { annotation: { title: "Dock lunch", caption: "Lunch on the dock", description: "People eat lunch.", tags: ["lunch"], place: "Menemsha", activity: "eating", objects: ["boat"], visibleText: null, season: "summer", mood: "happy", searchSummary: "lunch dock" }, annotationSource: "MACHINE" } });
    expect((await (await GET(req(`/api/v1/album/photos/${photoId}`, otherToken), ctx(photoId))).json()).photo).toMatchObject({ helperDescription: "People eat lunch.", canEditDescription: false });
    const theirs = await POST(req(`/api/v1/album/photos/${photoId}`, otherToken, { caption: "Lunch", description: "Mine" }), ctx(photoId));
    expect(theirs.status).toBe(403);
    const changed = await (await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch", notes: "Grandma's 80th at the dock", description: " The family eats lunch on the dock. " }), ctx(photoId))).json();
    expect(changed.photo).toMatchObject({ helperDescription: "The family eats lunch on the dock.", canEditDescription: true });
    const edited = await db.photo.findUniqueOrThrow({ where: { id: photoId } });
    expect(edited.annotationSource).toBe("EDITED");
    expect(edited.annotation).toMatchObject({ description: "The family eats lunch on the dock.", caption: "Lunch on the dock", place: "Menemsha", activity: "eating", mood: "happy", tags: ["lunch"] });

    // The same description sent back unchanged is no edit.
    await db.photo.update({ where: { id: photoId }, data: { annotationSource: "MACHINE" } });
    await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch", description: "The family eats lunch on the dock." }), ctx(photoId));
    expect((await db.photo.findUniqueOrThrow({ where: { id: photoId } })).annotationSource).toBe("MACHINE");
    expect((await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch", notes: "x".repeat(4001) }), ctx(photoId))).status).toBe(400);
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

  const details = async (who = token) => (await (await GET(req(`/api/v1/album/photos/${photoId}`, who), ctx(photoId))).json()).photo;

  it("keeps who trashed it first, and why, when a second member trashes it again", async () => {
    await trash(req(`/api/v1/album/photos/${photoId}/trash`, otherToken, { reason: "DUPLICATE", note: "same as the next" }), ctx(photoId));
    const first = await db.photo.findUniqueOrThrow({ where: { id: photoId } });
    const again = await trash(req(`/api/v1/album/photos/${photoId}/trash`, token, { reason: "BLURRY" }), ctx(photoId));
    expect(again.status).toBe(200);
    expect((await again.json()).photo).toMatchObject({ trashed: true, canTrash: false });
    const after = await db.photo.findUniqueOrThrow({ where: { id: photoId } });
    expect(after).toMatchObject({ trashedById: otherId, trashReason: "DUPLICATE", trashNote: "same as the next" });
    expect(after.trashedAt).toEqual(first.trashedAt);
  });

  it("still describes an item in the trash to a member, with nothing to save and no second trip to the trash", async () => {
    await db.photo.update({ where: { id: photoId }, data: { trashedAt: new Date(), trashedById: otherId, trashReason: "BLURRY" } });
    const res = await GET(req(`/api/v1/album/photos/${photoId}`, token), ctx(photoId));
    expect(res.status).toBe(200);
    expect((await res.json()).photo).toMatchObject({ id: photoId, trashed: true, canTrash: false, save: null, caption: "Lunch", canEdit: true, trip: { slug: "coast" } });
  });

  // As it is today: the trash does not lock an item's heart or its words, so what is restored comes back as it was left.
  it("still takes a heart and a caption while it is in the trash", async () => {
    await db.photo.update({ where: { id: photoId }, data: { trashedAt: new Date(), trashedById: otherId, trashReason: "BLURRY" } });
    const hearted = await favourite(req(`/api/v1/album/photos/${photoId}/favourite`, otherToken, { on: true }), ctx(photoId));
    expect(hearted.status).toBe(200);
    expect((await hearted.json()).favourite).toEqual({ mine: true, count: 1 });
    const saved = await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch, before the rain" }), ctx(photoId));
    expect(saved.status).toBe(200);
    expect((await saved.json()).photo).toMatchObject({ caption: "Lunch, before the rain", trashed: true });
    expect((await POST(req(`/api/v1/album/photos/${photoId}`, otherToken, { caption: "Not mine" }), ctx(photoId))).status).toBe(403);
    // Still in the trash, by whoever put it there.
    expect(await db.photo.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ trashedById: otherId, trashReason: "BLURRY", caption: "Lunch, before the rain" });
  });

  it("names no trip for an item whose trip is being deleted", async () => {
    await db.trip.update({ where: { slug: "coast" }, data: { deletingAt: new Date() } });
    const photo = await details();
    expect(photo.trip).toBeNull();
    expect(photo).toMatchObject({ id: photoId, caption: "Lunch", trashed: false });
  });

  it("offers nothing to save until the item is finished, or for anything but a photo", async () => {
    for (const status of ["PENDING", "PROCESSING", "FAILED"] as const) {
      await db.photo.update({ where: { id: photoId }, data: { status } });
      expect((await details()).save, status).toBeNull();
    }
    await db.photo.update({ where: { id: photoId }, data: { status: "READY", kind: "VIDEO" } });
    expect((await details()).save).toBeNull();
    await db.photo.update({ where: { id: photoId }, data: { kind: "PHOTO" } });
    expect((await details()).save).not.toBeNull();
  });

  it("keeps the helper's members-only title apart from the item's own, and never saves it as the item's own", async () => {
    await db.photo.update({ where: { id: photoId }, data: { membersTitle: "Aunt Mabel on the dock", annotationMembersOnly: true } });
    // No title of its own: the helper's is a suggestion, to show and to hint with, not the title.
    expect(await details()).toMatchObject({ title: null, suggestedTitle: "Aunt Mabel on the dock" });

    // An app that filled its box with the suggestion and sends it back untouched has changed nothing.
    await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch", title: "  Aunt Mabel on the dock " }), ctx(photoId));
    expect(await db.photo.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ title: null, titleByHelper: null, membersTitle: "Aunt Mabel on the dock" });
    expect(await details()).toMatchObject({ title: null, suggestedTitle: "Aunt Mabel on the dock" });

    // Words of the member's own are the title, and there is nothing left to suggest.
    const saved = (await (await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch", title: "On the dock" }), ctx(photoId))).json()).photo;
    expect(saved).toMatchObject({ title: "On the dock", suggestedTitle: null });
    expect(await db.photo.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ title: "On the dock", titleByHelper: false });

    // With a title of its own, typing the same words as the helper's is a member's choice like any other.
    await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch", title: "Aunt Mabel on the dock" }), ctx(photoId));
    expect((await db.photo.findUniqueOrThrow({ where: { id: photoId } })).title).toBe("Aunt Mabel on the dock");

    // Cleared, the suggestion is offered again.
    await POST(req(`/api/v1/album/photos/${photoId}`, token, { caption: "Lunch", title: "" }), ctx(photoId));
    expect(await details()).toMatchObject({ title: null, suggestedTitle: "Aunt Mabel on the dock" });
    // An item with neither has neither.
    await db.photo.update({ where: { id: photoId }, data: { membersTitle: null } });
    expect(await details()).toMatchObject({ title: null, suggestedTitle: null });
  });
});
