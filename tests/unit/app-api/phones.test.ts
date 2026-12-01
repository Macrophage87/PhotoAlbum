import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { createDeviceToken } from "@/lib/auth/device-token";
import { listPhones, signOutPhone } from "@/lib/auth/phones";
import { GET, POST } from "@/app/api/v1/me/phones/route";
import { GET as me } from "@/app/api/v1/me/route";

const req = (path: string, token?: string, body?: unknown) =>
  new Request(`http://album.test${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

/** The app's "Phones signed in" screen: the same list, and the same sign-out, as the account page. */
describe("phones signed in, from the app", () => {
  let userId: string, pixel: { id: string; token: string }, galaxy: { id: string; token: string }, sams: { id: string; token: string };

  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    const otherId = (await db.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    pixel = await createDeviceToken(db, userId, "Pixel");
    galaxy = await createDeviceToken(db, userId, "Galaxy S24");
    sams = await createDeviceToken(db, otherId, "Sam's phone");
  });

  it("is refused without a phone's token", async () => {
    expect((await GET(req("/api/v1/me/phones"))).status).toBe(401);
    expect((await POST(req("/api/v1/me/phones", undefined, { id: pixel.id }))).status).toBe(401);
    expect(await db.deviceToken.count()).toBe(3);
  });

  it("lists only the member's own phones, marking the one asking, and never a token", async () => {
    const body = await (await GET(req("/api/v1/me/phones", galaxy.token))).json();
    expect(body.phones.map((p: { name: string }) => p.name).sort()).toEqual(["Galaxy S24", "Pixel"]);
    expect(body.phones.find((p: { thisPhone: boolean }) => p.thisPhone).name).toBe("Galaxy S24");
    expect(JSON.stringify(body)).not.toContain(galaxy.token);
    expect(JSON.stringify(body)).not.toContain(pixel.token);
    expect(body.phones[0]).toMatchObject({ createdAt: expect.any(String), lastUsedAt: expect.any(String) });
  });

  it("signs another phone out, leaving the one asking signed in", async () => {
    const body = await (await POST(req("/api/v1/me/phones", galaxy.token, { id: pixel.id }))).json();
    expect(body.signedOut).toBe(false);
    expect(body.phones.map((p: { name: string }) => p.name)).toEqual(["Galaxy S24"]);
    expect((await me(req("/api/v1/me", pixel.token))).status).toBe(401);
    expect((await me(req("/api/v1/me", galaxy.token))).status).toBe(200);
  });

  it("signs the phone asking out when that is the one chosen", async () => {
    const body = await (await POST(req("/api/v1/me/phones", pixel.token, { id: pixel.id }))).json();
    expect(body).toEqual({ signedOut: true, phones: [] });
    expect((await me(req("/api/v1/me", pixel.token))).status).toBe(401);
    expect((await GET(req("/api/v1/me/phones", pixel.token))).status).toBe(401);
  });

  it("cannot sign out somebody else's phone", async () => {
    const body = await (await POST(req("/api/v1/me/phones", pixel.token, { id: sams.id }))).json();
    expect(body.signedOut).toBe(false);
    expect((await me(req("/api/v1/me", sams.token))).status).toBe(200);
  });

  it("refuses a request that does not say which phone", async () => {
    expect((await POST(req("/api/v1/me/phones", pixel.token, {}))).status).toBe(400);
    expect(await db.deviceToken.count()).toBe(3);
  });

  it("is what the account page lists and signs out", async () => {
    expect((await listPhones(db, userId)).every((p) => !p.thisPhone)).toBe(true);
    expect(await signOutPhone(db, userId, sams.id)).toBe(false);
    expect(await signOutPhone(db, userId, galaxy.id)).toBe(true);
    expect((await listPhones(db, userId)).map((p) => p.name)).toEqual(["Pixel"]);
  });
});
