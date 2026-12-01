import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { createDeviceToken } from "@/lib/auth/device-token";
import { GET as me } from "@/app/api/v1/me/route";

const req = (token: string) => new Request("http://album.test/api/v1/me", { headers: { authorization: `Bearer ${token}` } });

/** The app names who looks after the album, so "ask an admin" can be "ask Stephen". */
describe("who the app is signed in as, and who looks after the album", () => {
  let token: string;

  beforeEach(async () => {
    await resetTestDb();
    const userId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    token = (await createDeviceToken(db, userId, "Pixel")).token;
  });

  it("says there is nobody to name when the album has no admin", async () => {
    const body = await (await me(req(token))).json();
    expect(body.user.email).toBe("pat@example.com");
    expect(body.admin).toBeNull();
  });

  it("names the longest-standing admin who is not being removed", async () => {
    const leaving = await db.user.create({ data: { email: "old@example.com", name: "Old", role: "ADMIN", createdAt: new Date("2020-01-01") } });
    await db.user.update({ where: { id: leaving.id }, data: { removingAt: new Date() } });
    await db.user.create({ data: { email: "stephen@example.com", name: "Stephen", role: "ADMIN", createdAt: new Date("2021-01-01") } });
    await db.user.create({ data: { email: "new@example.com", name: "New", role: "ADMIN", createdAt: new Date("2022-01-01") } });
    const body = await (await me(req(token))).json();
    expect(body.admin).toEqual({ name: "Stephen", email: "stephen@example.com" });
  });
});
