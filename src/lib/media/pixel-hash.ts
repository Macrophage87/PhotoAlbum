import { createHash } from "node:crypto";
import sharp, { type OutputInfo } from "sharp";
import { LARGE_PICTURE_PIXELS } from "@/lib/images/renditions";

/**
 * A second fingerprint for a photograph, one that ignores everything a file carries besides its picture.
 *
 * The same photo often reaches the album twice in different wrappers: put in through a website that stripped its
 * date and place, then sent again from the phone with them. The bytes differ, so the file's own hash (`contentHash`)
 * cannot tell; the pixels do not. This is the sha256 of the decoded pixels, at full size, with the way the picture
 * is meant to be turned (its orientation) and its shape mixed in. Only an exact match means "the same picture":
 * a copy that was resized or saved again as a JPEG has different pixels and a different value, and nothing here
 * ever treats a merely similar picture as the same one.
 *
 * The decoded pixels are held in memory whole while they are hashed (sharp hands them over as one buffer, width x
 * height x 3 or 4 bytes: 150 MB for a 50-megapixel photo), so a picture past PIXEL_HASH_MAX_PIXELS is not
 * fingerprinted at all. That keeps one at most about 400 MB, the same size of picture processing renders outside the
 * heavy lock, and it only ever costs a missed match on a giant panorama. The orientation is mixed into the hash
 * rather than applied to the pixels, which is the form the existing values were made in: equal values still mean
 * equal upright pictures. A copy whose turn was written into the pixels themselves is not matched to one that is
 * turned by its tag, which can only cost a missed match, never a wrong one.
 *
 * `source` is what processing reads: the original file, or for a HEIC the JPEG made from it (sharp cannot always
 * decode HEIC itself). Returns null for anything sharp cannot decode, or too large to hold; the caller simply has
 * no fingerprint.
 */
export const PIXEL_HASH_VERSION = "v1";
/** The largest picture fingerprinted: the size past which processing renders a picture only under the heavy lock. */
export const PIXEL_HASH_MAX_PIXELS = LARGE_PICTURE_PIXELS;

export async function pixelHashOf(source: string | Buffer, signal?: AbortSignal): Promise<string | null> {
  try {
    const meta = await sharp(source).metadata();
    if (!meta.width || !meta.height) return null;
    // Read from the header, before a single pixel is decoded. An animation's or a multi-page file's height here is
    // its first frame's, which is all that is decoded below.
    if (meta.width * meta.height > PIXEL_HASH_MAX_PIXELS) return null;
    // Only the first frame of an animation or a multi-page file, which is what the album shows.
    const pipeline = sharp(source, { sequentialRead: true }).raw();
    const hash = createHash("sha256");
    let width = 0, height = 0, channels = 0;
    pipeline.on("info", (info: OutputInfo) => {
      width = info.width;
      height = info.height;
      channels = info.channels;
    });
    const body = createHash("sha256");
    for await (const chunk of pipeline) {
      signal?.throwIfAborted();
      body.update(chunk as Buffer);
    }
    // The header goes in after the pixels have been read, from what the decoder actually gave.
    hash.update(`${PIXEL_HASH_VERSION}:${normalOrientation(meta.orientation)}:${width || meta.width}x${height || meta.height}:${channels || meta.channels}:`);
    hash.update(body.digest());
    return `${PIXEL_HASH_VERSION}:${hash.digest("hex")}`;
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

/** Orientation 1 (or none at all) is upright; 2 to 8 are the turns and mirrors EXIF names. */
export function normalOrientation(orientation: number | undefined): number {
  return orientation && orientation >= 1 && orientation <= 8 ? orientation : 1;
}
