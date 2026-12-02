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
import { DIGEST_LONGEST_WINDOW_MS, DIGEST_WINDOW_MS, digestEmail, digestLines, digestTimeZone, isEmpty, MOST_PICTURES, sendWeeklyDigests, whatsNew, type WhatsNew } from "@/lib/digest/digest";
import { POST as unsubscribe } from "@/app/api/digest/unsubscribe/route";
import { GET as myDigest, POST as changeMyDigest } from "@/app/api/v1/me/digest/route";
import { createDeviceToken } from "@/lib/auth/device-token";

const NOW = new Date("2026-11-29T09:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const medium = { medium: { key: "k/m.webp", width: 100, height: 80 } };

let n = 0;
async function photo(data: { uploaderId: string; tripId?: string | null; createdAt?: Date; status?: "READY" | "PENDING"; trashedAt?: Date | null; renditions?: object | null; kind?: "PHOTO" | "VIDEO" | "EXTERNAL_VIDEO" }) {
  const key = `p${++n}`;
  return db.photo.create({
    data: {
      uploaderId: data.uploaderId,
      kind: data.kind ?? "PHOTO",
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

async function trip(slug: string, createdById: string, opts: { visibility?: "PRIVATE" | "LINK" | "PUBLIC"; createdAt?: Date; title?: string; deletingAt?: Date } = {}) {
  return db.trip.create({ data: { slug, deletingAt: opts.deletingAt, title: opts.title ?? slug[0]!.toUpperCase() + slug.slice(1), startDate: new Date("2026-11-20"), endDate: new Date("2026-11-22"), createdById, visibility: opts.visibility ?? "PRIVATE", createdAt: opts.createdAt ?? ago(2) } });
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
    const coast = await trip("coast", maker, { visibility: "PUBLIC" });
    const old = await trip("old", maker, { createdAt: ago(30), visibility: "PUBLIC" });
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
    const best = await db.collection.create({ data: { slug: "best", title: "Best", visibility: "PUBLIC", createdById: maker, createdAt: ago(40) } });
    const p = await photo({ uploaderId: reader, tripId: old.id, createdAt: ago(40) });
    await db.collectionItem.create({ data: { collectionId: best.id, photoId: p.id, addedById: maker, createdAt: ago(1) } });

    const news = await whatsNew(reader, ago(7), NOW);
    expect(news.trips).toEqual([
      { title: "Coast", isNew: true, photos: 2 },
      { title: "Old", isNew: false, photos: 1 },
    ]);
    expect(news.collections).toEqual([{ title: "Best", isNew: false, photos: 1 }]);
    expect(news.loose).toBe(1);
    expect(news.familyOnly).toEqual({ photos: 0, newTrips: 0, newCollections: 0 });
    expect(isEmpty(news)).toBe(false);
  });

  it("never names a trip or a collection that is private or shared by a link: it only counts what is new in them", async () => {
    const open = await trip("open", maker, { visibility: "PUBLIC", title: "Seaside week" });
    const shut = await trip("shut", maker, { title: "Mum's operation" });
    const linked = await trip("linked", maker, { visibility: "LINK", title: "Surprise party plans", createdAt: ago(30) });
    await trip("empty", maker, { title: "House sale" });
    await photo({ uploaderId: maker, tripId: open.id });
    for (let i = 0; i < 3; i++) await photo({ uploaderId: maker, tripId: shut.id });
    await photo({ uploaderId: maker, tripId: linked.id });
    const older = await photo({ uploaderId: reader, tripId: open.id, createdAt: ago(40) });
    const quiet = await db.collection.create({ data: { slug: "quiet", title: "Hospital photos", createdById: maker, createdAt: ago(1) } });
    const byLink = await db.collection.create({ data: { slug: "bylink", title: "For the solicitor", visibility: "LINK", shareToken: "t", createdById: maker, createdAt: ago(40) } });
    const pub = await db.collection.create({ data: { slug: "pub", title: "Best of the year", visibility: "PUBLIC", createdById: maker, createdAt: ago(40) } });
    for (const c of [quiet, byLink, pub]) await db.collectionItem.create({ data: { collectionId: c.id, photoId: older.id, addedById: maker, createdAt: ago(1) } });

    const news = await whatsNew(reader, ago(7), NOW);
    expect(news.trips).toEqual([{ title: "Seaside week", isNew: true, photos: 1 }]);
    expect(news.collections).toEqual([{ title: "Best of the year", isNew: false, photos: 1 }]);
    // Three on the private trip, one on the linked one, and one more that was added to both of the collections that
    // are not public: it is one photo, so it is counted once.
    expect(news.familyOnly).toEqual({ photos: 5, newTrips: 2, newCollections: 1 });
    expect(digestLines(news)).toEqual([
      "A new trip: Seaside week, with 1 new photo",
      "Best of the year: 1 photo added",
      "2 new family-only trips",
      "A new family-only collection",
      "5 new photos in family-only trips and collections",
    ]);

    await sendWeeklyDigests(NOW);
    expect(mail.sent).toHaveLength(1);
    const m = mail.sent[0]!;
    for (const secret of ["operation", "Surprise", "House sale", "Hospital", "solicitor"]) {
      expect(m.text, secret).not.toContain(secret);
      expect(m.html, secret).not.toContain(secret);
      expect(m.subject, secret).not.toContain(secret);
    }
    expect(m.text).toContain("- 5 new photos in family-only trips and collections");
    expect(m.html).toContain("<li>5 new photos in family-only trips and collections</li>");
    expect(m.text).toContain("Seaside week");
  });

  it("counts a photo once when it is on a private trip and was also put in a private collection", async () => {
    const shut = await trip("shut", maker, { createdAt: ago(30) });
    const both = await photo({ uploaderId: maker, tripId: shut.id });
    await photo({ uploaderId: maker, tripId: shut.id });
    const quiet = await db.collection.create({ data: { slug: "quiet", title: "Quiet", createdById: maker, createdAt: ago(30) } });
    const linked = await db.collection.create({ data: { slug: "linked", title: "Linked", visibility: "LINK", shareToken: "t", createdById: maker, createdAt: ago(30) } });
    for (const c of [quiet, linked]) await db.collectionItem.create({ data: { collectionId: c.id, photoId: both.id, addedById: maker, createdAt: ago(1) } });
    // An older photo newly put in the collection is new there, and is one more.
    const older = await photo({ uploaderId: maker, createdAt: ago(40) });
    await db.collectionItem.create({ data: { collectionId: quiet.id, photoId: older.id, addedById: maker, createdAt: ago(1) } });

    const news = await whatsNew(reader, ago(7), NOW);
    expect(news.familyOnly).toEqual({ photos: 3, newTrips: 0, newCollections: 0 });
    expect(digestLines(news)).toEqual(["3 new photos in family-only trips and collections"]);
  });

  it("still writes to a member when everything new is family-only, and says it in the singular", async () => {
    const shut = await trip("shut", maker, { title: "Mum's operation", createdAt: ago(30) });
    await photo({ uploaderId: maker, tripId: shut.id });
    const news = await whatsNew(reader, ago(7), NOW);
    expect(isEmpty(news)).toBe(false);
    expect(digestLines(news)).toEqual(["1 new photo in family-only trips and collections"]);
    expect((await sendWeeklyDigests(NOW)).sent).toBe(1);
    expect(mail.sent[0]!.text).not.toContain("operation");
  });

  it("leaves out a trip that is being deleted, by name and by count", async () => {
    const going = await trip("going", maker, { visibility: "PUBLIC", title: "Going away", deletingAt: ago(0) });
    const goingQuietly = await trip("going-quietly", maker, { title: "Going quietly", deletingAt: ago(0) });
    await photo({ uploaderId: maker, tripId: going.id });
    await photo({ uploaderId: maker, tripId: goingQuietly.id });
    const news = await whatsNew(reader, ago(7), NOW);
    expect(news.trips).toEqual([]);
    expect(news.familyOnly).toEqual({ photos: 0, newTrips: 0, newCollections: 0 });
    expect(news.pictures).toEqual([]);
    expect(digestLines(news).join("\n")).not.toMatch(/Going/);
  });

  it("writes a title with HTML in it as plain words", async () => {
    await photo({ uploaderId: maker, tripId: (await trip("tom", maker, { visibility: "PUBLIC", title: `Tom & <b>"Jerry"</b>'s` })).id });
    await sendWeeklyDigests(NOW);
    const m = mail.sent[0]!;
    expect(m.html).toContain("Tom &amp; &lt;b&gt;&quot;Jerry&quot;&lt;/b&gt;&#39;s");
    expect(m.html).not.toContain("<b>");
    // The plain-text copy has it as typed.
    expect(m.text).toContain(`Tom & <b>"Jerry"</b>'s`);
  });

  it("cuts a long list short and says how many more there are, keeping the counted lines", async () => {
    const place = (i: number) => ({ title: `Trip ${String(i).padStart(2, "0")}`, isNew: false, photos: 20 - i });
    const news: WhatsNew = { trips: Array.from({ length: 12 }, (_, i) => place(i + 1)), collections: [], familyOnly: { photos: 4, newTrips: 0, newCollections: 0 }, loose: 2, pictures: [], hidden: 0 };
    const lines = digestLines(news);
    expect(lines).toHaveLength(8);
    expect(lines.slice(0, 5)).toEqual(["Trip 01: 19 new photos", "Trip 02: 18 new photos", "Trip 03: 17 new photos", "Trip 04: 16 new photos", "Trip 05: 15 new photos"]);
    expect(lines.slice(5)).toEqual(["4 new photos in family-only trips and collections", "2 new photos not in any trip yet", "And 7 more"]);
    // Eight fit as they are.
    const eight: WhatsNew = { ...news, trips: news.trips.slice(0, 8), familyOnly: { photos: 0, newTrips: 0, newCollections: 0 }, loose: 0 };
    expect(digestLines(eight)).toHaveLength(8);
    expect(digestLines(eight).at(-1)).toBe("Trip 08: 12 new photos");
    const nine: WhatsNew = { ...eight, trips: news.trips.slice(0, 9) };
    expect(digestLines(nine).at(-1)).toBe("And 2 more");
    expect(digestLines(nine)).toHaveLength(8);
  });

  it("shows no picture it could not fetch: not a video kept on YouTube, nor a photo with no medium copy", async () => {
    const open = await trip("open", maker, { visibility: "PUBLIC" });
    const tube = await photo({ uploaderId: maker, tripId: open.id, kind: "EXTERNAL_VIDEO" });
    const bare = await photo({ uploaderId: maker, tripId: open.id, renditions: null });
    const thumbOnly = await photo({ uploaderId: maker, tripId: open.id, renditions: { thumb: { key: "k/t.webp", width: 10, height: 8 } } });
    const good = await photo({ uploaderId: maker, tripId: open.id });
    const news = await whatsNew(reader, ago(7), NOW);
    expect(news.pictures.map((p) => p.id)).toEqual([good.id]);
    expect(news.trips).toEqual([{ title: "Open", isNew: true, photos: 4 }]);
    // All four are public, so none is "for the family only".
    expect(news.hidden).toBe(0);
    await sendWeeklyDigests(NOW);
    const { html = "", text } = mail.sent[0]!;
    for (const id of [tube.id, bare.id, thumbOnly.id]) expect(html).not.toContain(id);
    expect(text).not.toContain("for the family only");
    // Each picture says what it is to somebody who cannot see it.
    expect(html).toContain('alt="New photo in the family album"');
    expect(html).not.toContain('alt=""');
  });

  it("sends at nine on the family's clock, whatever DIGEST_TZ is set to", () => {
    expect(digestTimeZone(undefined)).toBe("America/New_York");
    expect(digestTimeZone("  ")).toBe("America/New_York");
    expect(digestTimeZone("Europe/Warsaw")).toBe("Europe/Warsaw");
    expect(digestTimeZone("Not/A_Zone")).toBe("America/New_York");
  });

  it("builds the email from the lines, with a way to stop it", () => {
    const news: WhatsNew = { trips: [], collections: [], familyOnly: { photos: 3, newTrips: 0, newCollections: 0 }, loose: 0, pictures: [], hidden: 3 };
    const m = digestEmail("gran@example.com", news, "https://album.test", "u=1&t=x");
    expect(m.text).toContain("- 3 new photos in family-only trips and collections");
    expect(m.text).toContain("https://album.test/unsubscribe?u=1&t=x");
    expect(m.html).not.toContain("<img");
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
    const coast = await trip("coast", maker, { createdAt: ago(30), visibility: "PUBLIC" });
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

  it("tells next week of photos still being processed when this week's email went", async () => {
    const coast = await trip("coast", maker, { createdAt: ago(30), visibility: "PUBLIC" });
    await photo({ uploaderId: maker, tripId: coast.id });
    // Uploaded an hour before the email, and still being processed when it is sent.
    const late = await photo({ uploaderId: maker, tripId: coast.id, createdAt: new Date(NOW.getTime() - 60 * 60_000), status: "PENDING" });
    expect((await sendWeeklyDigests(NOW)).sent).toBe(1);
    expect(mail.sent[0]!.text).toContain("Coast: 1 new photo");
    await db.photo.update({ where: { id: late.id }, data: { status: "READY" } });
    expect((await sendWeeklyDigests(new Date(NOW.getTime() + DIGEST_WINDOW_MS))).sent).toBe(1);
    expect(mail.sent[1]!.text).toContain("Coast: 1 new photo");
  });

  it("sends the others theirs when one cannot be sent, then fails so that the run is tried again for whoever missed out", async () => {
    await db.user.update({ where: { id: maker }, data: { weeklyDigest: true } });
    await photo({ uploaderId: maker, tripId: (await trip("coast", reader)).id });
    mail.failFor = new Set(["gran@example.com"]);
    await expect(sendWeeklyDigests(NOW)).rejects.toThrow(/1 weekly email could not be sent \(1 sent\)/);
    expect(mail.sent.map((m) => m.to)).toEqual(["pat@example.com"]);
    expect((await db.user.findUniqueOrThrow({ where: { id: reader } })).digestSentAt).toBeNull();
    expect((await db.user.findUniqueOrThrow({ where: { id: maker } })).digestSentAt).toEqual(NOW);

    // The retry, a few minutes on: only whoever missed theirs is written to, and Pat gets no second copy.
    mail.failFor.clear();
    const retry = new Date(NOW.getTime() + 5 * 60_000);
    expect(await sendWeeklyDigests(retry)).toEqual({ sent: 1, nothingNew: 0, failed: 0 });
    expect(mail.sent.map((m) => m.to)).toEqual(["pat@example.com", "gran@example.com"]);
    expect((await db.user.findUniqueOrThrow({ where: { id: reader } })).digestSentAt).toEqual(retry);
  });

  it("reaches back to the last email when a week was missed, but no further than three weeks", async () => {
    const coast = await trip("coast", maker, { createdAt: ago(60), visibility: "PUBLIC" });
    await db.user.update({ where: { id: reader }, data: { digestSentAt: ago(14) } });
    await photo({ uploaderId: maker, tripId: coast.id, createdAt: ago(10) });
    await photo({ uploaderId: maker, tripId: coast.id, createdAt: ago(15) }); // already told about
    await sendWeeklyDigests(NOW);
    expect(mail.sent[0]!.text).toContain("Coast: 1 new photo\n");

    // Last written to long ago: three weeks' worth, not everything since.
    mail.sent = [];
    await db.user.update({ where: { id: reader }, data: { digestSentAt: ago(90) } });
    await photo({ uploaderId: maker, tripId: coast.id, createdAt: new Date(NOW.getTime() - DIGEST_LONGEST_WINDOW_MS - DAY) });
    await sendWeeklyDigests(NOW);
    expect(mail.sent[0]!.text).toContain("Coast: 2 new photos\n");

    // Never written to: the last week only.
    mail.sent = [];
    await db.user.update({ where: { id: reader }, data: { digestSentAt: null } });
    await photo({ uploaderId: maker, tripId: coast.id, createdAt: ago(3) });
    await sendWeeklyDigests(NOW);
    expect(mail.sent[0]!.text).toContain("Coast: 1 new photo\n");
  });

  it("leaves out a member being removed, and fails the job when nobody could be sent theirs", async () => {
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
