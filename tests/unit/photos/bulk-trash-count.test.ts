import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const who = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/auth/viewer", () => ({ requireUserOrThrow: async () => ({ id: who.id, email: "x@example.com", name: "X", role: "MEMBER" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

import { bulkTrash } from "@/app/photos/bulk-actions";

/** "Moved N photos to the trash" counts what bulkTrash answers: only those this press moved. */
describe("moving a selection to the trash", () => {
  let alice: string, bob: string;
  const photo = (data: Record<string, unknown> = {}) =>
    db.photo.create({ data: { uploaderId: alice, originalName: "p.jpg", mimeType: "image/jpeg", storageKey: "k", originalPath: "k/o.jpg", sizeBytes: 1, status: "READY", ...data } });
  beforeEach(async () => {
    await resetTestDb();
    alice = (await db.user.create({ data: { email: "alice@example.com", name: "Alice" } })).id;
    bob = (await db.user.create({ data: { email: "bob@example.com", name: "Bob" } })).id;
    who.id = alice;
  });

  it("answers only the ones it moved, not one somebody else had already moved", async () => {
    const a = await photo();
    const b = await photo();
    const already = await photo({ trashedAt: new Date("2026-01-01T00:00:00Z"), trashedById: bob, trashReason: "ACCIDENT" });
    const went = await bulkTrash([a.id, b.id, already.id], "ACCIDENT", "");
    expect(went.sort()).toEqual([a.id, b.id].sort());
    // The one already in the trash keeps who moved it and when.
    expect(await db.photo.findUniqueOrThrow({ where: { id: already.id } })).toMatchObject({ trashedById: bob, trashedAt: new Date("2026-01-01T00:00:00Z") });
  });
});
