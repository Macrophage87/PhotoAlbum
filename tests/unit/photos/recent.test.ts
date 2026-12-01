import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
const who = vi.hoisted(() => ({ id: "", role: "ADMIN" as "ADMIN" | "MEMBER" }));
vi.mock("@/lib/auth/viewer", () => ({ requireUserOrThrow: async () => ({ id: who.id, role: who.role }) }));

import { parseRecentSpan, recentlyAdded, RECENT_PER_GROUP } from "@/lib/photos/recent";
import { setMemberWeeklyEmail } from "@/app/admin/digest-actions";
import { digestEmail, type WhatsNew } from "@/lib/digest/digest";

const NOW = new Date("2026-11-29T09:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
let n = 0;
async function photo(uploaderId: string, tripId: string | null, createdAt: Date, extra: { status?: "READY" | "PENDING"; trashedAt?: Date } = {}) {
  const key = `r${++n}`;
  return db.photo.create({
    data: { uploaderId, tripId, originalName: key, mimeType: "image/jpeg", storageKey: key, originalPath: `${key}/o.jpg`, sizeBytes: 1, status: extra.status ?? "READY", createdAt, trashedAt: extra.trashedAt ?? null },
  });
}

describe("New this week", () => {
  let gran: string;
  beforeEach(async () => {
    await resetTestDb();
    gran = (await db.user.create({ data: { email: "gran@example.com", role: "MEMBER" } })).id;
    who.id = (await db.user.create({ data: { email: "owner@example.com", role: "ADMIN" } })).id;
    who.role = "ADMIN";
  });

  it("groups the week's additions by trip, newest first, with photos on no trip as their own group", async () => {
    const maine = await db.trip.create({ data: { slug: "maine", title: "Maine", startDate: new Date("2026-07-01"), endDate: new Date("2026-07-05"), createdById: gran, visibility: "PRIVATE" } });
    await photo(gran, maine.id, ago(3));
    await photo(gran, null, ago(1));
    await photo(gran, maine.id, ago(10)); // too old for the week
    await photo(gran, maine.id, ago(2), { status: "PENDING" }); // not finished
    await photo(gran, maine.id, ago(2), { trashedAt: ago(1) }); // in the trash
    const week = await recentlyAdded(7, NOW);
    expect(week.map((g) => [g.trip?.title ?? null, g.count])).toEqual([[null, 1], ["Maine", 1]]);
    const month = await recentlyAdded(30, NOW);
    expect(month.find((g) => g.trip?.slug === "maine")?.count).toBe(2);
  });

  it("shows at most a page of one trip's photos, but counts them all", async () => {
    for (let i = 0; i < RECENT_PER_GROUP + 2; i++) await photo(gran, null, ago(1));
    const [group] = await recentlyAdded(7, NOW);
    expect(group.photos).toHaveLength(RECENT_PER_GROUP);
    expect(group.count).toBe(RECENT_PER_GROUP + 2);
  });

  it("reads only the spans it offers", () => {
    expect(parseRecentSpan("30")).toBe(30);
    expect(parseRecentSpan("9999")).toBe(7);
    expect(parseRecentSpan(undefined)).toBe(7);
  });

  it("the weekly email's button opens New this week", () => {
    const news: WhatsNew = { trips: [], collections: [], familyOnly: { photos: 12, newTrips: 0, newCollections: 0 }, loose: 3, pictures: [], hidden: 12 };
    const mail = digestEmail("gran@example.com", news, "https://album.example", "u=x");
    expect(mail.text).toContain("https://album.example/new");
    expect(mail.html).toContain('href="https://album.example/new"');
  });

  it("an admin can switch the weekly email on for a member, and nobody else can", async () => {
    await setMemberWeeklyEmail(gran, true);
    expect((await db.user.findUniqueOrThrow({ where: { id: gran } })).weeklyDigest).toBe(true);
    await setMemberWeeklyEmail(gran, false);
    expect((await db.user.findUniqueOrThrow({ where: { id: gran } })).weeklyDigest).toBe(false);
    who.role = "MEMBER";
    await expect(setMemberWeeklyEmail(gran, true)).rejects.toThrow("Admins only");
    expect((await db.user.findUniqueOrThrow({ where: { id: gran } })).weeklyDigest).toBe(false);
  });
});
