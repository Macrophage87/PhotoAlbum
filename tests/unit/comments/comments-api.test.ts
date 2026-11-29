import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

/** The browser's cookies: none, or a share link's, as a relative holding one has. */
const jar = vi.hoisted(() => ({ cookies: [] as { name: string; value: string }[] }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => jar.cookies.find((c) => c.name === n), getAll: () => jar.cookies, set: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));
vi.mock("@/lib/google/account", () => ({ revokeRemovedConnection: async () => "none" }));

import { createDeviceToken } from "@/lib/auth/device-token";
import { GET, POST } from "@/app/api/v1/album/photos/[id]/comments/route";
import { POST as EDIT, DELETE } from "@/app/api/v1/album/photos/[id]/comments/[commentId]/route";
import { removeMemberAs } from "@/lib/auth/remove-member";

const req = (path: string, token?: string, method = "GET", body?: unknown) =>
  new Request(`http://album.test${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const one = (id: string, commentId: string) => ({ params: Promise.resolve({ id, commentId }) });

/** Family comments on a photograph, through the routes the app and the website use. */
describe("family comments", () => {
  let pat: string, sam: string, admin: string, patToken: string, samToken: string, adminToken: string, photoId: string, tripId: string;
  const path = () => `/api/v1/album/photos/${photoId}/comments`;
  const add = async (token: string, body: string) => (await POST(req(path(), token, "POST", { body }), at(photoId))).json();

  beforeEach(async () => {
    await resetTestDb();
    jar.cookies = [];
    pat = (await db.user.create({ data: { email: "pat@example.com", name: "Pat" } })).id;
    sam = (await db.user.create({ data: { email: "sam@example.com", name: "Sam" } })).id;
    admin = (await db.user.create({ data: { email: "jo@example.com", name: "Jo", role: "ADMIN" } })).id;
    patToken = (await createDeviceToken(db, pat, "Pixel")).token;
    samToken = (await createDeviceToken(db, sam, "Galaxy")).token;
    adminToken = (await createDeviceToken(db, admin, "Tablet")).token;
    // A trip shared by link and public: whoever holds its link, or anybody at all, sees the photograph.
    tripId = (await db.trip.create({ data: { slug: "coast", title: "Coast", visibility: "LINK", shareToken: "linktok", startDate: new Date("2025-08-10"), endDate: new Date("2025-08-16"), createdById: pat } })).id;
    photoId = (await db.photo.create({ data: { tripId, uploaderId: pat, originalName: "a.jpg", mimeType: "image/jpeg", storageKey: "a", originalPath: "a/o.jpg", sizeBytes: 1, status: "READY", width: 100, height: 80 } })).id;
  });

  it("is never answered to a visitor, nor to whoever holds the photo's share link", async () => {
    await add(patToken, "That's Aunt Rose on the left");
    expect((await GET(req(path()), at(photoId))).status).toBe(401);
    expect((await POST(req(path(), undefined, "POST", { body: "hello" }), at(photoId))).status).toBe(401);
    jar.cookies = [{ name: `share_${tripId}`, value: "linktok" }];
    const res = await GET(req(path()), at(photoId));
    expect(res.status).toBe(401);
    expect(await res.text()).not.toMatch(/Rose/);
    const [c] = await db.photoComment.findMany();
    expect((await EDIT(req(`${path()}/${c.id}`, undefined, "POST", { body: "changed" }), one(photoId, c.id))).status).toBe(401);
    expect((await DELETE(req(`${path()}/${c.id}`, undefined, "DELETE"), one(photoId, c.id))).status).toBe(401);
    expect(await db.photoComment.count()).toBe(1);
  });

  it("lets any member read and add, under their own name, oldest first, and is never cached", async () => {
    await add(patToken, "That's Aunt Rose on the left");
    const res = await POST(req(path(), samToken, "POST", { body: "  We had ice cream after.\r\n\r\n\r\n\r\nSo good  " }), at(photoId));
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = await res.json();
    expect(body.canAdd).toBe(true);
    expect(body.comments.map((c: { author: string; body: string; mine: boolean; canChange: boolean }) => [c.author, c.body, c.mine, c.canChange])).toEqual([
      ["Pat", "That's Aunt Rose on the left", false, false],
      ["Sam", "We had ice cream after.\n\nSo good", true, true],
    ]);
    const asAdmin = await (await GET(req(path(), adminToken), at(photoId))).json();
    expect(asAdmin.comments.every((c: { canChange: boolean }) => c.canChange)).toBe(true);
  });

  it("refuses an empty or overlong comment, and a photo that is not there", async () => {
    expect((await POST(req(path(), patToken, "POST", { body: "   \n " }), at(photoId))).status).toBe(400);
    expect((await POST(req(path(), patToken, "POST", { body: "x".repeat(2001) }), at(photoId))).status).toBe(400);
    expect((await POST(req(path(), patToken, "POST", {}), at(photoId))).status).toBe(400);
    expect((await GET(req("/api/v1/album/photos/nope/comments", patToken), at("nope"))).status).toBe(404);
    expect(await db.photoComment.count()).toBe(0);
  });

  it("lets only the writer, or an admin, change or delete a comment", async () => {
    await add(patToken, "Grandma's 80th");
    const [c] = await db.photoComment.findMany();
    const url = `${path()}/${c.id}`;
    expect((await EDIT(req(url, samToken, "POST", { body: "Not hers" }), one(photoId, c.id))).status).toBe(403);
    expect((await DELETE(req(url, samToken, "DELETE"), one(photoId, c.id))).status).toBe(403);
    expect((await db.photoComment.findUniqueOrThrow({ where: { id: c.id } })).body).toBe("Grandma's 80th");

    const edited = await (await EDIT(req(url, patToken, "POST", { body: "Grandma's 81st" }), one(photoId, c.id))).json();
    expect(edited.comments[0]).toMatchObject({ body: "Grandma's 81st", author: "Pat" });
    expect(edited.comments[0].editedAt).not.toBeNull();
    await EDIT(req(url, adminToken, "POST", { body: "Grandma's 82nd" }), one(photoId, c.id));
    // An admin's change keeps who wrote it.
    expect(await db.photoComment.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ body: "Grandma's 82nd", authorId: pat });

    // Asked for under another photograph's address, it is not there.
    const other = (await db.photo.create({ data: { uploaderId: pat, originalName: "b.jpg", mimeType: "image/jpeg", storageKey: "b", originalPath: "b/o.jpg", sizeBytes: 1, status: "READY" } })).id;
    expect((await DELETE(req(`/api/v1/album/photos/${other}/comments/${c.id}`, adminToken, "DELETE"), one(other, c.id))).status).toBe(404);

    expect((await DELETE(req(url, adminToken, "DELETE"), one(photoId, c.id))).status).toBe(200);
    expect(await db.photoComment.count()).toBe(0);
  });

  it("deletes by POST too, as the app does, under the same rule", async () => {
    await add(patToken, "Mine");
    const [c] = await db.photoComment.findMany();
    const url = `${path()}/${c.id}`;
    expect((await EDIT(req(url, samToken, "POST", { delete: true }), one(photoId, c.id))).status).toBe(403);
    const left = await (await EDIT(req(url, patToken, "POST", { delete: true }), one(photoId, c.id))).json();
    expect(left.comments).toEqual([]);
  });

  it("keeps a trashed photo's comments for when it comes back, takes no new ones, and drops them when it is deleted for good", async () => {
    await add(patToken, "At the pier");
    await db.photo.update({ where: { id: photoId }, data: { trashedAt: new Date(), trashReason: "OTHER", trashedById: sam } });
    const read = await (await GET(req(path(), samToken), at(photoId))).json();
    expect(read).toMatchObject({ canAdd: false, comments: [{ body: "At the pier" }] });
    expect((await POST(req(path(), samToken, "POST", { body: "More" }), at(photoId))).status).toBe(409);
    const [c] = await db.photoComment.findMany();
    expect((await EDIT(req(`${path()}/${c.id}`, patToken, "POST", { body: "x" }), one(photoId, c.id))).status).toBe(409);
    // Restored: there they are.
    await db.photo.update({ where: { id: photoId }, data: { trashedAt: null, trashReason: null, trashedById: null } });
    expect((await (await GET(req(path(), samToken), at(photoId))).json()).canAdd).toBe(true);
    // Deleted for good, as the trash does it.
    await db.$executeRaw`DELETE FROM "Photo" WHERE id = ${photoId}`;
    expect(await db.photoComment.count()).toBe(0);
  });

  it("keeps a removed member's comments as a former member's, which only an admin can change, and stops them writing at once", async () => {
    await add(samToken, "That's me at six");
    await add(patToken, "And me beside you");
    expect(await removeMemberAs(admin, sam)).toBe("done");
    // Signed out with the rest of their phones.
    expect((await GET(req(path(), samToken), at(photoId))).status).toBe(401);
    const rows = await db.photoComment.findMany({ orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => [r.body, r.authorId])).toEqual([["That's me at six", null], ["And me beside you", pat]]);
    const asPat = await (await GET(req(path(), patToken), at(photoId))).json();
    expect(asPat.comments[0]).toMatchObject({ author: "A former member", canChange: false, mine: false });
    // Never handed to the admin who took over their photographs: the words are not theirs.
    expect(JSON.stringify(asPat)).not.toMatch(/Sam|Jo/);
    const asAdmin = await (await GET(req(path(), adminToken), at(photoId))).json();
    expect(asAdmin.comments[0]).toMatchObject({ author: "A former member", canChange: true });
    expect((await DELETE(req(`${path()}/${rows[0].id}`, adminToken, "DELETE"), one(photoId, rows[0].id))).status).toBe(200);
  });

  it("does not mark a comment as edited when it is saved with the same words", async () => {
    await add(patToken, "Grandma's 80th");
    const [c] = await db.photoComment.findMany();
    const url = `${path()}/${c.id}`;
    const same = await EDIT(req(url, patToken, "POST", { body: "  Grandma's 80th\r\n" }), one(photoId, c.id));
    expect(same.status).toBe(200);
    expect((await same.json()).comments[0]).toMatchObject({ body: "Grandma's 80th", editedAt: null });
    expect((await db.photoComment.findUniqueOrThrow({ where: { id: c.id } })).editedAt).toBeNull();
    // An admin opening and saving it unchanged leaves it unmarked too; a real change marks it.
    await EDIT(req(url, adminToken, "POST", { body: "Grandma's 80th" }), one(photoId, c.id));
    expect((await db.photoComment.findUniqueOrThrow({ where: { id: c.id } })).editedAt).toBeNull();
    const changed = await (await EDIT(req(url, patToken, "POST", { body: "Grandma's 80th!" }), one(photoId, c.id))).json();
    expect(changed.comments[0].editedAt).not.toBeNull();
    // Somebody else is still refused, even with the same words.
    expect((await EDIT(req(url, samToken, "POST", { body: "Grandma's 80th!" }), one(photoId, c.id))).status).toBe(403);
    // And an empty one is still refused rather than read as "no change".
    expect((await EDIT(req(url, patToken, "POST", { body: "   " }), one(photoId, c.id))).status).toBe(400);
  });

  it("reads the newest two hundred of a photograph's comments, oldest of those first", async () => {
    const start = new Date("2025-09-01T10:00:00Z").getTime();
    await db.photoComment.createMany({ data: Array.from({ length: 205 }, (_, i) => ({ photoId, authorId: i % 2 ? pat : sam, body: `comment ${i + 1}`, createdAt: new Date(start + i * 60_000) })) });
    const body = await (await GET(req(path(), patToken), at(photoId))).json();
    expect(body.comments).toHaveLength(200);
    expect(body.comments[0].body).toBe("comment 6");
    expect(body.comments.at(-1).body).toBe("comment 205");
    // A new one is in the answer that adding it gives.
    const after = await add(samToken, "and one more");
    expect(after.comments).toHaveLength(200);
    expect(after.comments.at(-1)).toMatchObject({ body: "and one more", author: "Sam", mine: true });
    expect(after.comments[0].body).toBe("comment 7");
    expect(await db.photoComment.count()).toBe(206);
  });
});
