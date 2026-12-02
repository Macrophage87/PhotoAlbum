import { beforeEach, describe, expect, it, vi } from "vitest";
import yauzl from "yauzl";
import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { storage } from "@/lib/storage";
import { encodePoints } from "@/lib/tracks/encode";
import { resetTestDb } from "../helpers/reset";

const who = vi.hoisted(() => ({ viewer: null as unknown as Viewer }));
const queued = vi.hoisted(() => [] as { queue: string; data: unknown }[]);
vi.mock("@/lib/auth/viewer", () => ({ getViewer: async () => who.viewer, getApiViewer: async () => who.viewer }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async (queue: string, data: unknown) => { queued.push({ queue, data }); return null; } }));

import { GET as download } from "@/app/api/account/download/route";
import { DATA_FILE, toGpx } from "@/lib/account/export";
import { leaveRequests, removeUploadsOf, requestToLeave, withdrawLeaveRequest } from "@/lib/account/leave";

async function unzip(buf: Buffer): Promise<Map<string, Buffer>> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => yauzl.fromBuffer(buf, { lazyEntries: true }, (err, z) => (err ? reject(err) : resolve(z))));
  const out = new Map<string, Buffer>();
  await new Promise<void>((resolve, reject) => {
    zip.on("error", reject);
    zip.on("end", () => resolve());
    zip.on("entry", (entry: yauzl.Entry) => {
      zip.openReadStream(entry, (err, stream) => {
        if (err) return reject(err);
        const chunks: Buffer[] = [];
        stream.on("data", (c: Buffer) => chunks.push(c));
        stream.on("end", () => { out.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry(); });
      });
    });
    zip.readEntry();
  });
  return out;
}

const run = Date.now().toString(36);

describe("your things, on Your account", () => {
  let me: string, other: string, tripId: string;
  beforeEach(async () => {
    await resetTestDb();
    queued.length = 0;
    me = (await db.user.create({ data: { email: "ada@example.com", name: "Ada" } })).id;
    other = (await db.user.create({ data: { email: "ben@example.com", name: "Ben", role: "ADMIN" } })).id;
    who.viewer = { kind: "user", user: { id: me, email: "ada@example.com", name: "Ada", role: "MEMBER" }, shareTokens: new Map() };
    tripId = (await db.trip.create({ data: { slug: "acadia", title: "Acadia", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: me } })).id;
    const photo = async (uploaderId: string, name: string) => {
      const key = `account-test/${run}-${name}`;
      await storage().putBuffer(`${key}/original.jpg`, Buffer.from(`bytes of ${name}`));
      return db.photo.create({ data: { tripId, uploaderId, originalName: name, mimeType: "image/jpeg", storageKey: key, originalPath: `${key}/original.jpg`, sizeBytes: 1, status: "READY", takenAt: new Date("2025-08-11T12:00:00Z"), lat: 44.3, lng: -68.2, caption: `caption of ${name}` } });
    };
    await photo(me, "mine.jpg");
    await photo(other, "bens.jpg");
    const pts = [0, 1, 2].map((i) => ({ t: Date.parse("2025-08-11T10:00:00Z") + i * 60_000, lat: 44.3 + i * 0.001, lng: -68.2, hr: 140 }));
    const { blob, startTime, endTime } = encodePoints(pts);
    await db.track.create({ data: { tripId, uploaderId: me, source: "GPX", name: "walk.gpx", startTime, endTime, pointCount: 3, minLat: 44.3, maxLat: 44.302, minLng: -68.2, maxLng: -68.2, simplified: [], pointsBlob: new Uint8Array(blob) } });
  });

  it("downloads only my own photos, my routes as GPX, and a data file", async () => {
    const res = await download(new Request("http://album.test/api/account/download"));
    expect(res.headers.get("content-type")).toBe("application/zip");
    const files = await unzip(Buffer.from(await res.arrayBuffer()));
    const names = [...files.keys()];
    expect(names.some((n) => n.startsWith("photos/") && n.endsWith("mine.jpg"))).toBe(true);
    expect(names.some((n) => n.includes("bens"))).toBe(false);
    const gpx = names.find((n) => n.startsWith("routes/") && n.endsWith(".gpx"));
    expect(gpx).toBeDefined();
    expect(files.get(gpx!)!.toString()).toContain("<trkpt");
    const data = JSON.parse(files.get(DATA_FILE)!.toString());
    expect(data.account.email).toBe("ada@example.com");
    expect(data.photos).toHaveLength(1);
    expect(data.photos[0]).toMatchObject({ fileName: "mine.jpg", caption: "caption of mine.jpg", trip: "Acadia" });
    expect(data.trips.map((t: { title: string }) => t.title)).toEqual(["Acadia"]);
    expect(JSON.stringify(data)).not.toContain("ben@example.com");
  });

  it("is refused to anybody not signed in", async () => {
    who.viewer = { kind: "anonymous", user: null, shareTokens: new Map() };
    expect((await download(new Request("http://album.test/api/account/download"))).status).toBe(401);
  });

  it("writes a route as GPX any mapping program reads, names made safe", () => {
    const gpx = toGpx("Walk <home> & back", [{ t: 0, lat: 44.3, lng: -68.2, ele: 10, hr: 120 }]);
    expect(gpx).toContain("<name>Walk &lt;home&gt; &amp; back</name>");
    expect(gpx).toContain('<trkpt lat="44.3" lon="-68.2"><ele>10</ele>');
    expect(gpx).toContain("<gpxtpx:hr>120</gpxtpx:hr>");
  });

  it("asking to leave tells the admins, with what the member chose, and can be taken back", async () => {
    await requestToLeave({ id: me, name: "Ada", email: "ada@example.com" }, "remove");
    const [req] = await leaveRequests();
    expect(req).toMatchObject({ userId: me, keepUploads: false, photos: 1 });
    const note = await db.visitorNote.findFirstOrThrow();
    expect(note.message).toMatch(/REMOVE/);
    expect(note.email).toBe("ada@example.com");
    expect(queued).toContainEqual({ queue: "mail-visitor-note", data: { noteId: note.id, member: true } });
    await withdrawLeaveRequest(me);
    expect(await leaveRequests()).toEqual([]);
  });

  it("removing a leaver's things trashes their photos and deletes their routes, and nobody else's", async () => {
    expect(await removeUploadsOf(me, other)).toEqual({ photos: 1, routes: 1 });
    expect(await db.photo.count({ where: { uploaderId: me, trashedAt: { not: null }, trashReason: "SOMEONE_ASKED" } })).toBe(1);
    expect(await db.photo.count({ where: { uploaderId: other, trashedAt: null } })).toBe(1);
    expect(await db.track.count({ where: { uploaderId: me } })).toBe(0);
  });
});
