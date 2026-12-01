import { beforeEach, describe, expect, it, vi } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const photoRoot = mkdtempSync(path.join(tmpdir(), "pixel-sweep-"));
process.env.PHOTO_STORAGE_ROOT = photoRoot;
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));
// Originals that cannot be had for now (S3 away), or are in neither place, as the tiered driver says so.
const files = vi.hoisted(() => ({ unreachable: new Set<string>(), gone: new Set<string>() }));
vi.mock("@/lib/storage", async (orig) => {
  const real = (await orig()) as typeof import("@/lib/storage");
  return {
    ...real,
    localFileOf: async (store: Parameters<typeof real.localFileOf>[0], key: string) => {
      if (files.unreachable.has(key)) throw Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" });
      if (files.gone.has(key)) throw Object.assign(new Error("not in S3"), { code: "ENOENT" });
      return real.localFileOf(store, key);
    },
  };
});
// What the row says while its pixels are being decoded.
const seen = vi.hoisted(() => ({ during: [] as (string | null)[] }));
vi.mock("@/lib/media/pixel-hash", async (orig) => {
  const real = (await orig()) as typeof import("@/lib/media/pixel-hash");
  const { db } = await import("@/lib/db");
  return {
    ...real,
    pixelHashOf: async (source: string | Buffer, signal?: AbortSignal) => {
      if (typeof source === "string") {
        const id = path.basename(path.dirname(source));
        seen.during.push((await db.photo.findUnique({ where: { id }, select: { pixelHash: true } }))?.pixelHash ?? null);
      }
      return real.pixelHashOf(source, signal);
    },
  };
});

import { NO_PIXEL_HASH, PIXEL_HASH_RETRY_MS, pixelHashSweep } from "@/lib/jobs/handlers/pixel-hash-sweep";
import { pixelHashOf } from "@/lib/media/pixel-hash";

describe("fingerprinting photographs from before the album kept a pixel fingerprint", () => {
  let userId: string;
  beforeEach(async () => {
    await resetTestDb();
    files.unreachable.clear();
    files.gone.clear();
    seen.during = [];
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

  it("marks a photograph as one that cannot be read before decoding it, so one that brings the server down is not tried again", async () => {
    const good = await row("photo-with-gps.jpg");
    expect(await pixelHashSweep()).toBe(1);
    expect(seen.during).toEqual([NO_PIXEL_HASH]);
    expect((await db.photo.findUniqueOrThrow({ where: { id: good } })).pixelHash).toMatch(/^v1:/);
  });

  it("leaves a photograph whose file cannot be had just now for later, without holding up the ones behind it", async () => {
    const away = await row("photo-with-gps.jpg");
    const gone = await row("photo-with-gps.jpg");
    const other = await row("photo-no-exif.jpg");
    const t0 = Date.now();
    files.unreachable.add((await db.photo.findUniqueOrThrow({ where: { id: away } })).originalPath);
    files.gone.add((await db.photo.findUniqueOrThrow({ where: { id: gone } })).originalPath);
    expect(await pixelHashSweep(undefined, t0)).toBe(2);
    const hashes = async () => Object.fromEntries((await db.photo.findMany({ select: { id: true, pixelHash: true } })).map((p) => [p.id, p.pixelHash]));
    let byId = await hashes();
    // Not marked as unreadable: S3 being away is not the picture's fault.
    expect(byId[away]).toBeNull();
    // In neither place: there is nothing to come back for.
    expect(byId[gone]).toBe(NO_PIXEL_HASH);
    expect(byId[other]).toMatch(/^v1:/);
    // Passed over for a while, then tried again once the file can be had.
    files.unreachable.clear();
    expect(await pixelHashSweep(undefined, t0 + 60_000)).toBe(0);
    expect(await pixelHashSweep(undefined, t0 + PIXEL_HASH_RETRY_MS)).toBe(1);
    byId = await hashes();
    expect(byId[away]).toMatch(/^v1:/);
  });
});
