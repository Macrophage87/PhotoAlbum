import { beforeEach, describe, expect, it, vi } from "vitest";
import yauzl from "yauzl";
import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { storage } from "@/lib/storage";
import { resetTestDb } from "../helpers/reset";

const who = vi.hoisted(() => ({ viewer: null as unknown as Viewer }));
vi.mock("@/lib/auth/viewer", () => ({ getViewer: async () => who.viewer, getApiViewer: async () => who.viewer }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { GET as tripZip } from "@/app/api/trips/[slug]/download/route";
import { GET as collectionZip } from "@/app/api/collections/[slug]/download/route";
import { Readable } from "node:stream";
import { MISSING_NOTE, planEntries, safeFileName, signInToDownload, streamZip, zipTime, type ZipItem } from "@/lib/download/album-zip";
import type { StorageProvider } from "@/lib/storage";

const run = Date.now().toString(36);
const anonymous = (shareTokens = new Map<string, string>()): Viewer => ({ kind: "anonymous", user: null, shareTokens });

const askTrip = (slug: string) => tripZip(new Request(`http://album.test/api/trips/${slug}/download`), { params: Promise.resolve({ slug }) });
const askCollection = (slug: string) => collectionZip(new Request(`http://album.test/api/collections/${slug}/download`), { params: Promise.resolve({ slug }) });

/** Every entry of a zip, with its bytes, read back the way an unzipping program would. */
async function unzip(buf: Buffer): Promise<Map<string, Buffer>> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => yauzl.fromBuffer(buf, { lazyEntries: true }, (err, z) => (err ? reject(err) : resolve(z))));
  const out = new Map<string, Buffer>();
  await new Promise<void>((resolve, reject) => {
    zip.on("error", reject);
    zip.on("end", () => resolve());
    zip.on("entry", (entry: yauzl.Entry) => {
      // Stored as they are: photographs and clips are compressed already.
      expect(entry.compressionMethod).toBe(0);
      zip.openReadStream(entry, (err, stream) => {
        if (err) return reject(err);
        const chunks: Buffer[] = [];
        stream.on("data", (c: Buffer) => chunks.push(c));
        stream.on("error", reject);
        stream.on("end", () => {
          out.set(entry.fileName, Buffer.concat(chunks));
          zip.readEntry();
        });
      });
    });
    zip.readEntry();
  });
  return out;
}

