import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";
import { withoutApp1 } from "../helpers/jpeg";

const photoRoot = mkdtempSync(path.join(tmpdir(), "same-photo-"));
process.env.PHOTO_STORAGE_ROOT = photoRoot;
const enqueued = vi.hoisted(() => [] as { queue: string; data: unknown }[]);
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async (queue: string, data: unknown) => void enqueued.push({ queue, data }) }));

import { processPhoto } from "@/lib/jobs/handlers/process-photo";
import { differentCaptures, isGenericName, planSamePicture, type SamePicture } from "@/lib/media/same-photo";

const rich = readFileSync(path.join(process.cwd(), "tests/fixtures/photo-with-gps.jpg"));
const stripped = withoutApp1(rich);

describe("an upload that is a picture the album already has", () => {
  let userId: string;
  let otherId: string;
  beforeEach(async () => {
    await resetTestDb();
    enqueued.length = 0;
    userId = (await db.user.create({ data: { email: "first@example.com", role: "MEMBER" } })).id;
    otherId = (await db.user.create({ data: { email: "second@example.com", role: "MEMBER" } })).id;
  });

  async function upload(file: Buffer, name: string, data: Record<string, unknown> = {}) {
    const photo = await db.photo.create({ data: { uploaderId: userId, originalName: name, mimeType: "image/jpeg", storageKey: "pending", originalPath: "pending", sizeBytes: file.length, status: "PENDING", ...data } });
    const key = `photos/${photo.id}`;
    mkdirSync(path.join(photoRoot, key), { recursive: true });
    writeFileSync(path.join(photoRoot, key, "original.jpg"), file);
    await db.photo.update({ where: { id: photo.id }, data: { storageKey: key, originalPath: `${key}/original.jpg` } });
    await processPhoto({ photoId: photo.id });
    return photo.id;
  }

  it("adds the date, place, camera and name the album's copy lacked, keeps the richer file, and removes the upload", async () => {
    const first = await upload(stripped, "image.jpg");
    const before = await db.photo.findUniqueOrThrow({ where: { id: first } });
    expect(before).toMatchObject({ status: "READY", gpsSource: null, camera: null });
    expect(before.pixelHash).toMatch(/^v1:/);
    expect(before.takenAtSource).not.toBe("EXIF_OFFSET");

    const second = await upload(rich, "PXL_20250812_133000.jpg");
    expect(await db.photo.findUnique({ where: { id: second } })).toBeNull();
    expect(existsSync(path.join(photoRoot, "photos", second))).toBe(false);
    const merge = await db.photoMerge.findUniqueOrThrow({ where: { fromId: second } });
    expect(merge.intoId).toBe(first);
    expect(merge.details).toEqual(expect.arrayContaining(["date", "place", "camera", "name", "original"]));

    const after = await db.photo.findUniqueOrThrow({ where: { id: first } });
    expect(after).toMatchObject({ uploaderId: userId, status: "READY", takenAtSource: "EXIF_OFFSET", gpsSource: "EXIF", originalName: "PXL_20250812_133000.jpg", pixelHash: before.pixelHash });
    expect(after.camera).toBeTruthy();
    // A download now carries the date and place: the stored original is the richer file. The stripped one is kept
    // beside it, and the merge says which it was.
    expect(after.originalPath).not.toBe(before.originalPath);
    expect(readFileSync(path.join(photoRoot, after.originalPath)).equals(rich)).toBe(true);
    expect(readFileSync(path.join(photoRoot, before.originalPath)).equals(stripped)).toBe(true);
    expect(merge.replacedOriginal).toBe(before.originalPath);
    expect(merge.byId).toBe(userId);
    expect(after.sizeBytes).toBe(rich.length);
    expect(await db.photo.count()).toBe(1);
  });

  it("says the album already had it all, and changes nothing, when the upload adds nothing", async () => {
    const first = await upload(rich, "PXL_1.jpg");
    const before = await db.photo.findUniqueOrThrow({ where: { id: first } });
    const second = await upload(stripped, "image.jpg", { uploaderId: otherId });
    expect((await db.photoMerge.findUniqueOrThrow({ where: { fromId: second } })).details).toEqual([]);
    const after = await db.photo.findUniqueOrThrow({ where: { id: first } });
    expect(after).toMatchObject({ originalPath: before.originalPath, originalName: "PXL_1.jpg", takenAt: before.takenAt, lat: before.lat, uploaderId: userId });
  });

  it("never writes over a date or place a member set by hand", async () => {
    const first = await upload(stripped, "image.jpg");
    const handDate = new Date("1990-01-02T10:00:00Z");
    await db.photo.update({ where: { id: first }, data: { takenAt: handDate, takenAtSource: "MANUAL", tzOffsetMin: 0, dateSetById: userId, lat: 1, lng: 2, gpsSource: "MANUAL", placeSetById: userId } });
    const second = await upload(rich, "PXL_2.jpg");
    const merge = await db.photoMerge.findUniqueOrThrow({ where: { fromId: second } });
    expect(merge.details).not.toContain("date");
    expect(merge.details).not.toContain("place");
    expect(await db.photo.findUniqueOrThrow({ where: { id: first } })).toMatchObject({ takenAt: handDate, takenAtSource: "MANUAL", lat: 1, lng: 2, gpsSource: "MANUAL" });
  });

  it("keeps the upload as its own photograph when the only match is in the trash", async () => {
    const first = await upload(stripped, "image.jpg");
    await db.photo.update({ where: { id: first }, data: { trashedAt: new Date(), trashReason: "OTHER" } });
    const second = await upload(rich, "PXL_3.jpg");
    expect(await db.photo.findUniqueOrThrow({ where: { id: second } })).toMatchObject({ status: "READY", trashedAt: null });
    expect(await db.photoMerge.count()).toBe(0);
  });

  it("does not put somebody's photograph on another member's public trip", async () => {
    const first = await upload(stripped, "image.jpg");
    const trip = await db.trip.create({ data: { slug: "open", title: "Open", startDate: new Date("2025-08-01"), endDate: new Date("2025-08-30"), timezone: "UTC", visibility: "PUBLIC", createdById: otherId } });
    const second = await upload(rich, "PXL_4.jpg", { uploaderId: otherId, tripId: trip.id });
    expect((await db.photoMerge.findUniqueOrThrow({ where: { fromId: second } })).details).not.toContain("trip");
    expect((await db.photo.findUniqueOrThrow({ where: { id: first } })).tripId).toBeNull();
  });

  async function collection(visibility: "PRIVATE" | "PUBLIC", slug: string) {
    return db.collection.create({ data: { slug, title: slug, visibility, createdById: otherId } });
  }
  const into = (collectionId: string, addedById: string) => ({ collections: { create: { collectionId, addedById, position: 0 } } });
  // The same pixels in a file of different bytes each time, so the byte check at upload does not catch it first.
  const another = (n: number) => Buffer.concat([stripped, Buffer.from([n])]);

  it("does not put somebody else's photograph in the collection another member chose for their copy", async () => {
    const first = await upload(stripped, "image.jpg");
    const before = await db.photo.findUniqueOrThrow({ where: { id: first } });
    const open = await collection("PUBLIC", "open");
    const family = await collection("PRIVATE", "family");
    const second = await upload(another(1), "PXL_5.jpg", { uploaderId: otherId, ...into(open.id, otherId) });
    const third = await upload(another(2), "PXL_6.jpg", { uploaderId: otherId, ...into(family.id, otherId) });
    expect(await db.photo.findUnique({ where: { id: second } })).toBeNull();
    expect(await db.photo.findUnique({ where: { id: third } })).toBeNull();
    expect(await db.collectionItem.count({ where: { photoId: first } })).toBe(0);
    expect((await db.photo.findUniqueOrThrow({ where: { id: first } })).imageVersion).toBe(before.imageVersion);
  });

  it("puts the photograph in the upload's collection when its own uploader or an admin sent it, as adding it by hand does", async () => {
    const admin = (await db.user.create({ data: { email: "admin@example.com", role: "ADMIN" } })).id;
    const first = await upload(stripped, "image.jpg");
    const before = await db.photo.findUniqueOrThrow({ where: { id: first } });
    const mine = await collection("PUBLIC", "mine");
    const theirs = await collection("PRIVATE", "theirs");
    await upload(another(3), "PXL_7.jpg", into(mine.id, userId));
    await upload(another(4), "PXL_8.jpg", { uploaderId: admin, ...into(theirs.id, admin) });
    const items = await db.collectionItem.findMany({ where: { photoId: first }, select: { collectionId: true } });
    expect(items.map((i) => i.collectionId).sort()).toEqual([mine.id, theirs.id].sort());
    // Its addresses moved and its words are judged again for each collection it joined.
    expect((await db.photo.findUniqueOrThrow({ where: { id: first } })).imageVersion).toBeGreaterThan(before.imageVersion);
    const judged = enqueued.map((e) => (e.data as { collectionId?: string }).collectionId).filter(Boolean);
    expect(judged).toEqual(expect.arrayContaining([mine.id, theirs.id]));
  });

  it("never folds a photograph that is processed again into another one", async () => {
    const first = await upload(stripped, "image.jpg");
    const second = await upload(rich, "PXL_5.jpg", { trashedAt: new Date(), trashReason: "OTHER" });
    // Two photographs with the same pixels, both in the album now; processing either again leaves both.
    await db.photo.update({ where: { id: second }, data: { trashedAt: null, trashReason: null } });
    await processPhoto({ photoId: second });
    await processPhoto({ photoId: first });
    expect(await db.photo.count()).toBe(2);
    expect(await db.photoMerge.count()).toBe(0);
  });
});

