import { beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const who = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/auth/viewer", () => ({ cookieMayAct: () => true, requireUserOrThrow: async () => ({ id: who.id, email: "y@example.com", name: null, role: "MEMBER" }) }));

import { POST } from "@/app/api/photos/[id]/poster/route";

/** The still a member's browser sends for a scan's tile: held to its limit while it arrives, not after. */
describe("a scan's poster", () => {
  let id: string;
  beforeAll(async () => {
    await resetTestDb();
    who.id = (await db.user.create({ data: { email: "y@example.com", role: "MEMBER" } })).id;
    id = (await db.photo.create({ data: { uploaderId: who.id, kind: "SCAN", scanFormat: "GLB", originalName: "s.glb", mimeType: "model/gltf-binary", storageKey: `poster-test/${Date.now()}`, originalPath: "poster-test/original.glb", sizeBytes: 1, status: "READY" } })).id;
  });
  const post = (body: BodyInit, headers: Record<string, string> = {}) => POST(new Request(`http://album.test/api/photos/${id}/poster`, { method: "POST", body, headers, duplex: "half" } as RequestInit), { params: Promise.resolve({ id }) });

  it("refuses a body that says it is too big without reading it", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => void (pulled++, c.enqueue(new Uint8Array(1024 * 1024))) });
    const res = await post(endless, { "content-length": String(2 * 1024 ** 3) });
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThan(2);
  });

  it("stops reading a body with no length once it passes the limit", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => void (pulled++, c.enqueue(new Uint8Array(1024 * 1024))) });
    const res = await post(endless);
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThan(20);
  });

  it("refuses a small file that claims more pixels than any screen", async () => {
    const huge = await sharp({ create: { width: 9000, height: 9000, channels: 3, background: "#123" } }).png({ compressionLevel: 9 }).toBuffer();
    const res = await post(new Uint8Array(huge));
    expect(res.status).toBe(400);
  }, 30_000);

  it("takes a real still", async () => {
    const still = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#3a7" } }).composite([{ input: await sharp({ create: { width: 100, height: 100, channels: 3, background: "#fff" } }).png().toBuffer(), left: 10, top: 10 }]).png().toBuffer();
    const res = await post(new Uint8Array(still));
    expect(res.status).toBe(200);
    expect((await db.photo.findUniqueOrThrow({ where: { id } })).renditions).not.toBeNull();
  });
});
