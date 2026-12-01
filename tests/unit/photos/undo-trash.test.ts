import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { canUndoTrash, untrash, UNDO_WINDOW_MS } from "@/lib/photos/untrash";
import { resetTestDb } from "../helpers/reset";

vi.mock("@/lib/jobs/boss", () => ({ enqueue: async () => null }));

/** "Move to trash", then "Undo": a member takes back what they themselves moved, for a day; an admin, anything. */
describe("undoing a move to the trash", () => {
  let jo: { id: string; role: "MEMBER" }, sam: { id: string; role: "MEMBER" }, admin: { id: string; role: "ADMIN" };
  let mineNow: string, mineOld: string, samsNow: string;

  beforeEach(async () => {
    await resetTestDb();
    const mk = (email: string, role: "MEMBER" | "ADMIN") => db.user.create({ data: { email, role } });
    jo = { id: (await mk("jo@example.com", "MEMBER")).id, role: "MEMBER" };
    sam = { id: (await mk("sam@example.com", "MEMBER")).id, role: "MEMBER" };
    admin = { id: (await mk("admin@example.com", "ADMIN")).id, role: "ADMIN" };
    const photo = (name: string, by: string, at: Date) => db.photo.create({ data: { uploaderId: sam.id, originalName: name, mimeType: "image/jpeg", storageKey: name, originalPath: `${name}/o.jpg`, sizeBytes: 1, status: "READY", trashedAt: at, trashedById: by, trashReason: "BLURRY" } });
    mineNow = (await photo("a", jo.id, new Date())).id;
    mineOld = (await photo("b", jo.id, new Date(Date.now() - UNDO_WINDOW_MS - 60_000))).id;
    samsNow = (await photo("c", sam.id, new Date())).id;
  });

  it("puts back only what this member trashed within the day", async () => {
    expect(await untrash(jo, [mineNow, mineOld, samsNow])).toBe(1);
    const rows = await db.photo.findMany({ select: { id: true, trashedAt: true, trashReason: true } });
    const back = rows.find((r) => r.id === mineNow)!;
    expect(back.trashedAt).toBeNull();
    expect(back.trashReason).toBeNull();
    expect(rows.filter((r) => r.trashedAt !== null).map((r) => r.id).sort()).toEqual([mineOld, samsNow].sort());
  });

  it("lets an admin put back anything", async () => {
    expect(await untrash(admin, [mineOld, samsNow])).toBe(2);
  });

  it("says who may press Undo on a photo's page", () => {
    const now = new Date();
    expect(canUndoTrash(jo, { trashedAt: now, trashedById: jo.id }, now)).toBe(true);
    expect(canUndoTrash(jo, { trashedAt: new Date(now.getTime() - UNDO_WINDOW_MS - 1), trashedById: jo.id }, now)).toBe(false);
    expect(canUndoTrash(sam, { trashedAt: now, trashedById: jo.id }, now)).toBe(false);
    expect(canUndoTrash(admin, { trashedAt: now, trashedById: jo.id }, now)).toBe(true);
    expect(canUndoTrash(admin, { trashedAt: null, trashedById: null }, now)).toBe(false);
  });
});
