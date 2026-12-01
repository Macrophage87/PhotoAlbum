import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";
import { browserName, howLongAgo, listSessions, signOutEverywhere, signOutPhoneAndBrowser, signOutSession } from "@/lib/auth/sessions";
import { createDeviceToken, DEVICE_TOKEN_IDLE_MS, deviceName } from "@/lib/auth/device-token";
import { listPhones } from "@/lib/auth/phones";
import { generateToken, hashToken } from "@/lib/auth/tokens";

const DAY = 24 * 60 * 60 * 1000;

describe("where a member is signed in", () => {
  let pat: string;
  let sam: string;
  const session = (userId: string, extra: { name?: string; lastUsedAt?: Date; expiresAt?: Date } = {}) =>
    db.session.create({ data: { id: hashToken(generateToken()), userId, expiresAt: extra.expiresAt ?? new Date(Date.now() + 30 * DAY), name: extra.name, lastUsedAt: extra.lastUsedAt } });

  beforeEach(async () => {
    await resetTestDb();
    pat = (await db.user.create({ data: { email: "pat@example.com" } })).id;
    sam = (await db.user.create({ data: { email: "sam@example.com" } })).id;
  });

  it("names a browser in plain words, without versions", () => {
    expect(browserName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toBe("Chrome on a Windows computer");
    expect(browserName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toBe("Safari on an iPhone");
    expect(browserName("Mozilla/5.0 (Linux; Android 14; SM-A546U) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36")).toBe("Samsung Internet on an Android phone");
    expect(browserName("Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:132.0) Gecko/20100101 Firefox/132.0")).toBe("Firefox on a Mac");
    expect(browserName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")).toBe("Edge on a Windows computer");
    expect(browserName(null)).toBe("A web browser");
  });

  it("says how long ago in words", () => {
    const now = new Date("2026-12-01T12:00:00Z");
    expect(howLongAgo(now, now)).toBe("today");
    expect(howLongAgo(new Date(now.getTime() - DAY), now)).toBe("yesterday");
    expect(howLongAgo(new Date(now.getTime() - 3 * DAY), now)).toBe("3 days ago");
    expect(howLongAgo(new Date(now.getTime() - 90 * DAY), now)).toBe("3 months ago");
  });

  it("lists a member's own browsers, most recently used first, marks this one, and drops expired ones", async () => {
    const old = await session(pat, { name: "Chrome on a Mac", lastUsedAt: new Date(Date.now() - 5 * DAY) });
    const here = await session(pat, { name: "Safari on an iPhone" });
    await session(pat, { expiresAt: new Date(Date.now() - 1000) });
    await session(sam);
    const listed = await listSessions(db, pat, here.id);
    expect(listed.map((s) => [s.name, s.thisBrowser])).toEqual([["Safari on an iPhone", true], ["Chrome on a Mac", false]]);
    expect(await db.session.count({ where: { userId: pat } })).toBe(2);
    expect(await signOutSession(db, sam, old.id)).toBe(false);
    expect(await signOutSession(db, pat, old.id)).toBe(true);
  });

  it("signs a lost phone out together with the browser that connected it", async () => {
    const phoneBrowser = await session(pat);
    const laptop = await session(pat);
    const phone = await createDeviceToken(db, pat, "Pixel", phoneBrowser.id);
    // Somebody else's id names nothing.
    expect((await signOutPhoneAndBrowser(db, sam, phone.id, true)).phone).toBe(false);
    expect(await signOutPhoneAndBrowser(db, pat, phone.id, true)).toEqual({ phone: true, browsers: 1, everyBrowser: false });
    expect(await db.deviceToken.count()).toBe(0);
    expect((await db.session.findMany({ where: { userId: pat } })).map((s) => s.id)).toEqual([laptop.id]);
  });

  it("signs every other browser out with a lost phone whose own browser it cannot tell, and says so", async () => {
    const here = await session(pat);
    await session(pat);
    await session(pat);
    await session(sam);
    // Connected before the browser was recorded.
    const old = await createDeviceToken(db, pat, "Pixel");
    expect(await signOutPhoneAndBrowser(db, pat, old.id, true, here.id)).toEqual({ phone: true, browsers: 2, everyBrowser: true });
    expect((await db.session.findMany({ where: { userId: pat } })).map((s) => s.id)).toEqual([here.id]);
    expect(await db.session.count({ where: { userId: sam } })).toBe(1);

    // Its browser has signed in afresh since, so the one recorded is gone.
    const gone = await session(pat);
    await session(pat);
    const stale = await createDeviceToken(db, pat, "Moto", gone.id);
    await db.session.delete({ where: { id: gone.id } });
    expect(await signOutPhoneAndBrowser(db, pat, stale.id, true, here.id)).toEqual({ phone: true, browsers: 1, everyBrowser: true });
    expect((await db.session.findMany({ where: { userId: pat } })).map((s) => s.id)).toEqual([here.id]);
  });

  it("signs the app alone out when not asked for the browser", async () => {
    const phoneBrowser = await session(pat);
    const phone = await createDeviceToken(db, pat, "Pixel", phoneBrowser.id);
    expect(await signOutPhoneAndBrowser(db, pat, phone.id, false)).toEqual({ phone: true, browsers: 0, everyBrowser: false });
    expect(await db.session.count({ where: { userId: pat } })).toBe(1);
  });

  it("signs a member out everywhere but the browser asking, and leaves everybody else alone", async () => {
    const here = await session(pat);
    await session(pat);
    await createDeviceToken(db, pat, "Pixel");
    await db.magicLinkToken.create({ data: { email: "pat@example.com", tokenHash: "x", expiresAt: new Date(Date.now() + 60_000) } });
    await session(sam);
    await createDeviceToken(db, sam, "Moto");
    expect(await signOutEverywhere(db, pat, here.id)).toEqual({ browsers: 1, phones: 1 });
    expect((await db.session.findMany({ where: { userId: pat } })).map((s) => s.id)).toEqual([here.id]);
    expect(await db.magicLinkToken.count()).toBe(0);
    expect(await db.session.count({ where: { userId: sam } })).toBe(1);
    expect(await db.deviceToken.count({ where: { userId: sam } })).toBe(1);
    // The admin, for somebody else: nothing kept.
    expect(await signOutEverywhere(db, pat)).toEqual({ browsers: 1, phones: 0 });
  });

  it("clears phones unused for so long their token no longer works", async () => {
    const { id } = await createDeviceToken(db, pat, "Old phone");
    await db.deviceToken.update({ where: { id }, data: { lastUsedAt: new Date(Date.now() - DEVICE_TOKEN_IDLE_MS - DAY) } });
    await createDeviceToken(db, pat, "New phone");
    expect((await listPhones(db, pat)).map((p) => p.name)).toEqual(["New phone"]);
    expect(await db.deviceToken.count()).toBe(1);
  });

  it("keeps a phone's name to plain letters and digits", () => {
    expect(deviceName("Grandma's Pixel 8a")).toBe("Grandma's Pixel 8a");
    expect(deviceName("Pixel <b>URGENT</b> call 555-0100 now!")).toBe("Pixel b URGENT b call 555-0100 now");
    expect(deviceName("Samsung Galaxy A54 (Jo)")).toBe("Samsung Galaxy A54 (Jo)");
  });
});
