import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";

// The cap made small, so a small picture stands in for a giant panorama.
vi.mock("@/lib/images/renditions", async (orig) => ({ ...((await orig()) as object), LARGE_PICTURE_PIXELS: 2000 }));

import { PIXEL_HASH_MAX_PIXELS, pixelHashOf } from "@/lib/media/pixel-hash";

const grey = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#808080" } }).png().toBuffer();

describe("the pixel fingerprint's size limit", () => {
  it("fingerprints a picture up to the limit and leaves one past it without, never decoding its pixels", async () => {
    expect(PIXEL_HASH_MAX_PIXELS).toBe(2000);
    const small = await grey(50, 40), big = await grey(50, 41);
    const raw = vi.spyOn(sharp.prototype, "raw");
    expect(await pixelHashOf(small)).toMatch(/^v1:/);
    expect(raw).toHaveBeenCalledTimes(1);
    raw.mockClear();
    expect(await pixelHashOf(big)).toBeNull();
    expect(raw).not.toHaveBeenCalled();
  });
});
