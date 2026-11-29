import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string; text: string; html?: string; headers?: Record<string, string> }[], failFor: new Set<string>() }));
vi.mock("@/lib/auth/email", () => ({
  sendMail: async (m: { to: string; subject: string; text: string; html?: string; headers?: Record<string, string> }) => {
    if (mail.failFor.has(m.to)) throw new Error("SMTP is down");
    mail.sent.push(m);
  },
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { digestKey, readUnsubscribe, signUnsubscribe, unsubscribeQuery } from "@/lib/digest/token";
import { DIGEST_WINDOW_MS, isEmpty, MOST_PICTURES, sendWeeklyDigests, whatsNew } from "@/lib/digest/digest";
import { POST as unsubscribe } from "@/app/api/digest/unsubscribe/route";
import { GET as myDigest, POST as changeMyDigest } from "@/app/api/v1/me/digest/route";
import { createDeviceToken } from "@/lib/auth/device-token";

const NOW = new Date("2026-11-29T09:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const medium = { medium: { key: "k/m.webp", width: 100, height: 80 } };

let n = 0;
async function photo(data: { uploaderId: string; tripId?: string | null; createdAt?: Date; status?: "READY" | "PENDING"; trashedAt?: Date | null; renditions?: object | null }) {
  const key = `p${++n}`;
  return db.photo.create({
    data: {
      uploaderId: data.uploaderId,
      tripId: data.tripId ?? null,
      originalName: key,
      mimeType: "image/jpeg",
      storageKey: key,
      originalPath: `${key}/o.jpg`,
      sizeBytes: 1,
      status: data.status ?? "READY",
      createdAt: data.createdAt ?? ago(1),
      trashedAt: data.trashedAt ?? null,
      renditions: data.renditions === null ? undefined : (data.renditions ?? medium),
    },
  });
}

async function trip(slug: string, createdById: string, opts: { visibility?: "PRIVATE" | "LINK" | "PUBLIC"; createdAt?: Date } = {}) {
  return db.trip.create({ data: { slug, title: slug[0]!.toUpperCase() + slug.slice(1), startDate: new Date("2026-11-20"), endDate: new Date("2026-11-22"), createdById, visibility: opts.visibility ?? "PRIVATE", createdAt: opts.createdAt ?? ago(2) } });
}

describe("the weekly email's unsubscribe token", () => {
  it("is good for the member it was signed for, and nothing else", async () => {
    const key = await digestKey();
    const t = signUnsubscribe(key, "user1");
    expect(readUnsubscribe(key, "user1", t)).toBe(true);
    expect(readUnsubscribe(key, "user2", t)).toBe(false);
    expect(readUnsubscribe(key, "user1", t.slice(0, -1) + (t.endsWith("A") ? "B" : "A"))).toBe(false);
    expect(readUnsubscribe(key, "user1", "short")).toBe(false);
    expect(readUnsubscribe(key, "user1", undefined)).toBe(false);
    expect(readUnsubscribe(key, null, t)).toBe(false);
    expect(readUnsubscribe(Buffer.alloc(32, 1), "user1", t)).toBe(false);
  });
});

describe("the weekly email", () => {
  let reader: string, maker: string;

  beforeEach(async () => {
    await resetTestDb();
    mail.sent = [];
    mail.failFor = new Set();
    reader = (await db.user.create({ data: { email: "gran@example.com", name: "Gran", weeklyDigest: true } })).id;
    maker = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
  });

  it("is off for a member until they turn it on", async () => {
    expect((await db.user.findUniqueOrThrow({ where: { id: maker } })).weeklyDigest).toBe(false);
  });

  it("finds what the rest of the family added this week, and only that", async () => {
    const coast = await trip("coast", maker);
    const old = await trip("old", maker, { createdAt: ago(30) });
    await photo({ uploaderId: maker, tripId: coast.id });
    await photo({ uploaderId: maker, tripId: coast.id });
    await photo({ uploaderId: maker, tripId: old.id });
    await photo({ uploaderId: maker }); // in no trip
    // None of these count: the reader's own, last month's, one in the trash, one not finished.
    await photo({ uploaderId: reader, tripId: old.id });
    await photo({ uploaderId: maker, tripId: old.id, createdAt: ago(20) });
    await photo({ uploaderId: maker, tripId: old.id, trashedAt: ago(1) });
    await photo({ uploaderId: maker, tripId: old.id, status: "PENDING" });
    await trip("mine", reader);
    const best = await db.collection.create({ data: { slug: "best", title: "Best", createdById: maker, createdAt: ago(40) } });
    const p = await photo({ uploaderId: reader, tripId: old.id, createdAt: ago(40) });
    await db.collectionItem.create({ data: { collectionId: best.id, photoId: p.id, addedById: maker, createdAt: ago(1) } });

    const news = await whatsNew(reader, ago(7), NOW);
    expect(news.trips).toEqual([
      { title: "Coast", isNew: true, photos: 2 },
      { title: "Old", isNew: false, photos: 1 },
    ]);
    expect(news.collections).toEqual([{ title: "Best", isNew: false, photos: 1 }]);
    expect(news.loose).toBe(1);
    expect(isEmpty(news)).toBe(false);
  });

  it("shows only pictures anybody could already see, and counts the rest as the family's", async () => {
    const open = await trip("open", maker, { visibility: "PUBLIC" });
    const shut = await trip("shut", maker);
    const linked = await trip("linked", maker, { visibility: "LINK" });
    const shown = [];
    for (let i = 0; i < MOST_PICTURES + 2; i++) shown.push((await photo({ uploaderId: maker, tripId: open.id })).id);
    const secret = await photo({ uploaderId: maker, tripId: shut.id });
    const byLink = await photo({ uploaderId: maker, tripId: linked.id });
    // In a public collection, though its trip is private: open to everyone on the website, so it may be shown.
    const pub = await db.collection.create({ data: { slug: "pub", title: "Pub", visibility: "PUBLIC", createdById: maker, createdAt: ago(30) } });
    const inPublicCollection = await photo({ uploaderId: maker, tripId: shut.id, createdAt: ago(1) });
    await db.collectionItem.create({ data: { collectionId: pub.id, photoId: inPublicCollection.id, addedById: maker } });

    const news = await whatsNew(reader, ago(7), NOW);
    expect(news.pictures).toHaveLength(MOST_PICTURES);
    const ids = news.pictures.map((x) => x.id);
    for (const id of ids) expect([...shown, inPublicCollection.id]).toContain(id);
    expect(ids).not.toContain(secret.id);
    expect(ids).not.toContain(byLink.id);
    expect(news.hidden).toBe(2);

    await sendWeeklyDigests(NOW);
    expect(mail.sent).toHaveLength(1);
    const { html = "", text } = mail.sent[0]!;
    expect(html).not.toContain(secret.id);
    expect(html).not.toContain(byLink.id);
    expect(text).not.toContain(secret.id);
    for (const id of ids) expect(html).toContain(`/api/photos/${id}/preview?v=`);
    expect(text).toContain("for the family only");
  });

  it("sends only to members who asked, once, and nothing when nothing is new", async () => {
    await db.user.create({ data: { email: "uncle@example.com", weeklyDigest: false } });
    // Nothing new: nothing sent, and nothing marked as sent.
    expect(await sendWeeklyDigests(NOW)).toEqual({ sent: 0, nothingNew: 1, failed: 0 });
    expect(mail.sent).toEqual([]);

    // Only the reader's own upload is new: for them that is nothing.
    const coast = await trip("coast", maker, { createdAt: ago(30) });
    await photo({ uploaderId: reader, tripId: coast.id });
    expect((await sendWeeklyDigests(NOW)).sent).toBe(0);

    await photo({ uploaderId: maker, tripId: coast.id });
    expect((await sendWeeklyDigests(NOW)).sent).toBe(1);
    expect(mail.sent.map((m) => m.to)).toEqual(["gran@example.com"]);
    expect(mail.sent[0]!.text).toContain("Coast: 1 new photo");
    expect((await db.user.findUniqueOrThrow({ where: { id: reader } })).digestSentAt).toEqual(NOW);

    // A retried run the same day sends nobody a second copy.
    expect((await sendWeeklyDigests(new Date(NOW.getTime() + 60_000))).sent).toBe(0);
    expect(mail.sent).toHaveLength(1);

    // A week on, only what came after the last email counts.
    const next = new Date(NOW.getTime() + DIGEST_WINDOW_MS);
    expect(await sendWeeklyDigests(next)).toEqual({ sent: 0, nothingNew: 1, failed: 0 });
    await photo({ uploaderId: maker, tripId: coast.id, createdAt: new Date(NOW.getTime() + DAY) });
    expect((await sendWeeklyDigests(next)).sent).toBe(1);
  });

  it("leaves out a member being removed, and fails the job only when nobody could be sent theirs", async () => {
    await db.user.update({ where: { id: maker }, data: { weeklyDigest: true } });
    await photo({ uploaderId: maker, tripId: (await trip("coast", reader)).id });
    // Pat's own photo is not news to Pat; the trip Gran made is. With nobody reachable, the job fails to be retried.
    mail.failFor = new Set(["gran@example.com", "pat@example.com"]);
    await expect(sendWeeklyDigests(NOW)).rejects.toThrow();
    mail.failFor.clear();
    await db.user.update({ where: { id: reader }, data: { removingAt: NOW, removingById: maker } });
    const r = await sendWeeklyDigests(NOW);
    expect(r.sent).toBe(1);
    expect(mail.sent.map((m) => m.to)).toEqual(["pat@example.com"]);
  });

  it("carries a one-click unsubscribe that turns it off for that member only", async () => {
    await db.user.update({ where: { id: maker }, data: { weeklyDigest: true } });
    await photo({ uploaderId: maker, tripId: (await trip("coast", maker)).id });
    await sendWeeklyDigests(NOW);
    const m = mail.sent[0]!;
    expect(m.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const oneClick = /^<(.+)>$/.exec(m.headers!["List-Unsubscribe"]!)![1]!;
    expect(m.text).toContain(`/unsubscribe?${await unsubscribeQuery(reader)}`);

    // A forged or someone else's token changes nothing.
    const forged = new URL(oneClick);
    forged.searchParams.set("u", maker);
    expect((await unsubscribe(new Request(forged, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } }))).status).toBe(400);
    expect((await db.user.findUniqueOrThrow({ where: { id: maker } })).weeklyDigest).toBe(true);

    const res = await unsubscribe(new Request(oneClick, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } }));
    expect(res.status).toBe(200);
    expect((await db.user.findUniqueOrThrow({ where: { id: reader } })).weeklyDigest).toBe(false);
    expect((await db.user.findUniqueOrThrow({ where: { id: maker } })).weeklyDigest).toBe(true);

    // The page's button is sent back to the page to be told it is done.
    const fd = new FormData();
    fd.set("from", "page");
    const fromPage = await unsubscribe(new Request(oneClick, { method: "POST", body: fd }));
    expect(fromPage.status).toBe(303);
    expect(fromPage.headers.get("location")).toBe("/unsubscribe?done=1");
  });

  it("is turned on and off from the app, by the member only", async () => {
    const token = (await createDeviceToken(db, maker, "Pixel")).token;
    const req = (body?: unknown, auth = true) =>
      new Request("http://album.test/api/v1/me/digest", { method: body === undefined ? "GET" : "POST", headers: { ...(auth ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    expect((await myDigest(req(undefined, false))).status).toBe(401);
    expect((await changeMyDigest(req({ weeklyDigest: true }, false))).status).toBe(401);
    expect(await (await myDigest(req())).json()).toEqual({ weeklyDigest: false });
    expect((await changeMyDigest(req({ weeklyDigest: "yes" }))).status).toBe(400);
    expect(await (await changeMyDigest(req({ weeklyDigest: true }))).json()).toEqual({ weeklyDigest: true });
    expect(await (await myDigest(req())).json()).toEqual({ weeklyDigest: true });
    // The reader's choice is untouched.
    expect((await db.user.findUniqueOrThrow({ where: { id: reader } })).weeklyDigest).toBe(true);
    await changeMyDigest(req({ weeklyDigest: false }));
    expect((await db.user.findUniqueOrThrow({ where: { id: maker } })).weeklyDigest).toBe(false);
  });
});
