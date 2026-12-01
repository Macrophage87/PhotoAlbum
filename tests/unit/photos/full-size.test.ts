import path from "node:path";
import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { storage } from "@/lib/storage";
import { makeRenditions } from "@/lib/images/renditions";
import { contentDisposition, downloadName } from "@/lib/photos/full-size";
import { downloadUrl, originalFileUrl } from "@/lib/photos/urls";
import { resetTestDb } from "../helpers/reset";

const who = vi.hoisted(() => ({ viewer: null as unknown as Viewer }));
vi.mock("@/lib/auth/viewer", () => ({ getViewer: async () => who.viewer, getApiViewer: async () => who.viewer }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { GET as bytes } from "@/app/api/photos/[id]/[size]/route";

const fx = (name: string) => path.join(__dirname, "../../fixtures", name);

async function fetchBytes(address: string) {
  const u = new URL(address, "http://album.test");
  const [, , , id, size] = u.pathname.split("/");
  const res = await bytes(new Request(u), { params: Promise.resolve({ id, size }) });
  return { res, body: Buffer.from(await res.arrayBuffer()) };
}

/**
 * "Full size" in a browser that cannot draw the file as sent (an iPhone's HEIC in Chrome), and Download and
 * Download original for a single photo.
 */
describe("a member's full size, download and download original", () => {
  let heic: { id: string; imageVersion: number; edits: unknown; renditions: unknown }, edited: typeof heic, jpeg: Buffer;
  const heicBytes = Buffer.from("ftypheic: not something a browser can draw");

  beforeAll(async () => {
    await resetTestDb();
    const u = await db.user.create({ data: { email: "jo@example.com", name: "Jo", role: "MEMBER" } });
    who.viewer = { kind: "user", user: { id: u.id, email: u.email, name: u.name, role: "MEMBER" }, shareTokens: new Map() };
    const store = storage();
    jpeg = await readFile(fx("photo-with-gps.jpg"));
    const put = (key: string, buf: Buffer) => store.putBuffer(key, buf);
    await put("fullsize/heic/original.heic", heicBytes);
    await put("fullsize/heic/original-converted.jpg", jpeg);
    const r = (await makeRenditions(jpeg, "fullsize/heic", put)).renditions;
    heic = await db.photo.create({ data: { uploaderId: u.id, originalName: "IMG_1234.HEIC", mimeType: "image/heic", storageKey: "fullsize/heic", originalPath: "fullsize/heic/original.heic", sizeBytes: heicBytes.length, status: "READY", renditions: r } });
    await put("fullsize/edited/original.jpg", jpeg);
    const crop = { crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } };
    const er = (await makeRenditions(jpeg, "fullsize/edited", put, crop)).renditions;
    edited = await db.photo.create({ data: { uploaderId: u.id, originalName: "Grandma Jö.jpg", mimeType: "image/jpeg", storageKey: "fullsize/edited", originalPath: "fullsize/edited/original.jpg", sizeBytes: jpeg.length, status: "READY", renditions: er, edits: crop } });
  });

  it("shows a HEIC as the JPEG made from it, and gives the file itself only when asked for by name", async () => {
    const shown = await fetchBytes(`/api/photos/${heic.id}/original?v=1`);
    expect(shown.res.headers.get("content-type")).toBe("image/jpeg");
    expect(shown.body.equals(jpeg)).toBe(true);
    const file = await fetchBytes(originalFileUrl(heic));
    expect(file.body.equals(heicBytes)).toBe(true);
    expect(file.res.headers.get("content-disposition")).toMatch(/^attachment; filename="IMG_1234.HEIC"/);
  });

  it("downloads a HEIC as a JPEG named after it", async () => {
    const got = await fetchBytes(downloadUrl(heic, true)!);
    expect(got.res.headers.get("content-type")).toBe("image/jpeg");
    expect(got.res.headers.get("content-disposition")).toMatch(/^attachment; filename="IMG_1234.jpg"/);
  });

  it("downloads an edited photo as a JPEG of the picture as it is now, whatever its name", async () => {
    const got = await fetchBytes(downloadUrl(edited, true)!);
    expect(got.res.headers.get("content-type")).toBe("image/jpeg");
    expect(got.body.subarray(0, 2).toString("hex")).toBe("ffd8");
    expect(got.res.headers.get("content-disposition")).toBe(`attachment; filename="Grandma J_.jpg"; filename*=UTF-8''Grandma%20J%C3%B6.jpg`);
  });

  it("gives no download link to anybody outside the family", () => {
    expect(downloadUrl(heic, false)).toBeNull();
  });

  it("names files sensibly", () => {
    expect(downloadName("IMG_1.heic", "image/jpeg")).toBe("IMG_1.jpg");
    expect(downloadName("scan.tif", "image/tiff")).toBe("scan.tif");
    expect(contentDisposition("inline", 'a"b.jpg')).toBe(`inline; filename="a_b.jpg"; filename*=UTF-8''a%22b.jpg`);
  });
});
