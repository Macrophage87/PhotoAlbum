import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const boss = vi.hoisted(() => ({ sent: [] as unknown[], jobs: new Map<string, { state: string; data: unknown; output: unknown }>() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({
  enqueue: async (_q: string, data: unknown) => {
    boss.sent.push(data);
    const id = `00000000-0000-4000-8000-${String(boss.sent.length).padStart(12, "0")}`;
    boss.jobs.set(id, { state: "created", data, output: null });
    return id;
  },
  getBoss: async () => ({ getJobById: async (_q: string, id: string) => boss.jobs.get(id) ?? null }),
}));

import { createDeviceToken } from "@/lib/auth/device-token";
import { GET, POST } from "@/app/api/v1/activities/[id]/route";
import { POST as remove } from "@/app/api/v1/activities/[id]/delete/route";
import { POST as importTrack } from "@/app/api/v1/tracks/import/route";
import { GET as importStatus } from "@/app/api/v1/tracks/import/[jobId]/route";
import { thinLine } from "@/lib/app-api/activity";

const req = (path: string, token?: string, body?: unknown) =>
  new Request(`http://album.test${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const jobCtx = (jobId: string) => ({ params: Promise.resolve({ jobId }) });

const GPX = `<?xml version="1.0"?><gpx version="1.1" creator="t" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Walk</name><trkseg><trkpt lat="44.3" lon="-68.2"><time>2025-08-11T10:00:00Z</time></trkpt><trkpt lat="44.31" lon="-68.21"><time>2025-08-11T10:30:00Z</time></trkpt></trkseg></trk></gpx>`;
const sendTrack = (tripId: string, token?: string) =>
  importTrack(new Request("http://album.test/api/v1/tracks/import", { method: "POST", body: GPX, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "x-file-name": "walk.gpx", "x-trip-id": tripId } }));

/** The app's activity page: an activity's figures, photos and route, and its editing, deleting and importing. */
describe("activities from the app", () => {
  let token: string, otherToken: string, adminToken: string, makerId: string, otherId: string, tripId: string, activityId: string, trackId: string, onIt: string, later: string;

  beforeEach(async () => {
    await resetTestDb();
    boss.sent = [];
    boss.jobs.clear();
    makerId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    otherId = (await db.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    const adminId = (await db.user.create({ data: { email: "root@example.com", name: "Root", role: "ADMIN" } })).id;
    token = (await createDeviceToken(db, makerId, "Pixel")).token;
    otherToken = (await createDeviceToken(db, otherId, "Galaxy")).token;
    adminToken = (await createDeviceToken(db, adminId, "Tablet")).token;
    // A trip on New York's clock: 12:00 UTC is 08:00 there.
    tripId = (await db.trip.create({ data: { slug: "coast", title: "Coast", timezone: "America/New_York", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: makerId } })).id;
    const start = new Date("2025-08-11T12:00:00Z");
    trackId = (await db.track.create({ data: { tripId, uploaderId: makerId, source: "GPX", name: "walk", startTime: start, endTime: new Date("2025-08-11T15:00:00Z"), pointCount: 3, minLat: 44.3, maxLat: 44.32, minLng: -68.22, maxLng: -68.2, simplified: [[44.3, -68.2], [44.31, -68.21], [44.32, -68.22]], pointsBlob: new Uint8Array() } })).id;
    await db.trackStats.create({ data: { trackId, distanceM: 8046.72, movingTimeS: 7200, elapsedTimeS: 10800, elevGainM: 300, avgSpeedMs: 1.2, avgHr: 120 } });
    activityId = (await db.activity.create({ data: { tripId, title: "Walk", type: "HIKE", startTime: start, endTime: new Date("2025-08-11T15:00:00Z"), trackId, description: "Up the hill." } })).id;
    const photo = (takenAt: string, by = makerId) => db.photo.create({ data: { tripId, uploaderId: by, originalName: takenAt, mimeType: "image/jpeg", storageKey: takenAt, originalPath: `${takenAt}/o.jpg`, sizeBytes: 1, status: "READY", width: 100, height: 80, takenAt: new Date(takenAt) } });
    onIt = (await photo("2025-08-11T13:00:00Z")).id;
    await db.photo.update({ where: { id: onIt }, data: { activityId } });
    later = (await photo("2025-08-11T17:00:00Z", otherId)).id;
  });

  it("is refused without a phone's token", async () => {
    expect((await GET(req(`/api/v1/activities/${activityId}`), ctx(activityId))).status).toBe(401);
    expect((await POST(req(`/api/v1/activities/${activityId}`, undefined, { title: "X" }), ctx(activityId))).status).toBe(401);
    expect((await remove(req(`/api/v1/activities/${activityId}/delete`, undefined, {}), ctx(activityId))).status).toBe(401);
    expect((await sendTrack(tripId)).status).toBe(401);
    expect((await importStatus(req("/api/v1/tracks/import/x"), jobCtx("x"))).status).toBe(401);
    expect(await db.activity.count()).toBe(1);
    expect(boss.sent).toEqual([]);
  });

  it("shows the figures as the website words them, the route, the description and the photos", async () => {
    const res = await GET(req(`/api/v1/activities/${activityId}`, token), ctx(activityId));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.activity).toMatchObject({ title: "Walk", type: "HIKE", label: "Hike", start: "2025-08-11T08:00", end: "2025-08-11T11:00", description: "Up the hill.", page: `/trips/coast/activities/${activityId}` });
    expect(body.trip).toMatchObject({ id: tripId, slug: "coast" });
    expect(body.stats).toEqual(expect.arrayContaining([{ label: "Distance", value: "5.00 mi" }, { label: "Moving time", value: "2h 00m" }, { label: "Avg pace", value: expect.any(String) }, { label: "Avg heart rate", value: "120 bpm" }, { label: "Elapsed time", value: "3h 00m" }]));
    expect(body.track.line).toEqual([[44.3, -68.2], [44.31, -68.21], [44.32, -68.22]]);
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([onIt]);
    expect(body.items[0]).toMatchObject({ mine: true, thumb: expect.stringContaining(onIt) });
    expect(body.canEdit).toBe(true);
    expect(body.members.map((m: { label: string }) => m.label)).toEqual(["Pat", "Root", "Sam"]);
    expect((await GET(req("/api/v1/activities/nowhere", token), ctx("nowhere"))).status).toBe(404);
  });

  it("lets any member read it, but only the trip's maker or an admin is offered its editing", async () => {
    const body = await (await GET(req(`/api/v1/activities/${activityId}`, otherToken), ctx(activityId))).json();
    expect(body.canEdit).toBe(false);
    expect(body.members).toEqual([]);
    expect((await (await GET(req(`/api/v1/activities/${activityId}`, adminToken), ctx(activityId))).json()).canEdit).toBe(true);
  });

  it("finds nothing of a trip being deleted", async () => {
    await db.trip.update({ where: { id: tripId }, data: { deletingAt: new Date() } });
    expect((await GET(req(`/api/v1/activities/${activityId}`, token), ctx(activityId))).status).toBe(404);
    expect((await POST(req(`/api/v1/activities/${activityId}`, token, { title: "X", type: "HIKE", start: "2025-08-11T08:00", end: "2025-08-11T11:00" }), ctx(activityId))).status).toBe(404);
  });

  it("refuses a change from a member who did not make the trip, changing nothing", async () => {
    const res = await POST(req(`/api/v1/activities/${activityId}`, otherToken, { title: "Mine now", type: "RUN", start: "2025-08-11T08:00", end: "2025-08-11T14:00" }), ctx(activityId));
    expect(res.status).toBe(403);
    expect((await db.activity.findUniqueOrThrow({ where: { id: activityId } })).title).toBe("Walk");
  });

  it("refuses times that end before they start, with the website's words", async () => {
    const res = await POST(req(`/api/v1/activities/${activityId}`, token, { title: "Walk", type: "HIKE", start: "2025-08-11T08:00", end: "2025-08-11T07:00" }), ctx(activityId));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("End must be after the start");
    expect((await POST(req(`/api/v1/activities/${activityId}`, token, { title: "Walk", type: "FLYING", start: "2025-08-11T08:00", end: "2025-08-11T09:00" }), ctx(activityId))).status).toBe(400);
  });

  it("saves a change, keeps a time sent back as shown to the second, and files again what the new hours hold", async () => {
    await db.activity.update({ where: { id: activityId }, data: { startTime: new Date("2025-08-11T12:00:37Z") } });
    const res = await POST(req(`/api/v1/activities/${activityId}`, token, { title: "Long walk", type: "RUN", start: "2025-08-11T08:00", end: "2025-08-11T14:00", description: "  All day.  " }), ctx(activityId));
    expect(res.status).toBe(200);
    const after = await db.activity.findUniqueOrThrow({ where: { id: activityId } });
    expect(after).toMatchObject({ title: "Long walk", type: "RUN", description: "All day.", startTime: new Date("2025-08-11T12:00:37Z"), endTime: new Date("2025-08-11T18:00:00Z") });
    // Somebody else's photograph taken in the longer hours now sits on it, as the website's save would do.
    expect((await db.photo.findUniqueOrThrow({ where: { id: later } })).activityId).toBe(activityId);
    expect((await res.json()).activity.title).toBe("Long walk");
  });

  it("names who was there, leaving out anybody who is not a member, and leaves the list alone when not sent", async () => {
    await POST(req(`/api/v1/activities/${activityId}`, token, { title: "Walk", type: "HIKE", start: "2025-08-11T08:00", end: "2025-08-11T14:00", participants: [makerId, "nobody"] }), ctx(activityId));
    const named = await db.activity.findUniqueOrThrow({ where: { id: activityId }, include: { participants: { select: { id: true } } } });
    expect(named.participants.map((p) => p.id)).toEqual([makerId]);
    // Only Pat was there, so Sam's photograph from those hours is not put on it.
    expect((await db.photo.findUniqueOrThrow({ where: { id: later } })).activityId).toBeNull();
    await POST(req(`/api/v1/activities/${activityId}`, token, { title: "Walk again", type: "HIKE", start: "2025-08-11T08:00", end: "2025-08-11T14:00" }), ctx(activityId));
    expect((await db.activity.findUniqueOrThrow({ where: { id: activityId }, include: { participants: true } })).participants).toHaveLength(1);
    expect((await POST(req(`/api/v1/activities/${activityId}`, token, { title: "Walk", type: "HIKE", start: "2025-08-11T08:00", end: "2025-08-11T14:00", participants: "Pat" }), ctx(activityId))).status).toBe(400);
  });

  it("refuses a delete from a member who did not make the trip", async () => {
    expect((await remove(req(`/api/v1/activities/${activityId}/delete`, otherToken, { deleteTrack: true }), ctx(activityId))).status).toBe(403);
    expect(await db.activity.count()).toBe(1);
    expect(await db.track.count()).toBe(1);
  });

  it("deletes the activity and keeps its photos on the trip, and its track unless asked", async () => {
    const res = await remove(req(`/api/v1/activities/${activityId}/delete`, token, {}), ctx(activityId));
    expect(res.status).toBe(200);
    expect(await db.activity.count()).toBe(0);
    expect(await db.track.count()).toBe(1);
    expect(await db.photo.findUniqueOrThrow({ where: { id: onIt } })).toMatchObject({ tripId, activityId: null });
    expect((await remove(req(`/api/v1/activities/${activityId}/delete`, token, {}), ctx(activityId))).status).toBe(404);
  });

  it("takes its track too when asked", async () => {
    expect((await remove(req(`/api/v1/activities/${activityId}/delete`, adminToken, { deleteTrack: true }), ctx(activityId))).status).toBe(200);
    expect(await db.track.count()).toBe(0);
    expect(await db.photo.count()).toBe(2);
  });

  it("imports a track file only for the trip's maker, and tells only the importer how it went", async () => {
    const refused = await sendTrack(tripId, otherToken);
    expect(refused.status).toBe(403);
    expect(boss.sent).toEqual([]);
    const res = await sendTrack(tripId, token);
    expect(res.status).toBe(200);
    const { jobId } = await res.json();
    expect(boss.sent).toEqual([expect.objectContaining({ tripId, userId: makerId, originalName: "walk.gpx" })]);
    boss.jobs.get(jobId)!.state = "completed";
    boss.jobs.get(jobId)!.output = { kind: "gpx", tracks: [], skipped: [], pointsRead: 2 };
    const status = await importStatus(req(`/api/v1/tracks/import/${jobId}`, token), jobCtx(jobId));
    expect(await status.json()).toEqual({ state: "completed", summary: { kind: "gpx", tracks: [], skipped: [], pointsRead: 2 }, error: null });
    expect((await importStatus(req(`/api/v1/tracks/import/${jobId}`, otherToken), jobCtx(jobId))).status).toBe(404);
    expect((await importStatus(req("/api/v1/tracks/import/not-a-job", token), jobCtx("not-a-job"))).status).toBe(404);
  });

  it("shows only finished photos that are out of the trash", async () => {
    const extra = (name: string, data: Record<string, unknown>) =>
      db.photo.create({ data: { tripId, activityId, uploaderId: makerId, originalName: name, mimeType: "image/jpeg", storageKey: name, originalPath: `${name}/o.jpg`, sizeBytes: 1, status: "READY", width: 100, height: 80, takenAt: new Date("2025-08-11T13:30:00Z"), ...data } });
    const binned = (await extra("binned", { trashedAt: new Date() })).id;
    const busy = (await extra("busy", { status: "PROCESSING" })).id;
    const waiting = (await extra("waiting", { status: "PENDING" })).id;
    const broken = (await extra("broken", { status: "FAILED" })).id;
    const body = await (await GET(req(`/api/v1/activities/${activityId}`, token), ctx(activityId))).json();
    const shown = body.items.map((i: { id: string }) => i.id);
    expect(shown).toEqual([onIt]);
    for (const id of [binned, busy, waiting, broken, later]) expect(shown).not.toContain(id);
  });

  it("takes no route file for a trip that is being deleted, or one that is not there", async () => {
    await db.trip.update({ where: { id: tripId }, data: { deletingAt: new Date() } });
    for (const who of [token, adminToken]) {
      const res = await sendTrack(tripId, who);
      expect(res.status).toBe(404);
      expect((await res.json()).error).toBe("Trip not found");
    }
    expect((await sendTrack("no-such-trip", token)).status).toBe(404);
    expect(boss.sent).toEqual([]);
  });

  it("refuses a route file sent without its name or its trip", async () => {
    const send = (headers: Record<string, string>) => importTrack(new Request("http://album.test/api/v1/tracks/import", { method: "POST", body: GPX, headers: { authorization: `Bearer ${token}`, ...headers } }));
    expect((await send({ "x-trip-id": tripId })).status).toBe(400);
    expect((await send({ "x-trip-id": tripId, "x-file-name": "" })).status).toBe(400);
    expect((await send({ "x-file-name": "walk.gpx" })).status).toBe(400);
    expect((await send({ "x-file-name": "walk.gpx", "x-trip-id": tripId, "x-source-hint": "strava" })).status).toBe(400);
    expect(boss.sent).toEqual([]);
  });

  it("lets an admin ask how another member's import went, and import into a trip they did not make", async () => {
    const { jobId } = await (await sendTrack(tripId, token)).json();
    boss.jobs.get(jobId)!.state = "failed";
    boss.jobs.get(jobId)!.output = { message: "No points in this file" };
    const asAdmin = await importStatus(req(`/api/v1/tracks/import/${jobId}`, adminToken), jobCtx(jobId));
    expect(asAdmin.status).toBe(200);
    expect(await asAdmin.json()).toMatchObject({ state: "failed", summary: null });
    expect((await importStatus(req(`/api/v1/tracks/import/${jobId}`, otherToken), jobCtx(jobId))).status).toBe(404);
    expect((await sendTrack(tripId, adminToken)).status).toBe(200);
    expect(boss.sent).toHaveLength(2);
  });
});

describe("thinLine", () => {
  it("keeps a short line as it is, and a long one to the most allowed with both ends", () => {
    expect(thinLine([1, 2, 3], 5)).toEqual([1, 2, 3]);
    const long = Array.from({ length: 1001 }, (_, i) => i);
    const thin = thinLine(long, 11);
    expect(thin).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
  });
});
