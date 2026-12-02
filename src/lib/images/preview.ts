import { randomUUID } from "node:crypto";
import { rename, rm, stat, utimes } from "node:fs/promises";
import type { Readable } from "node:stream";
import sharp from "sharp";
import { storage } from "@/lib/storage";
import { editsTag, type VisitorCopyItem } from "./visitor-copy";

/** Link-preview JPEGs are read by crawlers, not people; this is plenty and keeps the card inside every size limit. */
const PREVIEW_QUALITY = 82;
/** At most this many made at once in one process; the rest wait. A loop of requests cannot take every core. */
const AT_ONCE = 2;

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  return Buffer.concat(chunks);
}

/**
 * The same picture the album shows, re-encoded as JPEG for a link preview.
 *
 * Everything stored here is WebP, which is smaller and which every browser has drawn for years. What draws link
 * previews is not a browser: Facebook, Messenger and WhatsApp read the card's picture with their own crawlers, and
 * those still show nothing at all for a WebP `og:image`. So the card gets a format from 2005. The same address is
 * every slide of a cast slideshow and each picture in the weekly email, so the JPEG is made once, the first time it
 * is asked for, and kept beside the medium copy under a name that says what it was made from (see `previewKey`);
 * the hourly sweep clears it out like the visitor and television copies.
 */
export async function jpegPreview(key: string): Promise<Buffer> {
  const store = storage();
  const local = store.localPath?.(key);
  const input = local ?? (await readAll((await store.getStream(key)).stream));
  // The quick encoder: mozjpeg's few per cent smaller file costs several times the time of a small server's core.
  return sharp(input).jpeg({ quality: PREVIEW_QUALITY }).toBuffer();
}

/** Where an item's preview JPEG is kept: named for the picture it was made from, so a changed picture is never served. */
export function previewKey(item: VisitorCopyItem): string {
  return `${item.storageKey}/preview-${item.imageVersion}-${editsTag(item.edits)}.jpg`;
}

/** A copy not served for this long is touched again when it is, so the sweep can tell copies nobody looks at. */
const TOUCH_AFTER_MS = 24 * 3600_000;

/** Mark a kept copy as just served (at most once a day), so the sweep's age-out keeps the ones in use. */
export async function touchServed(file: string): Promise<void> {
  const s = await stat(file).catch(() => null);
  if (s && Date.now() - s.mtimeMs > TOUCH_AFTER_MS) await utimes(file, new Date(), new Date()).catch(() => undefined);
}

let running = 0;
const waiting: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

const making = new Map<string, Promise<string>>();

/**
 * The key of the item's preview JPEG, made from `sourceKey` (its medium copy, or a clip's poster) when it is not
 * there yet. Two requests together share one making; a store with no files on this machine gets null, and the caller
 * makes one for the request instead.
 */
export async function cachedJpegPreview(item: VisitorCopyItem, sourceKey: string): Promise<string | null> {
  const store = storage();
  const key = previewKey(item);
  const file = store.localPath?.(key);
  if (!file) return null;
  if (await stat(file).then((s) => s.isFile(), () => false)) {
    await touchServed(file);
    return key;
  }
  const pending =
    making.get(key) ??
    limited(async () => {
      // Named as the sweep knows a half-written copy (see VISITOR_FILE), so one left by a crash is cleared with the rest.
      const tmp = `${file.replace(/\.jpg$/, "")}.${randomUUID()}.tmp`;
      try {
        await sharp(store.localPath!(sourceKey)).jpeg({ quality: PREVIEW_QUALITY }).toFile(tmp);
        await rename(tmp, file);
        return key;
      } finally {
        await rm(tmp, { force: true });
      }
    }).finally(() => making.delete(key));
  making.set(key, pending);
  return pending;
}
