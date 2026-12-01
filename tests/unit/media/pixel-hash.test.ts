import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { pixelHashOf } from "@/lib/media/pixel-hash";
import { withoutApp1 } from "../helpers/jpeg";

/** A small picture with some detail in it, as a PNG (lossless, so its pixels are exactly what we put in). */
async function picture(seed = 1): Promise<Buffer> {
  const w = 64, h = 48;
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7 * seed + (i >> 5)) & 0xff;
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
}

describe("pixelHashOf", () => {
  it("is the same for the same pixels with and without the file's details", async () => {
    const plain = await picture();
    const tagged = await sharp(plain)
      .withExif({ IFD0: { Make: "Pixel", Model: "8", DateTime: "2024:05:06 07:08:09" } })
      .png()
      .toBuffer();
    expect(Buffer.compare(plain, tagged)).not.toBe(0);
    const a = await pixelHashOf(plain);
    expect(a).toMatch(/^v1:[0-9a-f]{64}$/);
    expect(await pixelHashOf(tagged)).toBe(a);
  });

  it("is the same for a JPEG whose details were cut out of the file, as a website or messenger does", async () => {
    const jpeg = await sharp(await picture()).jpeg({ quality: 90 }).withExif({ IFD0: { Make: "Pixel", DateTime: "2024:05:06 07:08:09" } }).toBuffer();
    const stripped = withoutApp1(jpeg);
    expect(stripped.length).toBeLessThan(jpeg.length);
    expect((await sharp(stripped).metadata()).exif).toBeUndefined();
    expect(await pixelHashOf(stripped)).toBe(await pixelHashOf(jpeg));
  });

  it("differs for a resized or re-saved copy", async () => {
    const plain = await picture();
    const resized = await sharp(plain).resize(32).png().toBuffer();
    const resaved = await sharp(plain).jpeg({ quality: 80 }).toBuffer();
    const a = await pixelHashOf(plain);
    expect(await pixelHashOf(resized)).not.toBe(a);
    expect(await pixelHashOf(resaved)).not.toBe(a);
    expect(await pixelHashOf(await picture(3))).not.toBe(a);
  });

  it("differs when the same pixels are meant to be turned another way", async () => {
    const plain = await picture();
    const turned = await sharp(plain).withMetadata({ orientation: 6 }).jpeg({ quality: 100 }).toBuffer();
    const upright = await sharp(plain).withMetadata({ orientation: 1 }).jpeg({ quality: 100 }).toBuffer();
    expect(await pixelHashOf(turned)).not.toBe(await pixelHashOf(upright));
  });

  it("has no fingerprint for something that is not a picture", async () => {
    expect(await pixelHashOf(Buffer.from("not a picture"))).toBeNull();
  });
});

