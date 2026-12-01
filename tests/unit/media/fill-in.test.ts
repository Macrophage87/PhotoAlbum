import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";
import { withoutApp1 } from "../helpers/jpeg";

const photoRoot = mkdtempSync(path.join(tmpdir(), "fill-in-"));
process.env.PHOTO_STORAGE_ROOT = photoRoot;
const viewer = vi.hoisted(() => ({ kind: "user" as const, user: { id: "", email: "f@example.com", name: null as string | null, role: "MEMBER" as "MEMBER" | "ADMIN" } }));
vi.mock("@/lib/auth/viewer", () => ({ getApiViewer: async () => viewer }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { processPhoto } from "@/lib/jobs/handlers/process-photo";
import { POST as fillIn } from "@/app/api/v1/album/photos/[id]/fill-in/route";
import { GET as missing } from "@/app/api/v1/album/missing-details/route";

const fixture = (f: string) => readFileSync(path.join(process.cwd(), "tests/fixtures", f));
const rich = fixture("photo-with-gps.jpg");
const stripped = withoutApp1(rich);
const send = (id: string, file: Buffer, name = "PXL_20250812_133000.jpg") =>
  fillIn(new Request(`http://album.test/api/v1/album/photos/${id}/fill-in`, { method: "POST", body: new Uint8Array(file), headers: { "x-file-name": name, "x-app-version": "999" }, duplex: "half" } as RequestInit), { params: Promise.resolve({ id }) });
const waiting = () => (existsSync(path.join(photoRoot, "fill-in")) ? readdirSync(path.join(photoRoot, "fill-in")) : []);

describe("filling in a photograph's missing date and place from the phone's copy", () => {
  let uploaderId: string;
  beforeEach(async () => {
    await resetTestDb();
    uploaderId = (await db.user.create({ data: { email: "first@example.com", role: "MEMBER" } })).id;
    viewer.user.id = (await db.user.create({ data: { email: "f@example.com", role: "MEMBER" } })).id;
  });
  async function inAlbum(file: Buffer, name = "image.jpg") {
    const photo = await db.photo.create({ data: { uploaderId, originalName: name, mimeType: "image/jpeg", storageKey: "pending", originalPath: "pending", sizeBytes: file.length, status: "PENDING" } });
    const key = `photos/${photo.id}`;
    mkdirSync(path.join(photoRoot, key), { recursive: true });
    writeFileSync(path.join(photoRoot, key, "original.jpg"), file);
    await db.photo.update({ where: { id: photo.id }, data: { storageKey: key, originalPath: `${key}/original.jpg` } });
    await processPhoto({ photoId: photo.id });
    return photo.id;
  }

  it("lists what lacks a date or a place, with what a phone can compare, and not what has both", async () => {
    const bare = await inAlbum(stripped);
    const full = (await db.photo.create({ data: { uploaderId, originalName: "full.jpg", mimeType: "image/jpeg", storageKey: "photos/full", originalPath: "photos/full/original.jpg", sizeBytes: 1, status: "READY", width: 10, height: 10, takenAt: new Date(), takenAtSource: "EXIF_OFFSET", lat: 1, lng: 2, gpsSource: "EXIF" } })).id;
    const body = await (await missing(new Request("http://album.test/api/v1/album/missing-details", { headers: { "x-app-version": "999" } }))).json();
    const ids = body.items.map((i: { id: string }) => i.id);
    expect(ids).toContain(bare);
    expect(ids).not.toContain(full);
    expect(body.items.find((i: { id: string }) => i.id === bare)).toMatchObject({ width: 1200, height: 800, originalName: "image.jpg", sizeBytes: stripped.length, missingDate: true, missingPlace: true, mine: false });
    expect(JSON.stringify(body)).not.toContain("pixelHash");
    expect(body.next).toBeNull();
  });

  it("adds the date and place from the same picture, keeps it the first uploader's, and adds no photograph", async () => {
    const id = await inAlbum(stripped);
    const res = await send(id, rich);
    expect(res.status).toBe(200);
    const answer = await res.json();
    expect(answer).toMatchObject({ filled: true, photoId: id, outcome: "details-added" });
    expect(answer.details).toEqual(expect.arrayContaining(["date", "place"]));
    const p = await db.photo.findUniqueOrThrow({ where: { id } });
    expect(p).toMatchObject({ uploaderId, takenAtSource: "EXIF_OFFSET", gpsSource: "EXIF" });
    expect(readFileSync(path.join(photoRoot, p.originalPath)).equals(rich)).toBe(true);
    expect(await db.photo.count()).toBe(1);
    expect(waiting()).toEqual([]);
    // Who added what is kept, and so is the original the phone's file took the place of.
    const record = await db.photoMerge.findFirstOrThrow({ where: { intoId: id } });
    expect(record.fromId).toMatch(/^fill-in:/);
    expect(record.details).toEqual(answer.details);
    expect(record.byId).toBe(viewer.user.id);
    expect(record.replacedOriginal).toBe(`photos/${id}/original.jpg`);
    expect(readFileSync(path.join(photoRoot, record.replacedOriginal!)).equals(stripped)).toBe(true);
    // Sent again, there is nothing left to add.
    expect(await (await send(id, rich)).json()).toMatchObject({ filled: false, reason: "already-complete" });
  });

  it("throws away a file that is not the same picture and adds nothing at all", async () => {
    const id = await inAlbum(stripped);
    const before = await db.photo.findUniqueOrThrow({ where: { id } });
    // A different picture, and the same picture made smaller and saved again: neither is accepted.
    const smaller = await sharp(rich).resize(600).keepExif().jpeg().toBuffer();
    for (const other of [fixture("photo-no-exif.jpg"), smaller]) {
      expect(await (await send(id, other)).json()).toMatchObject({ filled: false, reason: "not-same-picture" });
    }
    const after = await db.photo.findUniqueOrThrow({ where: { id } });
    expect(after).toMatchObject({ takenAt: before.takenAt, lat: null, originalPath: before.originalPath, originalName: "image.jpg" });
    expect(await db.photo.count()).toBe(1);
    expect(waiting()).toEqual([]);
  });

  it("only takes photographs, and only for one the album has", async () => {
    const id = await inAlbum(stripped);
    expect((await send(id, Buffer.from("clip"), "clip.mp4")).status).toBe(415);
    expect((await send("no-such-photo", rich)).status).toBe(404);
    expect(await db.photo.count()).toBe(1);
    expect(waiting()).toEqual([]);
  });
});
