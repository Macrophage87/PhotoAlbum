import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const viewer = vi.hoisted(() => ({ kind: "user" as const, user: { id: "", email: "s@example.com", name: null as string | null, role: "MEMBER" as "MEMBER" | "ADMIN" } }));
vi.mock("@/lib/auth/viewer", () => ({ getApiViewer: async () => viewer }));
const queued = vi.hoisted(() => [] as { queue: string; data: { photoId: string } }[]);
vi.mock("@/lib/jobs/live", () => ({ hasLiveProcessingJob: async () => false }));
vi.mock("@/lib/jobs/boss", () => ({ enqueue: async (queue: string, data: { photoId: string }) => { queued.push({ queue, data }); return "job"; } }));

import { GET } from "@/app/api/photos/status/route";

const HASH = "b".repeat(64);
const ask = (query: string) => GET(new Request(`http://album.test/api/photos/status?${query}`));

describe("the upload status route", () => {
  beforeEach(async () => {
    await resetTestDb();
    queued.length = 0;
    viewer.user.id = (await db.user.create({ data: { email: "s@example.com", role: "MEMBER" } })).id;
  });
  const row = (data: { status: "READY" | "FAILED" | "PENDING"; ago?: number; trashed?: boolean }) =>
    db.photo.create({
      data: {
        uploaderId: viewer.user.id, kind: "PHOTO", status: data.status, originalName: "a.jpg", mimeType: "image/jpeg", storageKey: "photos/x",
        originalPath: "photos/x/original.jpg", sizeBytes: 1, contentHash: HASH, updatedAt: new Date(Date.now() - (data.ago ?? 0)),
        trashedAt: data.trashed ? new Date() : null,
      },
    });

  it("queues a copy whose processing failed again when the phone asks about the same file, and says it is on its way", async () => {
    const p = await row({ status: "FAILED", ago: 60 * 60_000 });
    const body = await (await ask(`sha256=${HASH}`)).json();
    expect(body.have).toEqual({ id: p.id, status: "PENDING", mine: true });
    expect(queued.map((q) => q.data.photoId)).toEqual([p.id]);
  });

  it("answers a ready copy as it is, and does not count a trashed one as had", async () => {
    const p = await row({ status: "READY" });
    expect((await (await ask(`sha256=${HASH}`)).json()).have).toEqual({ id: p.id, status: "READY", mine: true });
    await db.photo.update({ where: { id: p.id }, data: { trashedAt: new Date() } });
    expect((await (await ask(`sha256=${HASH}`)).json()).have).toBeNull();
    expect(queued).toHaveLength(0);
  });

  it("says which photos were taken out of the album", async () => {
    const kept = await row({ status: "READY" });
    const gone = await row({ status: "READY", trashed: true });
    const body = await (await ask(`ids=${kept.id},${gone.id}`)).json();
    const byId = Object.fromEntries(body.photos.map((p: { id: string; trashed: boolean }) => [p.id, p.trashed]));
    expect(byId).toEqual({ [kept.id]: false, [gone.id]: true });
  });

  it("answers for an upload folded into the same picture under the id the phone asked about, saying what it added", async () => {
    const kept = await row({ status: "READY" });
    await db.photoMerge.create({ data: { fromId: "gone-upload", intoId: kept.id, details: ["date", "place"] } });
    await db.photoMerge.create({ data: { fromId: "gone-again", intoId: kept.id, details: [] } });
    const body = await (await ask(`ids=gone-upload,gone-again,${kept.id},never-was`)).json();
    const byId = Object.fromEntries(body.photos.map((p: { id: string }) => [p.id, p]));
    expect(Object.keys(byId).sort()).toEqual([kept.id, "gone-again", "gone-upload"].sort());
    // Read by an app that knows nothing of merges, it is a photo in the album.
    expect(byId["gone-upload"]).toMatchObject({ status: "READY", trashed: false, merged: { into: kept.id, outcome: "details-added", details: ["date", "place"] } });
    expect(byId["gone-again"].merged).toEqual({ into: kept.id, outcome: "already-complete", details: [] });
    expect(byId[kept.id].merged).toBeUndefined();
  });
});
