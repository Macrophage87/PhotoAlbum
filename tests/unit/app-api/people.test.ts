import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

import { createDeviceToken } from "@/lib/auth/device-token";
import { GET as list } from "@/app/api/v1/album/people/route";
import { GET as one } from "@/app/api/v1/album/people/[id]/route";
import { GET as tags, POST as change } from "@/app/api/v1/album/people/tags/route";

const req = (path: string, token?: string, body?: unknown) =>
  new Request(`http://album.test${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

const personOf = (id: string) => one(req(`/api/v1/album/people/${id}`, token), { params: Promise.resolve({ id }) });

let token: string, otherToken: string, adminToken: string, me: string, other: string, photoId: string, theirs: string;

const photo = async (uploaderId: string, name: string, extra: Record<string, unknown> = {}) =>
  (await db.photo.create({ data: { uploaderId, originalName: name, mimeType: "image/jpeg", storageKey: name, originalPath: `${name}/o.jpg`, sizeBytes: 1, status: "READY", width: 1200, height: 800, ...extra } })).id;

const box = [0.3, 0.2, 0.16, 0.22];

beforeEach(async () => {
  await resetTestDb();
  me = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
  other = (await db.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
  const admin = (await db.user.create({ data: { email: "ada@example.com", name: "Ada", role: "ADMIN" } })).id;
  token = (await createDeviceToken(db, me, "Pixel")).token;
  otherToken = (await createDeviceToken(db, other, "Galaxy")).token;
  adminToken = (await createDeviceToken(db, admin, "Tablet")).token;
  photoId = await photo(me, "mine.jpg", { takenAt: new Date("2025-08-11T13:00:00Z") });
  theirs = await photo(other, "theirs.jpg");
});

describe("people and pets in the app", () => {
  it("is for members only", async () => {
    expect((await list(req("/api/v1/album/people"))).status).toBe(401);
    expect((await one(req("/api/v1/album/people/x"), { params: Promise.resolve({ id: "x" }) })).status).toBe(401);
    expect((await tags(req(`/api/v1/album/people/tags?photo=${photoId}`))).status).toBe(401);
    expect((await change(req("/api/v1/album/people/tags", undefined, { action: "add", photoId, name: "Jo", box }))).status).toBe(401);
    expect(await db.person.count()).toBe(0);
  });

  it("lists the named and the pets with a picture and a count, and nobody who asked to be forgotten", async () => {
    const jo = await db.person.create({ data: { name: "Grandma Jo", relationship: "grandmother", createdById: me } });
    const kept = await db.person.create({ data: { name: "Kept Name", optedOutAt: new Date(), keepNameOnPhotos: true, createdById: me } });
    const pending = await db.person.create({ data: { name: "Waiting", optedOutAt: new Date(), forgetPendingAt: new Date(), createdById: me } });
    const biscuit = await db.person.create({ data: { name: "Biscuit", kind: "PET", species: "DOG", createdById: me } });
    for (const p of [jo, kept, pending, biscuit]) await db.face.create({ data: { photoId, personId: p.id, status: "CONFIRMED", box, confidence: 0 } });
    const body = await (await list(req("/api/v1/album/people", token))).json();
    expect(body.people).toEqual([expect.objectContaining({ id: jo.id, name: "Grandma Jo", kind: "HUMAN", detail: "grandmother", photos: 1, picture: expect.objectContaining({ thumb: expect.stringContaining(`/api/photos/${photoId}/thumb`) }) })]);
    expect(body.pets).toEqual([expect.objectContaining({ id: biscuit.id, name: "Biscuit", detail: "dog", photos: 1 })]);
    expect(JSON.stringify(body)).not.toMatch(/Kept Name|Waiting/);
  });

  it("opens one person's photos, and not those of somebody who asked to be forgotten", async () => {
    const jo = await db.person.create({ data: { name: "Grandma Jo", createdById: me } });
    await db.face.create({ data: { photoId, personId: jo.id, status: "CONFIRMED", box, confidence: 0 } });
    await db.face.create({ data: { photoId: theirs, personId: jo.id, status: "CONFIRMED", box, confidence: 0 } });
    // A photo in the trash is not one the album still shows anybody.
    const trashed = await photo(me, "gone.jpg", { trashedAt: new Date() });
    await db.face.create({ data: { photoId: trashed, personId: jo.id, status: "CONFIRMED", box, confidence: 0 } });
    const body = await (await personOf(jo.id)).json();
    expect(body.person).toMatchObject({ name: "Grandma Jo", photos: 2 });
    expect(body.items.map((i: { id: string }) => i.id).sort()).toEqual([photoId, theirs].sort());
    expect(body.items.find((i: { id: string }) => i.id === photoId).mine).toBe(true);
    expect(body.items.find((i: { id: string }) => i.id === theirs).mine).toBe(false);
    expect(body.next).toBeNull();

    const gone = await db.person.create({ data: { name: "Kept Name", optedOutAt: new Date(), keepNameOnPhotos: true, createdById: me } });
    expect((await personOf(gone.id)).status).toBe(404);
    expect((await personOf("nobody")).status).toBe(404);
  });
});

describe("who is in a photo, from the app", () => {
  const add = (t: string, body: Record<string, unknown>) => change(req("/api/v1/album/people/tags", t, { action: "add", ...body }));

  it("tags somebody new where they are, with nothing switched on", async () => {
    const res = await add(token, { photoId, name: "  Grandma Jo ", box });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tags).toEqual([expect.objectContaining({ name: "Grandma Jo", kind: "HUMAN", box, hand: true })]);
    const face = await db.face.findFirstOrThrow({ where: { photoId }, include: { person: true } });
    expect(face).toMatchObject({ status: "CONFIRMED", confidence: 0, box });
    // A caption with a position: recognition and naming are an admin's decisions, never made by tagging.
    expect(face.person).toMatchObject({ kind: "HUMAN", faceIndexing: false, nameInDescriptions: false, pendingDecision: false, createdById: me });
  });

  it("shows anybody in the family who is on it, and only lets its uploader or an admin change it", async () => {
    await add(token, { photoId, name: "Grandma Jo", box });
    const seen = await (await tags(req(`/api/v1/album/people/tags?photo=${photoId}`, otherToken))).json();
    expect(seen).toMatchObject({ canEdit: false, people: [], pets: [], tags: [expect.objectContaining({ name: "Grandma Jo" })] });
    const jo = await db.person.findFirstOrThrow({ where: { name: "Grandma Jo" } });

    const refused = await add(otherToken, { photoId, name: "Someone", box });
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toMatch(/uploaded this, or an admin/);
    expect((await change(req("/api/v1/album/people/tags", otherToken, { action: "remove", photoId, personId: jo.id }))).status).toBe(403);
    expect(await db.person.count()).toBe(1);
    expect(await db.face.count()).toBe(1);

    // An admin may, on anybody's photo.
    expect((await add(adminToken, { photoId: theirs, personId: jo.id, box })).status).toBe(200);
    expect(await db.face.count({ where: { photoId: theirs, personId: jo.id } })).toBe(1);
  });

  it("never tags or offers somebody who asked to be forgotten, and hides one whose forget has begun", async () => {
    const jo = await db.person.create({ data: { name: "Grandma Jo", createdById: me } });
    const gone = await db.person.create({ data: { name: "Kept Name", optedOutAt: new Date(), keepNameOnPhotos: true, createdById: me } });
    const pending = await db.person.create({ data: { name: "Waiting", optedOutAt: new Date(), forgetPendingAt: new Date(), createdById: me } });
    await db.face.create({ data: { photoId, personId: pending.id, status: "CONFIRMED", box, confidence: 0 } });
    const before = await (await tags(req(`/api/v1/album/people/tags?photo=${photoId}`, token))).json();
    expect(before.canEdit).toBe(true);
    expect(before.people).toEqual([{ id: jo.id, name: "Grandma Jo" }]);
    expect(before.tags).toEqual([]);

    for (const who of [gone, pending]) {
      const res = await add(token, { photoId, personId: who.id, box });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/asked to be forgotten/);
    }
    expect(await db.face.count({ where: { personId: gone.id } })).toBe(0);
  });

  it("asks for a place in the picture and a name of the website's length", async () => {
    expect((await add(token, { photoId, name: "Grandma Jo" })).status).toBe(400);
    expect((await add(token, { photoId, name: "x".repeat(81), box })).status).toBe(400);
    expect((await add(token, { photoId, name: "   ", box })).status).toBe(400);
    expect((await add(token, { photoId, name: "Jo", box: [0.5, 0.5, 0, 0] })).status).toBe(400);
    expect((await add(token, { photoId: "nowhere", name: "Jo", box })).status).toBe(404);
    expect((await add(token, { photoId, personId: "nobody", box })).status).toBe(404);
    expect((await change(req("/api/v1/album/people/tags", token, { action: "rename", photoId }))).status).toBe(400);
    expect(await db.person.count()).toBe(0);
  });

  it("moves a person's box rather than tagging them twice", async () => {
    await add(token, { photoId, name: "Grandma Jo", box });
    const jo = await db.person.findFirstOrThrow({ where: { name: "Grandma Jo" } });
    await add(token, { photoId, personId: jo.id, box: [0.6, 0.1, 0.16, 0.22] });
    const faces = await db.face.findMany({ where: { photoId } });
    expect(faces).toHaveLength(1);
    expect(faces[0].box).toEqual([0.6, 0.1, 0.16, 0.22]);
  });

  it("tags a pet on the whole picture, and takes it off again", async () => {
    const biscuit = await db.person.create({ data: { name: "Biscuit", kind: "PET", species: "DOG", createdById: other } });
    const offered = await (await tags(req(`/api/v1/album/people/tags?photo=${photoId}`, token))).json();
    expect(offered.pets).toEqual([{ id: biscuit.id, name: "Biscuit" }]);
    const body = await (await add(token, { photoId, personId: biscuit.id })).json();
    expect(body.tags).toEqual([expect.objectContaining({ name: "Biscuit", kind: "PET", box: null })]);
    expect((await db.face.findFirstOrThrow({ where: { photoId, personId: biscuit.id } })).box).toEqual([0, 0, 1, 1]);

    const after = await (await change(req("/api/v1/album/people/tags", token, { action: "remove", photoId, personId: biscuit.id }))).json();
    expect(after.tags).toEqual([]);
    expect(await db.face.count({ where: { photoId } })).toBe(0);
  });

  it("takes somebody the album found off as the website does: the face stays, unnamed, and counts against them", async () => {
    const jo = await db.person.create({ data: { name: "Grandma Jo", createdById: me } });
    const found = await db.face.create({ data: { photoId, personId: jo.id, status: "CONFIRMED", box, confidence: 0.9 } });
    await change(req("/api/v1/album/people/tags", token, { action: "remove", photoId, personId: jo.id }));
    expect(await db.face.findUniqueOrThrow({ where: { id: found.id } })).toMatchObject({ personId: null, status: "REJECTED", proposedPersonId: jo.id });
  });

  it("does not answer for a photo in the trash", async () => {
    const gone = await photo(me, "gone.jpg", { trashedAt: new Date() });
    expect((await tags(req(`/api/v1/album/people/tags?photo=${gone}`, token))).status).toBe(404);
    expect((await add(token, { photoId: gone, name: "Jo", box })).status).toBe(404);
  });
});
