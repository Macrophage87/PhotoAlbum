import { beforeEach, describe, expect, it, vi } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const photoRoot = mkdtempSync(path.join(tmpdir(), "pixel-sweep-"));
process.env.PHOTO_STORAGE_ROOT = photoRoot;
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { NO_PIXEL_HASH, pixelHashSweep } from "@/lib/jobs/handlers/pixel-hash-sweep";
import { pixelHashOf } from "@/lib/media/pixel-hash";

describe("fingerprinting photographs from before the album kept a pixel fingerprint", () => {
  let userId: string;
  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "sweep@example.com", role: "MEMBER" } })).id;
  });
  async function row(file: string | null, data: Record<string, unknown> = {}) {
    const p = await db.photo.create({ data: { uploaderId: userId, originalName: "a.jpg", mimeType: "image/jpeg", storageKey: "pending", originalPath: "pending", sizeBytes: 1, status: "READY", ...data } });
    const key = `photos/${p.id}`;
    mkdirSync(path.join(photoRoot, key), { recursive: true });
    if (file) copyFileSync(path.join(process.cwd(), "tests/fixtures", file), path.join(photoRoot, key, "original.jpg"));
    else writeFileSync(path.join(photoRoot, key, "original.jpg"), "not a picture");
    await db.photo.update({ where: { id: p.id }, data: { storageKey: key, originalPath: `${key}/original.jpg` } });
    return p.id;
  }

  it("records the same fingerprint processing would, marks what cannot be read, and leaves videos and the trash alone", async () => {
    const good = await row("photo-with-gps.jpg");
    const broken = await row(null);
    const clip = await row("photo-no-exif.jpg", { kind: "VIDEO" });
    const trashed = await row("photo-no-exif.jpg", { trashedAt: new Date(), trashReason: "OTHER" });
    expect(await pixelHashSweep()).toBe(2);
    const byId = Object.fromEntries((await db.photo.findMany({ select: { id: true, pixelHash: true } })).map((p) => [p.id, p.pixelHash]));
    expect(byId[good]).toBe(await pixelHashOf(path.join(process.cwd(), "tests/fixtures/photo-with-gps.jpg")));
    expect(byId[broken]).toBe(NO_PIXEL_HASH);
    expect(byId[clip]).toBeNull();
    expect(byId[trashed]).toBeNull();
    // Nothing is left to do, and nothing was merged.
    expect(await pixelHashSweep()).toBe(0);
    expect(await db.photo.count()).toBe(4);
  });
});
