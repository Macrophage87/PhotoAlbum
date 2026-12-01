import { beforeEach, describe, expect, it, vi } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

/**
 * A large picture waits for the heavy-work lock (behind a long transcode, say). A run pg-boss times out while it waits
 * is not a run that stopped the server, so the last try does not fail the item as one.
 */
const photoRoot = mkdtempSync(path.join(tmpdir(), "process-wait-"));
process.env.PHOTO_STORAGE_ROOT = photoRoot;
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => {} }));

import { processPhoto } from "@/lib/jobs/handlers/process-photo";
import { withHeavyLock } from "@/lib/jobs/heavy-lock";
import { LARGE_PICTURE_PIXELS } from "@/lib/images/renditions";

/** A PNG whose header says 20000 x 6000 (past LARGE_PICTURE_PIXELS); only its header is ever read here. */
async function hugeHeader(): Promise<Buffer> {
  const png = Buffer.from(await sharp({ create: { width: 1, height: 1, channels: 3, background: "#808080" } }).png().toBuffer());
  png.writeUInt32BE(20000, 16);
  png.writeUInt32BE(6000, 20);
  png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
  return png;
}

const status = async (id: string) => db.photo.findUniqueOrThrow({ where: { id }, select: { status: true, error: true } });

describe("a large picture waiting for the heavy-work lock", () => {
  let userId: string;
  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "wait@example.com", role: "ADMIN" } })).id;
  });
  async function stage(bytes: Buffer) {
    const photo = await db.photo.create({ data: { uploaderId: userId, originalName: "a.png", mimeType: "image/png", storageKey: "pending", originalPath: "pending", sizeBytes: 1, status: "PENDING" } });
    const key = `photos/${photo.id}`;
    mkdirSync(path.join(photoRoot, key), { recursive: true });
    writeFileSync(path.join(photoRoot, key, "original.png"), bytes);
    await db.photo.update({ where: { id: photo.id }, data: { storageKey: key, originalPath: `${key}/original.png` } });
    return photo.id;
  }

  it("is left waiting when its job is timed out in the queue, and its last try then simply processes it", async () => {
    const huge = await hugeHeader();
    expect((await sharp(huge).metadata()).width! * 6000).toBeGreaterThan(LARGE_PICTURE_PIXELS);
    const id = await stage(huge);
    // Re-processed after a failure; from here on PENDING can only be the run's own doing.
    await db.photo.update({ where: { id }, data: { status: "FAILED", error: "earlier" } });
    // A transcode holds the lock.
    let release!: () => void;
    const transcode = withHeavyLock(() => new Promise<void>((r) => (release = r)));
    const ac = new AbortController();
    const run = processPhoto({ photoId: id }, ac.signal);
    for (let i = 0; i < 200 && (await status(id)).status !== "PENDING"; i++) await new Promise((r) => setTimeout(r, 10));
    // Waiting, not being worked on.
    expect(await status(id)).toEqual({ status: "PENDING", error: null });
    // pg-boss times the job out: the run stops waiting and does not render later.
    ac.abort();
    await expect(run).rejects.toThrow();
    expect(await status(id)).toEqual({ status: "PENDING", error: null });
    release();
    await transcode;

    // The last try finds it waiting, not stuck in PROCESSING, so it is processed rather than failed as a crash.
    copyFileSync(path.join(process.cwd(), "tests/fixtures/photo-no-exif.jpg"), path.join(photoRoot, `photos/${id}/original.png`));
    await processPhoto({ photoId: id }, undefined, { finalAttempt: true });
    expect(await status(id)).toEqual({ status: "READY", error: null });
  });

  it("still gives up on an item left in PROCESSING by runs that died working on it", async () => {
    const id = await stage(await hugeHeader());
    await db.photo.update({ where: { id }, data: { status: "PROCESSING" } });
    await processPhoto({ photoId: id }, undefined, { finalAttempt: true });
    expect((await status(id)).error).toMatch(/stopped the server twice/);
  });
});
