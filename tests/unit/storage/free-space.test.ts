import { describe, expect, it } from "vitest";

// More than any disk has: every upload finds the album full.
process.env.MIN_FREE_DISK_MB = String(1024 ** 3);

describe("taking uploads on a full disk", () => {
  it("refuses them with a plain message and 507, before any of the file is read", async () => {
    const { refuseWhenFull, ALBUM_FULL } = await import("@/lib/storage/free-space");
    const { mkdir } = await import("node:fs/promises");
    const { env } = await import("@/lib/env");
    await mkdir(env().PHOTO_STORAGE_ROOT, { recursive: true });
    const res = await refuseWhenFull(new Request("http://album.test/api/upload", { method: "POST", body: "x", headers: { "content-length": "1" } }));
    expect(res?.status).toBe(507);
    expect(await res!.json()).toEqual({ error: ALBUM_FULL, full: true });
    expect(ALBUM_FULL).toMatch(/Tell the family member who looks after the album/);
  });
});
