import { createHmac, randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

// The album's keys mid-rotation: the new one signs, the previous one is still accepted.
const NEW = randomBytes(32);
const PREVIOUS = randomBytes(32);
vi.mock("@/lib/security/link-key", () => ({ linkSigningKeys: async () => [NEW, PREVIOUS], linkKeyFromDatabase: () => false }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [] }) }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { CAST_LINK_MS, signCastLink } from "@/lib/cast/link";
import { castMapData, castMapUrl } from "@/lib/cast/map";

const castKeyOf = (k: Buffer) => createHmac("sha256", k).update("cast-link:v1").digest();

describe("a map on a television while the signing key is changed", () => {
  let userId: string;
  beforeEach(async () => {
    await resetTestDb();
    userId = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    await db.trip.create({ data: { slug: "coast", title: "Coast", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: userId } });
  });

  it("keeps working when its address was signed with the previous key, as a photograph's does", async () => {
    const sp = new URL(await castMapUrl(userId, { kind: "trip", slug: "coast" }), "http://album.test").searchParams;
    expect((await castMapData(sp)).status).toBe(200);
    const name = `map:${userId}:trip:coast:`;
    sp.set("cast", signCastLink(castKeyOf(PREVIOUS), name, Date.now() + CAST_LINK_MS));
    expect((await castMapData(sp)).status).toBe(200);
    sp.set("cast", signCastLink(castKeyOf(randomBytes(32)), name, Date.now() + CAST_LINK_MS));
    expect((await castMapData(sp)).status).toBe(401);
  });
});
