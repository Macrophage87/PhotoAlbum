import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const who = vi.hoisted(() => ({ id: "", role: "MEMBER" as "MEMBER" | "ADMIN", signedIn: true }));
const user = () => ({ id: who.id, email: "me@example.com", name: null, role: who.role });
vi.mock("@/lib/auth/viewer", () => ({
  requireUserOrThrow: async () => user(),
  getApiViewer: async () => (who.signedIn ? { kind: "user", user: user(), shareTokens: new Map() } : { kind: "anonymous", shareTokens: new Map() }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT:${to}`); } }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => {} }));

import { mismatchesForTrip, mismatchOnMove } from "@/lib/trips/mismatch-facts";
import { keepOnTrip, moveMismatch, previewMismatchMove, undoMismatchMove } from "@/lib/trips/mismatch-move";
import { forgetWrongTripSummary, wrongTripSummary } from "@/lib/trips/mismatch-summary";
import { previewMoveToTrip } from "@/app/photos/exposure-actions";
import { GET as listForApp, POST as answerForApp } from "@/app/api/v1/album/arrange/mismatch/route";

// Made-up places and trips; no family's real album.
const EDINBURGH = { lat: 55.95, lng: -3.19 };
const ROME = { lat: 41.9, lng: 12.5 };
const noon = (day: string) => new Date(`${day}T11:00:00Z`);

let owner: string, cousin: string, scotland: string, italy: string;
let photo = 0;
async function addPhoto(tripId: string, day: string, at: { lat: number; lng: number } | null, uploaderId = owner, activityId: string | null = null) {
  photo += 1;
  return (await db.photo.create({
    data: { uploaderId, tripId, activityId, takenAt: noon(day), tzOffsetMin: 0, lat: at?.lat ?? null, lng: at?.lng ?? null, gpsSource: at ? "EXIF" : null, originalName: `p${photo}.jpg`, mimeType: "image/jpeg", storageKey: `k${photo}`, originalPath: `k${photo}/o.jpg`, sizeBytes: 1, status: "READY" },
  })).id;
}

describe("photographs on the wrong trip", () => {
  let wrong: string[];
  let boat: string;
  let ride: string;
  beforeEach(async () => {
    await resetTestDb();
    who.role = "MEMBER";
    who.signedIn = true;
    owner = (await db.user.create({ data: { email: "owner@example.com" } })).id;
    cousin = (await db.user.create({ data: { email: "cousin@example.com" } })).id;
    who.id = owner;
    scotland = (await db.trip.create({ data: { slug: "scotland", title: "Scotland 2024", startDate: new Date("2024-08-10"), endDate: new Date("2024-08-16"), timezone: "Europe/London", createdById: owner } })).id;
    italy = (await db.trip.create({ data: { slug: "italy", title: "Italy 2025", startDate: new Date("2025-08-01"), endDate: new Date("2025-08-06"), timezone: "Europe/Rome", createdById: owner } })).id;
    for (const day of ["2024-08-10", "2024-08-11", "2024-08-12", "2024-08-13"]) for (let i = 0; i < 3; i++) await addPhoto(scotland, day, EDINBURGH);
    for (const day of ["2025-08-01", "2025-08-02", "2025-08-04"]) for (let i = 0; i < 3; i++) await addPhoto(italy, day, ROME);
    // The slip: a day of Rome on Scotland, with an outing and its route, one photograph the cousin's.
    ride = (await db.track.create({ data: { tripId: scotland, uploaderId: owner, source: "GPX", name: "Boat", startTime: noon("2025-08-03"), endTime: new Date("2025-08-03T13:00:00Z"), pointCount: 2, minLat: 41.89, maxLat: 41.91, minLng: 12.49, maxLng: 12.51, simplified: [], pointsBlob: Buffer.from([]) } })).id;
    boat = (await db.activity.create({ data: { tripId: scotland, title: "Boat on the Tiber", startTime: new Date("2025-08-03T10:00:00Z"), endTime: new Date("2025-08-03T13:00:00Z"), trackId: ride } })).id;
    wrong = [await addPhoto(scotland, "2025-08-03", ROME), await addPhoto(scotland, "2025-08-03", ROME, owner, boat), await addPhoto(scotland, "2025-08-03", ROME, cousin)];
    await db.trip.update({ where: { id: scotland }, data: { coverPhotoId: wrong[0] } });
    await db.activity.update({ where: { id: boat }, data: { coverPhotoId: wrong[1] } });
  });

  it("finds the day, and names the trip it is from", async () => {
    const found = await mismatchesForTrip(scotland);
    expect(found.map((s) => [s.key, s.items, s.routes, s.likely?.title])).toEqual([["day:2025-08-03", 3, 1, "Italy 2025"]]);
    expect(await mismatchesForTrip(italy)).toEqual([]);
  });

  it("moves the day, its activity and its route in one step, and Undo puts it all back", async () => {
    const lines = await previewMismatchMove(user(), "scotland", "day:2025-08-03", italy);
    expect(lines[0]).toBe("Move 3 photos, 1 activity and 1 route to Italy 2025?");
    const r = await moveMismatch(user(), "scotland", "day:2025-08-03", italy);
    expect(r).toMatchObject({ moved: 3, activities: 1, routes: 1, notes: [], to: { slug: "italy" } });
    expect(await db.photo.count({ where: { id: { in: wrong }, tripId: italy } })).toBe(3);
    expect((await db.activity.findUniqueOrThrow({ where: { id: boat } })).tripId).toBe(italy);
    expect((await db.track.findUniqueOrThrow({ where: { id: ride } })).tripId).toBe(italy);
    // Still on its activity; the trip's cover, which went, is let go; the activity's, which went with it, is kept.
    expect((await db.photo.findUniqueOrThrow({ where: { id: wrong[1] } })).activityId).toBe(boat);
    expect((await db.trip.findUniqueOrThrow({ where: { id: scotland } })).coverPhotoId).toBeNull();
    expect((await db.activity.findUniqueOrThrow({ where: { id: boat } })).coverPhotoId).toBe(wrong[1]);
    expect(await mismatchesForTrip(scotland)).toEqual([]);

    expect(await undoMismatchMove(user(), r.undo!)).toMatchObject({ back: 3 });
    expect(await db.photo.count({ where: { id: { in: wrong }, tripId: scotland } })).toBe(3);
    expect((await db.activity.findUniqueOrThrow({ where: { id: boat } })).tripId).toBe(scotland);
    expect((await db.track.findUniqueOrThrow({ where: { id: ride } })).tripId).toBe(scotland);
    expect((await db.photo.findUniqueOrThrow({ where: { id: wrong[1] } })).activityId).toBe(boat);
    expect((await db.trip.findUniqueOrThrow({ where: { id: scotland } })).coverPhotoId).toBe(wrong[0]);
    // Pressed once only.
    expect(await undoMismatchMove(user(), r.undo!)).toBeNull();
  });

  it("onto a trip shown outside the family, leaves somebody else's photographs, and says who will see them", async () => {
    await db.trip.update({ where: { id: italy }, data: { visibility: "PUBLIC" } });
    const lines = await previewMismatchMove(user(), "scotland", "day:2025-08-03", italy);
    expect(lines.join(" ")).toMatch(/1 photo was added by somebody else/);
    expect(lines.join(" ")).toMatch(/anyone on the internet/);
    const r = await moveMismatch(user(), "scotland", "day:2025-08-03", italy);
    expect(r.moved).toBe(2);
    expect((await db.photo.findUniqueOrThrow({ where: { id: wrong[2] } })).tripId).toBe(scotland);
  });

  it("takes somebody else's photographs only somewhere narrower: public to link-shared, not link-shared to another link", async () => {
    // Public Scotland down to link-shared Italy: allowed for everybody's.
    await db.trip.update({ where: { id: scotland }, data: { visibility: "PUBLIC" } });
    await db.trip.update({ where: { id: italy }, data: { visibility: "LINK", shareToken: "italy-link" } });
    expect((await moveMismatch(user(), "scotland", "day:2025-08-03", italy)).moved).toBe(3);
  });

  it("does not take somebody else's from one link-shared trip to another, and admins keep the same rule", async () => {
    who.role = "ADMIN";
    await db.trip.update({ where: { id: scotland }, data: { visibility: "LINK", shareToken: "scotland-link" } });
    await db.trip.update({ where: { id: italy }, data: { visibility: "LINK", shareToken: "italy-link" } });
    const r = await moveMismatch(user(), "scotland", "day:2025-08-03", italy);
    expect(r.moved).toBe(2);
    expect(r.notes.join(" ")).toBe("1 photo was added by somebody else, and on Italy 2025 it could be seen by anyone holding the link to Italy 2025, so it stays here. Only whoever added it can choose to show it more widely.");
    expect((await db.photo.findUniqueOrThrow({ where: { id: wrong[2] } })).tripId).toBe(scotland);
  });

  it("does not take somebody else's from a members-only trip to a shared one, but the mover's own go, after saying who will see them", async () => {
    await db.trip.update({ where: { id: italy }, data: { visibility: "LINK", shareToken: "italy-link" } });
    const lines = await previewMismatchMove(user(), "scotland", "day:2025-08-03", italy);
    expect(lines.join(" ")).toMatch(/1 photo was added by somebody else/);
    expect(lines.join(" ")).toMatch(/share link/);
    const r = await moveMismatch(user(), "scotland", "day:2025-08-03", italy);
    expect(r.moved).toBe(2);
    expect((await db.photo.findUniqueOrThrow({ where: { id: wrong[2] } })).tripId).toBe(scotland);
    // Down to a members-only trip, or to no trip, everybody's go.
    await db.trip.update({ where: { id: italy }, data: { visibility: "PRIVATE", shareToken: null } });
    expect((await moveMismatch(user(), "scotland", "day:2025-08-03", italy)).moved).toBe(1);
  });

  it("leaves the activity and route where the member cannot arrange the other trip, taking its photographs off it", async () => {
    await db.trip.update({ where: { id: italy }, data: { createdById: cousin } });
    const r = await moveMismatch(user(), "scotland", "day:2025-08-03", italy);
    expect(r).toMatchObject({ moved: 3, activities: 0, routes: 0 });
    expect(r.notes.join(" ")).toMatch(/1 activity and 1 route of that day stay on this trip/);
    expect((await db.activity.findUniqueOrThrow({ where: { id: boat } })).tripId).toBe(scotland);
    expect((await db.photo.findUniqueOrThrow({ where: { id: wrong[1] } })).activityId).toBeNull();
    // The activity's cover went to Italy without it.
    expect((await db.activity.findUniqueOrThrow({ where: { id: boat } })).coverPhotoId).toBeNull();
  });

  it("moves to no trip", async () => {
    const r = await moveMismatch(user(), "scotland", "day:2025-08-03", null);
    expect(r.moved).toBe(3);
    expect(await db.photo.count({ where: { id: { in: wrong }, tripId: null } })).toBe(3);
  });

  it("remembers \"they belong here\"", async () => {
    await keepOnTrip(user(), "scotland", "day:2025-08-03");
    await keepOnTrip(user(), "scotland", "day:2025-08-03");
    expect((await db.trip.findUniqueOrThrow({ where: { id: scotland } })).wrongTripKept).toEqual(["day:2025-08-03"]);
    expect(await mismatchesForTrip(scotland)).toEqual([]);
  });

  it("keeps the Admin page's list for a while, and forgets it when a day is moved, put back or said to belong", async () => {
    forgetWrongTripSummary();
    const listed = [{ slug: "scotland", title: "Scotland 2024", groups: 1, items: 3 }];
    expect(await wrongTripSummary()).toEqual(listed);
    const r = await moveMismatch(user(), "scotland", "day:2025-08-03", italy);
    expect(await wrongTripSummary()).toEqual([]);
    await undoMismatchMove(user(), r.undo!);
    expect(await wrongTripSummary()).toEqual(listed);
    // Kept: a change made some other way shows once the list is read again.
    await db.trip.update({ where: { id: scotland }, data: { wrongTripKept: ["day:2025-08-03"] } });
    expect(await wrongTripSummary()).toEqual(listed);
    expect(await wrongTripSummary(Date.now() + 10 * 60_000)).toEqual([]);
    await db.trip.update({ where: { id: scotland }, data: { wrongTripKept: [] } });
    forgetWrongTripSummary();
    expect(await wrongTripSummary()).toEqual(listed);
    await keepOnTrip(user(), "scotland", "day:2025-08-03");
    expect(await wrongTripSummary()).toEqual([]);
  });

  it("asks at the moment a batch from Rome is put on Scotland", async () => {
    const fromItaly = (await db.photo.findMany({ where: { tripId: italy, takenAt: noon("2025-08-02") }, select: { id: true } })).map((p) => p.id);
    expect(await mismatchOnMove(fromItaly, scotland)).toEqual(["3 photos from August 2, 2025 look like they are from Italy 2025, not Scotland 2024."]);
    expect((await previewMoveToTrip(fromItaly, scotland))[0]).toMatch(/look like they are from Italy 2025/);
    // Not when they fit.
    const fromScotland = (await db.photo.findMany({ where: { tripId: scotland, takenAt: noon("2024-08-11") }, select: { id: true } })).map((p) => p.id);
    expect(await mismatchOnMove(fromScotland, italy)).toHaveLength(1);
    expect(await mismatchOnMove(fromItaly, italy)).toEqual([]);
  });

  describe("who is asked", () => {
    const get = () => listForApp(new Request("http://x/api/v1/album/arrange/mismatch?slug=scotland"));
    it("whoever arranges the trip, and admins", async () => {
      expect((await (await get()).json()).notes).toHaveLength(1);
      who.id = cousin;
      who.role = "ADMIN";
      expect((await (await get()).json()).notes[0].text).toBe("3 photos and 1 route from August 3, 2025 look like they are from Italy 2025, not this trip.");
    });
    it("never another member, nor anybody signed out, and neither may answer", async () => {
      who.id = cousin;
      expect(await (await get()).json()).toEqual({ notes: [] });
      await expect(moveMismatch(user(), "scotland", "day:2025-08-03", italy)).rejects.toThrow(/Only the family member who made this/);
      await expect(keepOnTrip(user(), "scotland", "day:2025-08-03")).rejects.toThrow(/Only the family member who made this/);
      const post = await answerForApp(new Request("http://x", { method: "POST", body: JSON.stringify({ action: "move", slug: "scotland", key: "day:2025-08-03", tripId: italy }) }));
      expect(post.status).toBe(403);
      who.signedIn = false;
      expect((await get()).status).toBe(401);
      expect(await db.photo.count({ where: { id: { in: wrong }, tripId: scotland } })).toBe(3);
    });
  });
});
