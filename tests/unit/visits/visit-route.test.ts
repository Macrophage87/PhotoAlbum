import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("@/lib/auth/viewer", () => ({ getViewer: async () => ({ kind: "anonymous", user: null, shareTokens: new Map() }) }));

import { POST } from "@/app/api/visit/route";

const report = (headers: Record<string, string>) =>
  POST(new Request("http://localhost/api/visit", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ path: "/trips/acadia" }) }));

describe("the route pages report a visit to", () => {
  beforeEach(async () => {
    await resetTestDb();
    const me = (await db.user.create({ data: { email: "me@example.com" } })).id;
    await db.trip.create({ data: { slug: "acadia", title: "Acadia", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: me, visibility: "PUBLIC" } });
  });

  it("takes reports from the album's own pages only", async () => {
    expect((await report({ "sec-fetch-site": "cross-site", "x-forwarded-for": "198.51.100.20" })).status).toBe(204);
    expect(await db.visit.count()).toBe(0);
    await report({ "sec-fetch-site": "same-origin", "x-forwarded-for": "198.51.100.20" });
    expect(await db.visit.count()).toBe(1);
  });

  it("stops writing down one caller's reports past a few a minute, whatever their browser says it is", async () => {
    for (let i = 0; i < 40; i++) await report({ "sec-fetch-site": "same-origin", "x-forwarded-for": "198.51.100.21", "user-agent": `Browser ${i}` });
    // The first is a visit; the rest are the same visitor within the quiet minute, or over the limit.
    expect(await db.visit.count()).toBe(1);
    // Another caller is untouched by the first one's limit.
    await report({ "sec-fetch-site": "same-origin", "x-forwarded-for": "198.51.100.22" });
    expect(await db.visit.count()).toBe(2);
  });
});
