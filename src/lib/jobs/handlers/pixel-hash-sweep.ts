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
 *
 * A photograph is marked NO_PIXEL_HASH only once its file is on the disk: a file that cannot be had right now (S3 or
 * the disk failing for a while) is left for a later run. The mark goes on before the pixels are decoded and the
 * fingerprint replaces it after, so a picture that takes the server down with it is not tried again every ten
 * minutes.
 */
export async function pixelHashSweep(signal?: AbortSignal, now = Date.now()): Promise<number> {
  for (const [id, until] of later) if (until <= now) later.delete(id);
  const rows = await db.photo.findMany({
    where: { pixelHash: null, kind: "PHOTO", status: "READY", trashedAt: null, ...(later.size ? { id: { notIn: [...later.keys()] } } : {}) },
    orderBy: { createdAt: "desc" },
    take: PIXEL_HASH_BATCH,
    select: { id: true, storageKey: true, originalPath: true, mimeType: true, originalName: true },
  });
  const store = storage();
  let done = 0;
  for (const p of rows) {
    signal?.throwIfAborted();
    done += await withHeavyLock(async () => {
      let local: string | undefined;
      try {
        local = await localFileOf(store, p.originalPath);
      } catch (err) {
        // In neither place at all: there is nothing to come back for.
        if ((err as { code?: string } | null)?.code === "ENOENT") return (await db.photo.updateMany({ where: { id: p.id, pixelHash: null }, data: { pixelHash: NO_PIXEL_HASH } })).count;
        return tryLater(p.id, now, err);
      }
      if (!local) return 0;
      // Only where nothing has written one meanwhile (processing it again does).
      if (!(await db.photo.updateMany({ where: { id: p.id, pixelHash: null }, data: { pixelHash: NO_PIXEL_HASH } })).count) return 0;
      let hash: string | null;
      try {
        // The same source processing reads, so an upload's fingerprint and this one agree.
        const source = isHeic(p.mimeType, p.originalName) ? await heicSource(store, p.storageKey, local) : local;
        hash = await pixelHashOf(source, signal);
      } catch (err) {
        // Stopped, or the disk failing while the file was read: not the picture's fault, so it is tried again.
        if (signal?.aborted || isIoError(err)) {
          await db.photo.updateMany({ where: { id: p.id, pixelHash: NO_PIXEL_HASH }, data: { pixelHash: null } });
          if (signal?.aborted) throw err;
          return tryLater(p.id, now, err);
        }
        console.error(`[pixel-hash] ${p.id}`, err instanceof Error ? err.message : err);
        hash = null;
      }
      if (hash) await db.photo.updateMany({ where: { id: p.id, pixelHash: NO_PIXEL_HASH }, data: { pixelHash: hash } });
      return 1;
    }, signal);
  }
  return done;
}

/** How long a photograph whose file could not be had is passed over, so the ones behind it are not held up. */
export const PIXEL_HASH_RETRY_MS = 6 * 60 * 60_000;
/** Photographs passed over until then (this process only: a restart simply tries them again). */
const later = new Map<string, number>();

function tryLater(id: string, now: number, err: unknown): 0 {
  console.error(`[pixel-hash] ${id}: its original could not be read just now`, err instanceof Error ? err.message : err);
  later.set(id, now + PIXEL_HASH_RETRY_MS);
  return 0;
}

/** An error from the operating system (a read that failed, a disk that is full), rather than from decoding. */
function isIoError(err: unknown): boolean {
  return typeof (err as { syscall?: unknown } | null)?.syscall === "string";
}
