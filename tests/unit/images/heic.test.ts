import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { heicToJpegBuffer, HeicTooLargeError, setHeicDecoderForTests } from "@/lib/images/heic";

/** Bytes sharp cannot read, so the fallback decoder is what runs. */
async function notAnImage(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "heic-"));
  const file = path.join(dir, "photo.heic");
  await writeFile(file, Buffer.alloc(64, 7));
  return file;
}

describe("HEIC pictures sharp cannot read", () => {
  afterEach(() => setHeicDecoderForTests(null));

  it("are decoded in a thread of their own, and a bad file comes back as an error rather than a crash", async () => {
    await expect(heicToJpegBuffer(await notAnImage())).rejects.toThrow(/HEIC/);
  });

  it("are made into a JPEG of the decoded pixels", async () => {
    setHeicDecoderForTests(async () => ({ width: 4, height: 2, data: new Uint8ClampedArray(4 * 2 * 4).fill(200) }));
    const jpeg = await heicToJpegBuffer(await notAnImage());
    const meta = await sharp(jpeg).metadata();
    expect(meta.format).toBe("jpeg");
    expect([meta.width, meta.height]).toEqual([4, 2]);
  });

  it("are decoded one at a time, however many arrive together", async () => {
    let running = 0;
    let most = 0;
    setHeicDecoderForTests(async () => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 20));
      running--;
      return { width: 1, height: 1, data: new Uint8ClampedArray(4) };
    });
    const file = await notAnImage();
    await Promise.all([heicToJpegBuffer(file), heicToJpegBuffer(file), heicToJpegBuffer(file)]);
    expect(most).toBe(1);
  });

  it("keep going after one fails", async () => {
    setHeicDecoderForTests(async () => {
      throw new HeicTooLargeError(30_000, 30_000);
    });
    const file = await notAnImage();
    await expect(heicToJpegBuffer(file)).rejects.toBeInstanceOf(HeicTooLargeError);
    setHeicDecoderForTests(async () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }));
    await expect(heicToJpegBuffer(file)).resolves.toBeInstanceOf(Buffer);
  });
});
