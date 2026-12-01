import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [] }) }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { createDeviceToken } from "@/lib/auth/device-token";
import { CAST_LINK_MS } from "@/lib/cast/link";
import { castMapData, castMapUrl, thin } from "@/lib/cast/map";
import { CAST_MAP_DATA } from "@/lib/cast/receiver-page";
import { GET as ask } from "@/app/api/v1/album/cast-map/route";
import { GET as data } from "@/app/api/cast/map/route";

const req = (path: string, token?: string) => new Request(`http://album.test${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
const params = (address: string) => new URL(address, "http://album.test").searchParams;

/** A map on the television: the address the app asks for, and what a television, signed in to nothing, gets with it. */
describe("a map for a television", () => {
  let token: string, userId: string, tripId: string;

  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    token = (await createDeviceToken(db, userId, "Pixel")).token;
    tripId = (await db.trip.create({ data: { slug: "coast", title: "Coast", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: userId } })).id;
    await db.trip.create({ data: { slug: "hills", title: "Hills", startDate: new Date("2025-09-10"), endDate: new Date("2025-09-12"), createdById: userId } });
    let i = 0;
    for (const [lat, lng] of [[43.66, -70.25], [43.67, -70.26]] as const) {
      const name = `p${i++}`;
      await db.photo.create({ data: { tripId, uploaderId: userId, originalName: name, mimeType: "image/jpeg", storageKey: name, originalPath: `${name}/o.jpg`, sizeBytes: 1, status: "READY", width: 100, height: 80, tzOffsetMin: -240, takenAt: new Date("2025-08-11T15:00:00Z"), lat, lng } });
    }
  });

  const address = async (query: string) => {
    const res = await ask(req(`/api/v1/album/cast-map${query}`, token));
    expect(res.status).toBe(200);
    return (await res.json()) as { data: string; expiresAt: string };
  };

  it("is a member's to ask for, and only for a map that is there", async () => {
    expect((await ask(req("/api/v1/album/cast-map?trip=coast"))).status).toBe(401);
    expect((await ask(req("/api/v1/album/cast-map?trip=coast&collection=best", token))).status).toBe(400);
    expect((await ask(req("/api/v1/album/cast-map?trip=Not%20a%20slug", token))).status).toBe(400);
    expect((await ask(req("/api/v1/album/cast-map?trip=nowhere", token))).status).toBe(404);
    expect((await ask(req("/api/v1/album/cast-map?collection=nowhere", token))).status).toBe(404);
  });

  it("gives an address the television will fetch, good for an hour", async () => {
    const before = Date.now();
    const body = await address("?trip=coast");
    expect(body.data).toMatch(CAST_MAP_DATA);
    const until = new Date(body.expiresAt).getTime();
    expect(until).toBeGreaterThanOrEqual(before + CAST_LINK_MS - 1000);
    expect(until).toBeLessThanOrEqual(Date.now() + CAST_LINK_MS);
  });

  it("gives the television where the photographs were taken, and nothing that names them", async () => {
    const res = await data(req((await address("?trip=coast")).data));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const body = await res.json();
    expect(body.pins).toHaveLength(2);
    expect(body.pins).toContainEqual([-70.25, 43.66]);
    expect(body.bounds).toHaveLength(4);
    expect(JSON.stringify(body)).not.toMatch(/p0|p1|Pat|coast/);
  });

  it("gives the whole album's map too", async () => {
    const res = await data(req((await address("")).data));
    expect(res.status).toBe(200);
    expect((await res.json()).pins).toHaveLength(2);
  });

  it("opens no other map, for nobody else, and not once its hour is up", async () => {
    const good = (await address("?trip=coast")).data;
    const sp = params(good);
    const altered = (key: string, value: string) => { const q = new URLSearchParams(sp); q.set(key, value); return `/api/cast/map?${q}`; };
    // Another trip, another member, another kind of map, or another signature: refused.
    expect((await data(req(altered("slug", "hills")))).status).toBe(401);
    expect((await data(req(altered("u", (await db.user.create({ data: { email: "sam@example.com" } })).id)))).status).toBe(401);
    expect((await data(req(altered("of", "album")))).status).toBe(401);
    expect((await data(req(altered("cast", `${Date.now() + 1000}.${"A".repeat(43)}`)))).status).toBe(401);
    expect((await data(req("/api/cast/map?of=trip&slug=coast"))).status).toBe(401);
    // A photograph's signed address opens no map.
    expect((await data(req(altered("cast", sp.get("cast")!).replace(/slug=coast/, "slug=p0")))).status).toBe(401);
    // Its hour up.
    const old = await castMapUrl(userId, { kind: "trip", slug: "coast" }, Date.now() - 2 * CAST_LINK_MS);
    expect((await castMapData(params(old))).status).toBe(401);
    expect((await castMapData(sp, Date.now() + CAST_LINK_MS + 1)).status).toBe(401);
  });

  it("stops working when the member is being removed, or the trip is being deleted", async () => {
    const good = (await address("?trip=coast")).data;
    expect((await data(req(good))).status).toBe(200);
    await db.trip.update({ where: { id: tripId }, data: { deletingAt: new Date() } });
    expect((await data(req(good))).status).toBe(401);
    await db.trip.update({ where: { id: tripId }, data: { deletingAt: null } });
    await db.user.update({ where: { id: userId }, data: { removingAt: new Date() } });
    expect((await data(req(good))).status).toBe(401);
  });
});

describe("a route thinned for a television", () => {
  it("keeps its ends and no more points than it is allowed", () => {
    const line = Array.from({ length: 1001 }, (_, i) => [i, i]);
    const out = thin(line, 50);
    expect(out).toHaveLength(50);
    expect(out[0]).toEqual([0, 0]);
    expect(out[49]).toEqual([1000, 1000]);
    expect(thin(line.slice(0, 10), 50)).toHaveLength(10);
  });
});
