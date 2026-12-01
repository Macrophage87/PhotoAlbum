import { readdir, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { storage } from "@/lib/storage";
import { makeRenditions } from "@/lib/images/renditions";
import { resetTestDb } from "../helpers/reset";

const who = vi.hoisted(() => ({ viewer: null as unknown as Viewer }));
vi.mock("@/lib/auth/viewer", () => ({ getViewer: async () => who.viewer, getApiViewer: async () => who.viewer }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { GET as bytes } from "@/app/api/photos/[id]/[size]/route";
import { forgetUnusedCopies, UNUSED_COPY_DAYS } from "@/lib/images/visitor-copy";
import { contentDisposition, withExtension } from "@/lib/http/content-disposition";

const run = Date.now().toString(36);
const ask = (id: string, size: string, query = "?v=1", headers: Record<string, string> = {}) =>
  bytes(new Request(`http://album.test/api/photos/${id}/${size}${query}`, { headers }), { params: Promise.resolve({ id, size }) });

describe("the album's pictures in a browser's cache", () => {
  let id: string, key: string, member: Viewer;
  beforeAll(async () => {
    await resetTestDb();
    const u = await db.user.create({ data: { email: "gran@example.com", name: "Gran", role: "MEMBER" } });
    member = { kind: "user", user: { id: u.id, email: u.email, name: "Gran", role: "MEMBER" }, shareTokens: new Map() };
    const tripId = (await db.trip.create({ data: { slug: "cottage", title: "Cottage", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: u.id, visibility: "PUBLIC" } })).id;
    key = `cache-test/${run}`;
    const store = storage();
    const original = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#3a7" } }).jpeg().toBuffer();
    await store.putBuffer(`${key}/original.jpg`, original);
    const made = await makeRenditions(original, key, (k, b) => store.putBuffer(k, b));
    id = (await db.photo.create({ data: { tripId, uploaderId: u.id, originalName: "Café in Kraków.jpg", mimeType: "image/jpeg", storageKey: key, originalPath: `${key}/original.jpg`, sizeBytes: original.length, status: "READY", width: made.width, height: made.height, renditions: made.renditions } })).id;
  });
  beforeEach(() => {
    who.viewer = member;
  });

  it("keeps a member's versioned thumbnail for good, and answers 'not changed' to a browser that has it", async () => {
    const first = await ask(id, "thumb");
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
    const etag = first.headers.get("ETag");
    expect(etag).toMatch(/^"[A-Za-z0-9_-]+"$/);
    const again = await ask(id, "thumb", "", { "If-None-Match": etag! });
    expect(again.status).toBe(304);
    expect(again.headers.get("ETag")).toBe(etag);
    expect((await again.arrayBuffer()).byteLength).toBe(0);
    // Another size is another file, with another tag.
    expect((await ask(id, "medium")).headers.get("ETag")).not.toBe(etag);
  });

  it("asks the database once for a member's thumbnail, not for its trip and collections too", async () => {
    const spy = vi.spyOn(db.photo, "findUnique");
    await ask(id, "thumb");
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("answers a range from one opening of the file, with the whole size", async () => {
    const res = await ask(id, "original", "?v=1", { Range: "bytes=0-9" });
    expect(res.status).toBe(206);
    expect(res.headers.get("Content-Range")).toMatch(/^bytes 0-9\/\d+$/);
    expect((await res.arrayBuffer()).byteLength).toBe(10);
  });

  it("names a saved full-size photo as it was uploaded, in every browser", async () => {
    const res = await ask(id, "original");
    expect(res.headers.get("Content-Disposition")).toBe(`inline; filename="Caf_ in Krak_w.jpg"; filename*=UTF-8''Caf%C3%A9%20in%20Krak%C3%B3w.jpg`);
  });

  it("makes a link preview's JPEG once and keeps it beside the picture", async () => {
    who.viewer = { kind: "anonymous", user: null, shareTokens: new Map() };
    const first = await ask(id, "preview");
    expect(first.status).toBe(200);
    expect(first.headers.get("Content-Type")).toBe("image/jpeg");
    const dir = storage().localPath!(key);
    const kept = (await readdir(dir)).filter((n) => n.startsWith("preview-"));
    expect(kept).toEqual([expect.stringMatching(/^preview-\d+-[0-9a-f]{8}\.jpg$/)]);
    const before = (await stat(path.join(dir, kept[0]))).mtimeMs;
    const second = await ask(id, "preview");
    expect(Buffer.from(await second.arrayBuffer()).equals(Buffer.from(await first.arrayBuffer()))).toBe(true);
    expect((await stat(path.join(dir, kept[0]))).mtimeMs).toBe(before);
  });

  it("clears out television and preview copies nobody has been shown for a month, and keeps the rest", async () => {
    const store = storage();
    await store.putBuffer(`${key}/tv-1-abcdef12.jpg`, Buffer.from("old"));
    await store.putBuffer(`${key}/tv-2-abcdef12.jpg`, Buffer.from("new"));
    const old = new Date(Date.now() - (UNUSED_COPY_DAYS + 1) * 86_400_000);
    await utimes(store.localPath!(`${key}/tv-1-abcdef12.jpg`), old, old);
    expect(await forgetUnusedCopies(key)).toBe(1);
    const left = await readdir(store.localPath!(key));
    expect(left).toContain("tv-2-abcdef12.jpg");
    expect(left).not.toContain("tv-1-abcdef12.jpg");
    expect(left).toContain("original.jpg");
  });
});

describe("file names in Content-Disposition", () => {
  it("keeps the plain name ASCII and puts the real one in filename*", () => {
    expect(contentDisposition("attachment", 'Tom & Ann "best".ply')).toBe(`attachment; filename="Tom & Ann _best_.ply"; filename*=UTF-8''Tom%20%26%20Ann%20%22best%22.ply`);
    expect(contentDisposition("inline", "a/b\r\n.jpg")).toBe(`inline; filename="a_b__.jpg"; filename*=UTF-8''a_b__.jpg`);
  });

  it("gives a scan the extension a 3D app knows", () => {
    expect(withExtension("Living room", "ply")).toBe("Living room.ply");
    expect(withExtension("Garden.PLY", "ply")).toBe("Garden.PLY");
    expect(withExtension("scan.bin", "spz")).toBe("scan.spz");
  });
});
