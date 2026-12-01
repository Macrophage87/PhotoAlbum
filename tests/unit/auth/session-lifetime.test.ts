import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>(), ua: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name) } : undefined), set: (name: string, value: string) => void jar.cookies.set(name, value), delete: (name: string) => void jar.cookies.delete(name) }),
  headers: async () => new Headers({ "user-agent": jar.ua }),
}));

import { createSession, readSessionUser } from "@/lib/auth/session";
import { createDeviceToken } from "@/lib/auth/device-token";
import { generateToken, hashToken } from "@/lib/auth/tokens";
import { SESSION_MAX_AGE_MS } from "@/lib/auth/session-cookie";

const DAY = 24 * 60 * 60 * 1000;

describe("a browser session's life", () => {
  let userId: string;
  beforeEach(async () => {
    await resetTestDb();
    jar.cookies.clear();
    userId = (await db.user.create({ data: { email: "pat@example.com" } })).id;
  });

  it("is named after the browser, and signing in again replaces the one this browser had", async () => {
    jar.ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
    await createSession(userId);
    const first = hashToken(jar.cookies.get("session")!);
    const phone = await createDeviceToken(db, userId, "iPhone", first);
    await createSession(userId);
    const second = hashToken(jar.cookies.get("session")!);
    expect((await db.session.findMany()).map((s) => [s.id, s.name])).toEqual([[second, "Safari on an iPhone"]]);
    // The phone that browser connected now points at the browser's new session.
    expect((await db.deviceToken.findUnique({ where: { id: phone.id } }))?.sessionId).toBe(second);
  });

  it("writes when it was last used, and ends a year after sign-in however much it is used", async () => {
    const raw = generateToken();
    jar.cookies.set("session", raw);
    const hourAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await db.session.create({ data: { id: hashToken(raw), userId, expiresAt: new Date(Date.now() + 80 * DAY), lastUsedAt: hourAgo } });
    expect((await readSessionUser())?.id).toBe(userId);
    expect((await db.session.findUniqueOrThrow({ where: { id: hashToken(raw) } })).lastUsedAt.getTime()).toBeGreaterThan(hourAgo.getTime());
    await db.session.update({ where: { id: hashToken(raw) }, data: { createdAt: new Date(Date.now() - SESSION_MAX_AGE_MS - DAY) } });
    expect(await readSessionUser()).toBeNull();
    expect(await db.session.count()).toBe(0);
  });

  it("never slides past a year from sign-in", async () => {
    const raw = generateToken();
    jar.cookies.set("session", raw);
    const createdAt = new Date(Date.now() - SESSION_MAX_AGE_MS + 10 * DAY);
    await db.session.create({ data: { id: hashToken(raw), userId, createdAt, expiresAt: new Date(Date.now() + 5 * DAY) } });
    expect((await readSessionUser())?.id).toBe(userId);
    const row = await db.session.findUniqueOrThrow({ where: { id: hashToken(raw) } });
    expect(row.expiresAt.getTime()).toBe(createdAt.getTime() + SESSION_MAX_AGE_MS);
  });
});