describe("downloading a whole trip or collection", () => {
  let userId: string, tripId: string;
  let n = 0;

  /** An item with a file of its own in storage (unless `noFile`), as the uploader leaves it. */
  async function item(data: { name: string; bytes?: string; takenAt?: string | null; tzOffsetMin?: number; kind?: "PHOTO" | "VIDEO" | "EXTERNAL_VIDEO" | "SCAN"; status?: "READY" | "PENDING"; trashed?: boolean; edited?: string; noFile?: boolean; trip?: string | null }) {
    const key = `zip-test/${run}-${++n}`;
    const store = storage();
    const ext = data.name.split(".").pop();
    if (!data.noFile) await store.putBuffer(`${key}/original.${ext}`, Buffer.from(data.bytes ?? `original of ${data.name}`));
    if (data.edited) await store.putBuffer(`${key}/edited.webp`, Buffer.from(data.edited));
    const photo = await db.photo.create({
      data: {
        tripId: data.trip === undefined ? tripId : data.trip,
        uploaderId: userId,
        originalName: data.name,
        mimeType: "image/jpeg",
        storageKey: key,
        originalPath: `${key}/original.${ext}`,
        sizeBytes: 1,
        kind: data.kind ?? "PHOTO",
        status: data.status ?? "READY",
        takenAt: data.takenAt === null ? null : new Date(data.takenAt ?? "2025-08-11T12:00:00Z"),
        tzOffsetMin: data.tzOffsetMin ?? 60,
        trashedAt: data.trashed ? new Date() : null,
        renditions: { thumb: { key: `${key}/thumb.webp`, w: 1, h: 1 }, medium: { key: `${key}/medium.webp`, w: 1, h: 1 }, ...(data.edited ? { full: { key: `${key}/edited.webp`, w: 1, h: 1 } } : {}) },
        ...(data.edited ? { edits: { rotate: 90 }, editedAt: new Date() } : {}),
      },
    });
    return photo.id;
  }

  beforeEach(async () => {
    await resetTestDb();
    const user = await db.user.create({ data: { email: "gran@example.com", name: "Gran", role: "MEMBER" } });
    userId = user.id;
    tripId = (await db.trip.create({ data: { slug: "coast", title: "Coast: Summer 2025", visibility: "PUBLIC", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: userId } })).id;
    who.viewer = { kind: "user", user: { id: user.id, email: user.email, name: user.name, role: "MEMBER" }, shareTokens: new Map() };
  });

  it("is for members only, even on a public trip or with the trip's link", async () => {
    await item({ name: "IMG_1.JPG" });
    await db.trip.update({ where: { id: tripId }, data: { visibility: "LINK", shareToken: "tok" } });
    who.viewer = anonymous(new Map([[`trip_${tripId}`, "tok"]]));
    expect((await askTrip("coast")).status).toBe(401);
    await db.trip.update({ where: { id: tripId }, data: { visibility: "PUBLIC", shareToken: null } });
    who.viewer = anonymous();
    expect((await askTrip("coast")).status).toBe(401);
    const c = await db.collection.create({ data: { slug: "best", title: "Best", visibility: "PUBLIC", createdById: userId } });
    expect(c.id).toBeTruthy();
    expect((await askCollection("best")).status).toBe(401);
  });

  it("answers a member with nothing for a trip that is not there or is being deleted", async () => {
    expect((await askTrip("nowhere")).status).toBe(404);
    await db.trip.update({ where: { id: tripId }, data: { deletingAt: new Date() } });
    expect((await askTrip("coast")).status).toBe(404);
    expect((await askCollection("nowhere")).status).toBe(404);
  });

  it("gives a member the originals and edited pictures, clips too, named by date, and nothing trashed or unfinished", async () => {
    await item({ name: "IMG_1.JPG", bytes: "EXIF-and-GPS original", takenAt: "2025-08-11T12:00:00Z", tzOffsetMin: 60 });
    await item({ name: "IMG_2.JPG", takenAt: "2025-08-11T13:00:00Z", edited: "the edited picture" });
    await item({ name: "clip.mp4", kind: "VIDEO", bytes: "the clip as filmed", takenAt: "2025-08-11T14:00:00Z" });
    await item({ name: "binned.jpg", trashed: true });
    await item({ name: "still-processing.jpg", status: "PENDING" });
    await item({ name: "youtube", kind: "EXTERNAL_VIDEO", noFile: true });
    await item({ name: "elsewhere.jpg", trip: null });
    await item({ name: "undated.png", takenAt: null });

    const res = await askTrip("coast");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-disposition")).toContain(`filename*=UTF-8''${encodeURIComponent("Coast Summer 2025.zip")}`);
    const files = await unzip(Buffer.from(await res.arrayBuffer()));
    expect([...files.keys()]).toEqual(["2025-08-11 13.00.00 IMG_1.JPG", "2025-08-11 14.00.00 IMG_2 (edited).webp", "2025-08-11 15.00.00 clip.mp4", "undated.png"]);
    expect(files.get("2025-08-11 13.00.00 IMG_1.JPG")!.toString()).toBe("EXIF-and-GPS original");
    expect(files.get("2025-08-11 14.00.00 IMG_2 (edited).webp")!.toString()).toBe("the edited picture");
    expect(files.get("2025-08-11 15.00.00 clip.mp4")!.toString()).toBe("the clip as filmed");
  });

  it("downloads a collection's items, from whatever trip they sit in", async () => {
    const a = await item({ name: "a.jpg" });
    const b = await item({ name: "b.jpg", trip: null });
    await item({ name: "not-in-it.jpg" });
    const c = await db.collection.create({ data: { slug: "best", title: "Best bits", createdById: userId } });
    await db.collectionItem.createMany({ data: [a, b].map((photoId, position) => ({ collectionId: c.id, photoId, position, addedById: userId })) });
    const files = await unzip(Buffer.from(await (await askCollection("best")).arrayBuffer()));
    expect([...files.keys()].sort()).toEqual(["2025-08-11 13.00.00 a.jpg", "2025-08-11 13.00.00 b.jpg"]);
  });

  it("keeps two files of the same name apart, and says which files could not be read", async () => {
    await item({ name: "IMG_0001.JPG", bytes: "first" });
    await item({ name: "img_0001.jpg", bytes: "second" });
    await item({ name: "lost.jpg", noFile: true, takenAt: "2025-08-12T09:00:00Z" });
    const files = await unzip(Buffer.from(await (await askTrip("coast")).arrayBuffer()));
    expect(files.get("2025-08-11 13.00.00 IMG_0001.JPG")!.toString()).toBe("first");
    expect(files.get("2025-08-11 13.00.00 img_0001 (2).jpg")!.toString()).toBe("second");
    expect(files.get(MISSING_NOTE)!.toString()).toContain("2025-08-12 10.00.00 lost.jpg");
    expect(files.has("2025-08-12 10.00.00 lost.jpg")).toBe(false);
  });

  it("stops reading files when whoever is downloading goes away", async () => {
    for (let i = 0; i < 5; i++) await item({ name: `big-${i}.jpg`, bytes: "x".repeat(256 * 1024) });
    const reader = (await askTrip("coast")).body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    // Nothing left waiting: a following download is answered as usual.
    expect((await unzip(Buffer.from(await (await askTrip("coast")).arrayBuffer()))).size).toBe(5);
  });

  it("puts an old scan dated before 1980 in the zip like any other file, named by the day it was taken", async () => {
    await item({ name: "wedding.jpg", bytes: "the scan", takenAt: "1962-06-09T12:00:00Z", tzOffsetMin: 0 });
    await item({ name: "baby.jpg", bytes: "older still", takenAt: "1931-01-01T00:00:00Z", tzOffsetMin: 0 });
    await item({ name: "today.jpg", bytes: "new" });
    const res = await askTrip("coast");
    expect(res.status).toBe(200);
    const files = await unzip(Buffer.from(await res.arrayBuffer()));
    expect([...files.keys()]).toEqual(["1931-01-01 00.00.00 baby.jpg", "1962-06-09 12.00.00 wedding.jpg", "2025-08-11 13.00.00 today.jpg"]);
    expect(files.get("1962-06-09 12.00.00 wedding.jpg")!.toString()).toBe("the scan");
    expect(files.get("1931-01-01 00.00.00 baby.jpg")!.toString()).toBe("older still");
  });

  it("sends somebody who followed the link in a browser, signed out, to sign in and back to the trip or collection", async () => {
    who.viewer = anonymous();
    const browser = { headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8" } };
    const res = await tripZip(new Request("http://album.test/api/trips/coast/download", browser), { params: Promise.resolve({ slug: "coast" }) });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/auth/signin?next=%2Ftrips%2Fcoast");
    expect(await res.text()).toBe("");
    // The same for one that is not there: a visitor is not told which trips exist.
    const none = await tripZip(new Request("http://album.test/api/trips/nowhere/download", browser), { params: Promise.resolve({ slug: "nowhere" }) });
    expect(none.status).toBe(303);
    const c = await collectionZip(new Request("http://album.test/api/collections/best/download", browser), { params: Promise.resolve({ slug: "best" }) });
    expect(c.headers.get("location")).toBe("/auth/signin?next=%2Fcollections%2Fbest");
    // Anything that is not a person's browser is told plainly, as before.
    expect((await askTrip("coast")).status).toBe(401);
    expect((await tripZip(new Request("http://album.test/api/trips/coast/download", { headers: { accept: "application/zip" } }), { params: Promise.resolve({ slug: "coast" }) })).status).toBe(401);
  });

  it("makes an empty zip for a trip with nothing in it yet", async () => {
    const files = await unzip(Buffer.from(await (await askTrip("coast")).arrayBuffer()));
    expect(files.size).toBe(0);
  });
});

describe("names in the zip", () => {
  const base: ZipItem = { id: "x", originalName: "a.jpg", originalPath: "k/original.jpg", edits: null, renditions: null, takenAt: null, tzOffsetMin: null, createdAt: new Date("2025-01-01T00:00:00Z"), trip: null };

  it("never carries a folder or a character a computer refuses", () => {
    expect(safeFileName("../../etc/passwd")).toBe("etc passwd");
    expect(safeFileName('a<b>c:"d|e?*.jpg')).toBe("a b c d e .jpg");
    expect(safeFileName("...")).toBe("item");
    expect(safeFileName("x".repeat(400)).length).toBe(150);
  });

  it("reads the time in the trip's zone when the photo's own offset is not known", () => {
    const [plan] = planEntries([{ ...base, takenAt: new Date("2025-08-11T12:00:00Z"), trip: { timezone: "America/New_York" } }]);
    expect(plan.name).toBe("2025-08-11 08.00.00 a.jpg");
  });

  it("gives a name with no extension the stored file's, and numbers repeats of it too", () => {
    const names = planEntries([{ ...base, originalName: "scan" }, { ...base, id: "y", originalName: "SCAN" }, { ...base, id: "z", originalName: "Scan.jpg" }]).map((p) => p.name);
    expect(names).toEqual(["scan.jpg", "SCAN (2).jpg", "Scan (3).jpg"]);
  });

  it("gives the file as uploaded when the edited copy is not made yet", () => {
    const [plan] = planEntries([{ ...base, edits: { rotate: 90 }, renditions: { medium: { key: "k/medium.webp" } } }]);
    expect(plan).toMatchObject({ key: "k/original.jpg", name: "a.jpg" });
  });

  it("dates a file by when it was taken where a zip can say so, else by when it was added", () => {
    const added = new Date("2025-01-01T00:00:00Z");
    expect(zipTime(new Date("2025-08-11T12:00:00Z"), added)).toEqual(new Date("2025-08-11T12:00:00Z"));
    expect(zipTime(null, added)).toEqual(added);
    expect(zipTime(new Date("1962-06-09T12:00:00Z"), added)).toEqual(added);
    expect(zipTime(new Date("1979-12-31T23:59:59Z"), added)).toEqual(added);
    expect(zipTime(new Date("2200-01-01T00:00:00Z"), added)).toEqual(added);
    expect(zipTime(new Date(NaN), added)).toEqual(added);
    // Neither will do: the earliest day a zip can write.
    expect(zipTime(new Date("1962-06-09T12:00:00Z"), new Date("1970-01-01T00:00:00Z")).getUTCFullYear()).toBe(1980);
    const [plan] = planEntries([{ ...base, takenAt: new Date("1962-06-09T12:00:00Z"), tzOffsetMin: 0 }]);
    expect(plan).toMatchObject({ name: "1962-06-09 12.00.00 a.jpg", mtime: base.createdAt });
  });

  it("answers only a browser's GET with the way to sign in", () => {
    const ask = (method: string, accept?: string) => signInToDownload(new Request("http://album.test/x", { method, headers: accept ? { accept } : {} }), "/trips/a b&c");
    expect(ask("GET", "text/html").headers.get("location")).toBe("/auth/signin?next=%2Ftrips%2Fa%20b%26c");
    expect(ask("GET").status).toBe(401);
    expect(ask("GET", "*/*").status).toBe(401);
    expect(ask("POST", "text/html").status).toBe(401);
  });
});

describe("a zip that cannot be finished", () => {
  const plan = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, key: `k${i}`, name: `f${i}.jpg`, mtime: new Date("2025-08-11T12:00:00Z") }));
  /** A store that says each file is `said` bytes long and then gives `bytes`. */
  const store = (bytes: string, said: number) => ({ getStream: async () => ({ stream: Readable.from([Buffer.from(bytes)]), size: said }) }) as unknown as StorageProvider;
  const drain = (r: Readable) => new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    r.on("data", (c: Buffer) => chunks.push(c));
    r.on("error", reject);
    r.on("end", () => resolve(Buffer.concat(chunks)));
  });

  it("ends the download with an error, not a crash, when a file is not the size the store said", async () => {
    await expect(drain(streamZip(plan(2), store("five!", 9)))).rejects.toThrow(/unexpected number of bytes/);
  });

  it("writes a file whose size the store does not know, rather than failing on a size of nothing", async () => {
    const files = await unzip(await drain(streamZip(plan(2), store("five!", 0))));
    expect([...files.keys()]).toEqual(["f0.jpg", "f1.jpg"]);
    expect(files.get("f1.jpg")!.toString()).toBe("five!");
  });

  it("writes a file given with a date no zip can hold", async () => {
    const old = plan(1).map((e) => ({ ...e, mtime: new Date("1931-01-01T00:00:00Z") }));
    const files = await unzip(await drain(streamZip(old, store("five!", 5))));
    expect(files.get("f0.jpg")!.toString()).toBe("five!");
  });
});
