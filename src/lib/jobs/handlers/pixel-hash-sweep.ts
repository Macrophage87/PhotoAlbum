import { db } from "@/lib/db";
import { localFileOf, storage } from "@/lib/storage";
import { heicSource, isHeic } from "@/lib/images/heic";
import { pixelHashOf } from "@/lib/media/pixel-hash";
import { withHeavyLock } from "../heavy-lock";

/** How many photographs one run fingerprints: a few, every ten minutes, so a small server hardly notices. */
export const PIXEL_HASH_BATCH = 12;
/** What a photograph whose pixels could not be read is marked with, so the sweep does not ask again; it matches nothing. */
export const NO_PIXEL_HASH = "none";

/**
 * Work out the pixel fingerprint (src/lib/media/pixel-hash.ts) for photographs that came in before the album kept
 * one, newest first, a handful at a time and one at a time, under the same lock as the other heavy work. It only
 * records the fingerprint: two photographs already in the album are never merged because of it, but a picture sent
 * again later is recognised. An original kept only in S3 is fetched back for the moment (as any re-render does).
 */
export async function pixelHashSweep(signal?: AbortSignal): Promise<number> {
  const rows = await db.photo.findMany({
    where: { pixelHash: null, kind: "PHOTO", status: "READY", trashedAt: null },
    orderBy: { createdAt: "desc" },
    take: PIXEL_HASH_BATCH,
    select: { id: true, storageKey: true, originalPath: true, mimeType: true, originalName: true },
  });
  const store = storage();
  let done = 0;
  for (const p of rows) {
    signal?.throwIfAborted();
    const hash = await withHeavyLock(async () => {
      const local = await localFileOf(store, p.originalPath).catch(() => undefined);
      if (!local) return NO_PIXEL_HASH;
      // The same source processing reads, so an upload's fingerprint and this one agree.
      const source = isHeic(p.mimeType, p.originalName) ? await heicSource(store, p.storageKey, local) : local;
      return (await pixelHashOf(source, signal)) ?? NO_PIXEL_HASH;
    }, signal).catch((err) => {
      if (signal?.aborted) throw err;
      console.error(`[pixel-hash] ${p.id}`, err instanceof Error ? err.message : err);
      return NO_PIXEL_HASH;
    });
    // Only where nothing has written one meanwhile (processing it again does).
    done += (await db.photo.updateMany({ where: { id: p.id, pixelHash: null }, data: { pixelHash: hash } })).count;
  }
  return done;
}
