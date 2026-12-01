import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const photoRoot = mkdtempSync(path.join(tmpdir(), "guess-visibility-"));
process.env.PHOTO_STORAGE_ROOT = photoRoot;
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { processPhoto } from "@/lib/jobs/handlers/process-photo";
import { applyPhotoInstant } from "@/lib/photos/apply-date";
import { reassignPhotosForActivity } from "@/lib/activities/reassign";
import type { TripVisibility } from "@/generated/prisma/enums";

/**
 * The album's own guess (a date on a trip's days, a time in an outing's hours) never puts a photograph where people
 * outside the family can see it: a public or link-shared trip, or an outing with its own secret link. Photographs
 * from a Takeout or Google Photos import are queued with no trip, and go the same way as an upload with none chosen.
 */
describe("filing by date onto a trip anybody outside the family can see", () => {
  let userId: string;
  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "jo@example.com" } })).id;
  });

  const trip = (slug: string, visibility: TripVisibility, shareToken: string | null = null) =>
    db.trip.create({ data: { slug, title: slug, startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), timezone: "America/New_York", createdById: userId, visibility, shareToken } });

  /** A photograph taken at `wall` New York time, uploaded onto `tripId` (or none). */
  async function upload(wall: string, tripId: string | null = null) {
    const photo = await db.photo.create({ data: { uploaderId: userId, tripId, originalName: "p.jpg", mimeType: "image/jpeg", storageKey: "pending", originalPath: "pending", sizeBytes: 1, status: "PENDING" } });
    const key = `photos/${photo.id}`;
    mkdirSync(path.join(photoRoot, key), { recursive: true });
    await sharp({ create: { width: 32, height: 24, channels: 3, background: { r: 60, g: 20, b: 20 } } })
      .jpeg()
      .withExif({ IFD2: { DateTimeOriginal: wall, OffsetTimeOriginal: "-04:00" } })
      .toFile(path.join(photoRoot, key, "original.jpg"));
    await db.photo.update({ where: { id: photo.id }, data: { storageKey: key, originalPath: `${key}/original.jpg` } });
    await processPhoto({ photoId: photo.id, tripId });
    return db.photo.findUniqueOrThrow({ where: { id: photo.id } });
  }

  it("files onto a members-only trip as before", async () => {
    const t = await trip("acadia", "PRIVATE");
    expect(await upload("2025:08:12 10:00:00")).toMatchObject({ status: "READY", tripId: t.id });
  });

  it("leaves a photograph without a trip when the trip on its date is public or shared by link", async () => {
    await trip("acadia", "PUBLIC");
    expect(await upload("2025:08:12 10:00:00")).toMatchObject({ status: "READY", tripId: null });
    await db.trip.updateMany({ data: { visibility: "LINK", shareToken: "s3cret" } });
    expect(await upload("2025:08:13 10:00:00")).toMatchObject({ status: "READY", tripId: null });
  });

  it("does not instead pick a members-only trip that overlaps a public one", async () => {
    await trip("acadia", "PUBLIC");
    await trip("maine", "PRIVATE");
    expect(await upload("2025:08:12 10:00:00")).toMatchObject({ tripId: null });
  });

  it("keeps a public trip the uploader chose themselves", async () => {
    const t = await trip("acadia", "PUBLIC");
    expect(await upload("2025:08:12 10:00:00", t.id)).toMatchObject({ status: "READY", tripId: t.id });
  });

  it("does not follow a corrected date onto a public trip", async () => {
    await trip("acadia", "PUBLIC");
    const photo = await db.photo.create({ data: { uploaderId: userId, originalName: "x.jpg", mimeType: "image/jpeg", storageKey: "k", originalPath: "k/o.jpg", sizeBytes: 1, status: "READY" } });
    expect(await applyPhotoInstant({ ...photo }, new Date("2025-08-12T14:00:00Z"), -240, "MANUAL", userId)).toBeNull();
  });

  it("does not follow a ride past midnight onto a public trip", async () => {
    const t = await trip("acadia", "PUBLIC");
    await db.activity.create({ data: { tripId: t.id, title: "Night ride", type: "BIKE", startTime: new Date("2025-08-17T02:30:00Z"), endTime: new Date("2025-08-17T05:15:00Z") } });
    expect(await upload("2025:08:17 00:40:00")).toMatchObject({ tripId: null });
  });

  it("files onto an outing with its own secret link only on a public trip, and never takes one off it", async () => {
    const t = await trip("acadia", "PRIVATE");
    const walk = await db.activity.create({ data: { tripId: t.id, title: "Walk", type: "HIKE", startTime: new Date("2025-08-12T13:00:00Z"), endTime: new Date("2025-08-12T16:00:00Z"), shareToken: "walk-link" } });
    const p = await upload("2025:08:12 10:00:00");
    expect(p).toMatchObject({ tripId: t.id, activityId: null });
    // Already on it (filed before the link was made): an edit to the outing leaves it there.
    await db.photo.update({ where: { id: p.id }, data: { activityId: walk.id } });
    await reassignPhotosForActivity(walk.id);
    expect((await db.photo.findUniqueOrThrow({ where: { id: p.id } })).activityId).toBe(walk.id);
    // On a public trip the outing's link shows nobody new.
    const pub = await trip("public", "PUBLIC");
    await db.trip.update({ where: { id: t.id }, data: { startDate: new Date("2025-07-01"), endDate: new Date("2025-07-02") } });
    const open = await db.activity.create({ data: { tripId: pub.id, title: "Swim", type: "OTHER", startTime: new Date("2025-08-13T13:00:00Z"), endTime: new Date("2025-08-13T16:00:00Z"), shareToken: "swim-link" } });
    expect(await upload("2025:08:13 10:00:00", pub.id)).toMatchObject({ tripId: pub.id, activityId: open.id });
  });
});