describe("what the album's copy takes", () => {
  const side = (over: Partial<SamePicture> = {}): SamePicture => ({
    id: "k", caption: null, title: null, context: null, takenAt: null, takenAtSource: null, tzOffsetMin: null, dateSetById: null, lat: null, lng: null, placeName: null,
    gpsSource: null, placeSetById: null, tripId: null, activityId: null, activitySetById: null, createdAt: new Date(0), status: "READY", uploaderId: "u",
    originalName: "image.jpg", mimeType: "image/jpeg", camera: null, lens: null, exif: null, ...over,
  });

  it("takes a real date over a guessed one, and files by it again when no trip comes with it", () => {
    const keeper = side({ takenAt: new Date(1), takenAtSource: "FILE_MTIME" });
    const copy = side({ id: "c", takenAt: new Date(2), takenAtSource: "EXIF_OFFSET", tzOffsetMin: 60, exif: { dateTimeOriginal: "x" } });
    const plan = planSamePicture(keeper, copy, false);
    expect(plan.data).toMatchObject({ takenAt: new Date(2), takenAtSource: "EXIF_OFFSET", tzOffsetMin: 60 });
    expect(plan.details).toEqual(["date", "original"]);
    expect(plan.refileByDate).toBe(true);
  });

  it("takes the upload's trip only when allowed, and never moves one the photograph is already on", () => {
    const copy = side({ id: "c", tripId: "t2", activityId: "a2" });
    expect(planSamePicture(side(), copy, false).data.tripId).toBeUndefined();
    expect(planSamePicture(side(), copy, true).data).toMatchObject({ tripId: "t2", activityId: "a2" });
    expect(planSamePicture(side({ tripId: "t1" }), copy, true).data.tripId).toBeUndefined();
  });

  it("keeps the stored file unless the new one is the same kind of file with more in it", () => {
    const copy = side({ id: "c", gpsSource: "EXIF", lat: 1, lng: 2, mimeType: "image/png" });
    expect(planSamePicture(side(), copy, false).swapOriginal).toBe(false);
    expect(planSamePicture(side(), { ...copy, mimeType: "image/jpeg" }, false).swapOriginal).toBe(true);
    expect(planSamePicture(side({ gpsSource: "EXIF", lat: 3, lng: 4 }), { ...copy, mimeType: "image/jpeg" }, false).swapOriginal).toBe(false);
  });

  it("keeps a real file name, and takes one only over a name that says nothing", () => {
    expect(planSamePicture(side({ originalName: "Beach.jpg" }), side({ originalName: "IMG_1.jpg" }), false).data.originalName).toBeUndefined();
    expect(planSamePicture(side({ originalName: "image (3).jpg" }), side({ originalName: "IMG_1.jpg" }), false).data.originalName).toBe("IMG_1.jpg");
    for (const n of ["image.jpg", "blob", "photo.jpeg", "3f2504e0-4f89-11d3-9a0c-0305e82c3301.jpg", "1733097600000.jpg", "download (1).png"]) expect(isGenericName(n), n).toBe(true);
    for (const n of ["IMG_20240506_070809.jpg", "PXL_20250812_133000.jpg", "Beach.jpg", "DSC01234.JPG", "IMG_1.jpg"]) expect(isGenericName(n), n).toBe(false);
  });

  it("treats identical pixels from two different moments or places as two photographs", () => {
    const at = (t: string | null, lat: number | null = null) => side({ exif: t ? { dateTimeOriginal: t } : null, lat, lng: lat, gpsSource: lat === null ? null : "EXIF" });
    expect(differentCaptures(at("2025:08:17 00:40:00"), at("2025:08:17 00:45:00"))).toBe(true);
    expect(differentCaptures(at("2025:08:17 00:40:00"), at("2025:08:17 00:40:00"))).toBe(false);
    expect(differentCaptures(at(null), at("2025:08:17 00:40:00"))).toBe(false);
    expect(differentCaptures(at(null, 10), at(null, 11))).toBe(true);
    expect(differentCaptures(at(null, null), at(null, 11))).toBe(false);
  });
});
