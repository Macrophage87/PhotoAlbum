import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { searchMedia } from "@/lib/search/query";
import { idsMatching } from "@/lib/photos/page";
import type { Viewer } from "@/lib/auth/viewer";
import { resetTestDb } from "../helpers/reset";

const anon: Viewer = { kind: "anonymous", user: null, shareTokens: new Map() };

describe("a visitor's search and the private places", () => {
  let member: Viewer;
  beforeAll(async () => {
    await resetTestDb();
    const user = await db.user.create({ data: { email: "dana@example.com", name: "Dana", role: "ADMIN" } });
    member = { kind: "user", user: { id: user.id, email: user.email, name: user.name, role: "ADMIN" }, shareTokens: new Map() };
    const trip = await db.trip.create({ data: { slug: "open", title: "Open", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), visibility: "PUBLIC", createdById: user.id } });
    const photo = (data: Record<string, unknown>) =>
      db.photo.create({ data: { originalName: "x.jpg", mimeType: "image/jpeg", storageKey: "k", originalPath: "k/o.jpg", sizeBytes: 1, status: "READY", tripId: trip.id, uploaderId: user.id, ...data } });
    // Home, and a photograph taken on its doorstep whose place name is the street.
    await db.privatePlace.create({ data: { label: "Home", lat: 51.5, lng: -0.1, radiusM: 500 } });
    await photo({ caption: "Back from the walk", lat: 51.5001, lng: -0.1001, placeName: "Juniper Crescent" });
    await photo({ caption: "Juniper Crescent in the snow", lat: 51.5002, lng: -0.1002, placeName: "Juniper Crescent" });
    await photo({ caption: "The beach", lat: 50.1, lng: -5.5, placeName: "Porthcurno" });
  });

  it("does not find a photograph inside a private place by its place name", async () => {
    // Its own words still find it; its place name does not.
    expect((await searchMedia(anon, { q: "juniper" })).map((h) => h.caption)).toEqual(["Juniper Crescent in the snow"]);
    expect((await searchMedia(anon, { q: "walk" })).map((h) => h.caption)).toEqual(["Back from the walk"]);
  });

  it("still finds a photograph elsewhere by its place name, and everything for members", async () => {
    expect((await searchMedia(anon, { q: "porthcurno" })).map((h) => h.caption)).toEqual(["The beach"]);
    expect((await searchMedia(member, { q: "juniper" })).length).toBe(2);
  });

  it("does not pick it out by its place name in a gallery's word filter either", async () => {
    const captions = async (ids: string[]) => (await db.photo.findMany({ where: { id: { in: ids } }, select: { caption: true } })).map((p) => p.caption).sort();
    expect(await captions(await idsMatching("juniper", { member: false }))).toEqual(["Juniper Crescent in the snow"]);
    expect(await captions(await idsMatching("porthcurno", { member: false }))).toEqual(["The beach"]);
    expect((await idsMatching("juniper", { member: true })).length).toBe(2);
  });

  it("sends nothing of where a hit was taken with it", async () => {
    const [hit] = await searchMedia(anon, { q: "porthcurno" });
    expect(hit).not.toHaveProperty("lat");
    expect(hit).not.toHaveProperty("matchesWithoutPlace");
  });
});
