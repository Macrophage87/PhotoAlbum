import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [] }) }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { createDeviceToken } from "@/lib/auth/device-token";
import { GET as timeline } from "@/app/api/v1/album/timeline/route";
import { GET as search } from "@/app/api/v1/album/search/route";
import { GET as favourites } from "@/app/api/v1/album/favourites/route";
import { GET as unassigned } from "@/app/api/v1/album/unassigned/route";
import { GET as filters } from "@/app/api/v1/album/filters/route";
import { GET as onThisDay } from "@/app/api/v1/album/on-this-day/route";

const req = (path: string, token?: string) => new Request(`http://album.test${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const ids = async (res: Response) => ((await res.json()).items as { id: string }[]).map((i) => i.id);

/** The app's ways through the whole album: Timeline, Search, Favorites, Photos without a trip, and On this day. */
describe("browsing the whole album from the app", () => {
  let token: string, otherToken: string, userId: string, otherId: string, tripId: string, early: string, late: string, undated: string, loose: string, personId: string;

  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    otherId = (await db.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    token = (await createDeviceToken(db, userId, "Pixel")).token;
    otherToken = (await createDeviceToken(db, otherId, "Galaxy")).token;
    tripId = (await db.trip.create({ data: { slug: "coast", title: "Coast", startDate: new Date("2024-08-10"), endDate: new Date("2025-08-16"), createdById: userId } })).id;
    const goneTrip = (await db.trip.create({ data: { slug: "gone", title: "Gone", startDate: new Date("2025-01-01"), endDate: new Date("2025-01-02"), createdById: userId, deletingAt: new Date() } })).id;
    const mk = async (name: string, extra: Record<string, unknown> = {}) =>
      (await db.photo.create({ data: { tripId, uploaderId: userId, originalName: name, mimeType: "image/jpeg", storageKey: name, originalPath: `${name}/o.jpg`, sizeBytes: 1, status: "READY", width: 100, height: 80, tzOffsetMin: 0, ...extra } })).id;
    early = await mk("early", { takenAt: new Date("2024-08-11T12:00:00Z"), caption: "Low tide at the lighthouse" });
    late = await mk("late", { takenAt: new Date("2025-08-12T12:00:00Z"), caption: "Breakfast", uploaderId: otherId });
    undated = await mk("undated");
    await mk("busy", { status: "PROCESSING", takenAt: new Date("2025-08-11T12:00:00Z") });
    await mk("binned", { takenAt: new Date("2025-08-11T12:00:00Z"), trashedAt: new Date() });
    await mk("on-a-trip-being-deleted", { tripId: goneTrip, takenAt: new Date("2025-01-01T12:00:00Z") });
    loose = await mk("loose", { tripId: null, takenAt: new Date("2023-08-11T12:00:00Z"), caption: "Lighthouse from the ferry" });
    personId = (await db.person.create({ data: { name: "Ada", createdById: userId } })).id;
    await db.face.create({ data: { photoId: late, personId, box: { x: 0, y: 0, w: 1, h: 1 }, confidence: 1, status: "CONFIRMED" } });
  });

  it("is refused without a phone's token", async () => {
    for (const res of [
      await timeline(req("/api/v1/album/timeline")),
      await search(req("/api/v1/album/search?q=tide")),
      await favourites(req("/api/v1/album/favourites")),
      await unassigned(req("/api/v1/album/unassigned")),
      await filters(req("/api/v1/album/filters")),
    ]) expect(res.status).toBe(401);
  });

  it("runs the timeline over every trip, newest first, undated last, finished and not binned", async () => {
    const body = await (await timeline(req("/api/v1/album/timeline", token))).json();
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([late, early, undated]);
    expect(body.items[0]).toMatchObject({ day: "2025-08-12", caption: "Breakfast", page: `/photos/${late}` });
    expect(body).toMatchObject({ total: 3, next: null });
    expect(await ids(await timeline(req("/api/v1/album/timeline?order=oldest", token)))).toEqual([early, late, undated]);
    const second = await (await timeline(req("/api/v1/album/timeline?from=1", token))).json();
    expect(second.items.map((i: { id: string }) => i.id)).toEqual([early, undated]);
  });

  it("narrows the timeline as the website does: words, year, who is in it, who sent it", async () => {
    expect(await ids(await timeline(req("/api/v1/album/timeline?q=lighthouse", token)))).toEqual([early]);
    expect(await ids(await timeline(req("/api/v1/album/timeline?year=2024", token)))).toEqual([early]);
    expect(await ids(await timeline(req(`/api/v1/album/timeline?person=${personId}`, token)))).toEqual([late]);
    expect(await ids(await timeline(req(`/api/v1/album/timeline?uploader=${otherId}`, token)))).toEqual([late]);
    const none = await (await timeline(req("/api/v1/album/timeline?q=nothing-like-this", token))).json();
    expect(none).toMatchObject({ items: [], total: 0, next: null });
  });

  it("searches the whole album, trip or none, with what it matched", async () => {
    const body = await (await search(req("/api/v1/album/search?q=lighthouse", token))).json();
    expect(body.items.map((i: { id: string }) => i.id).sort()).toEqual([early, loose].sort());
    expect(body.items[0].snippet).toContain("[[");
    expect(await ids(await search(req("/api/v1/album/search?q=lighthouse&year=2023", token)))).toEqual([loose]);
    expect(await ids(await search(req(`/api/v1/album/search?q=lighthouse&person=${personId}`, token)))).toEqual([]);
    expect(await (await search(req("/api/v1/album/search?q=", token))).json()).toEqual({ items: [], total: 0, next: null });
  });

  it("lists my favourites and the family's", async () => {
    await db.photoFavorite.create({ data: { userId, photoId: early } });
    await db.photoFavorite.create({ data: { userId: otherId, photoId: late } });
    await db.photoFavorite.create({ data: { userId: otherId, photoId: early } });
    expect(await ids(await favourites(req("/api/v1/album/favourites", token)))).toEqual([early]);
    expect(await ids(await favourites(req("/api/v1/album/favourites", otherToken)))).toEqual([early, late]);
    const family = await (await favourites(req("/api/v1/album/favourites?who=family", token))).json();
    expect(family.who).toBe("family");
    expect(family.items.map((i: { id: string }) => i.id)).toEqual([early, late]);
  });

  it("lists the photos on no trip, a page at a time, and says which are mine to move", async () => {
    const body = await (await unassigned(req("/api/v1/album/unassigned", token))).json();
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([loose]);
    expect(body.items[0]).toMatchObject({ mine: true, caption: "Lighthouse from the ferry" });
    expect(body).toMatchObject({ total: 1, next: null });
    expect((await (await unassigned(req("/api/v1/album/unassigned", otherToken))).json()).items[0].mine).toBe(false);
    expect(await ids(await unassigned(req("/api/v1/album/unassigned?q=breakfast", token)))).toEqual([]);
  });

  it("offers the people, senders and years to narrow by", async () => {
    const body = await (await filters(req("/api/v1/album/filters", token))).json();
    expect(body.years).toEqual([2025, 2024, 2023]);
    expect(body.uploaders.map((u: { name: string }) => u.name).sort()).toEqual(["Pat", "Sam"]);
    expect(body.people).toEqual([{ id: personId, name: "Ada", kind: "HUMAN" }]);
  });

  it("describes On this day's photos as album items too", async () => {
    const body = await (await onThisDay(req("/api/v1/album/on-this-day?date=2026-08-11", token))).json();
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([early, loose]);
    expect(body.items[0]).toMatchObject({ day: "2024-08-11", kind: "PHOTO" });
    expect(body.photos.map((p: { id: string }) => p.id)).toEqual([early, loose]);
  });
});
