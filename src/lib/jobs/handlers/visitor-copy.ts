import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { localFileOf, storage } from "@/lib/storage";
import { editsOf } from "@/lib/images/edits";
import { heicSource, isHeic } from "@/lib/images/heic";
import { findVisitorCopy, forgetVisitorFiles, planVisitorCopy, renderVisitorCopy, visitorStem } from "@/lib/images/visitor-copy";
import { planTvCopy, renderTvCopy, tvStem } from "@/lib/images/tv-copy";
import type { Renditions } from "@/lib/images/renditions";
import { forgetFilesIfGone } from "@/lib/storage/sweep";
import { withHeavyLock } from "../heavy-lock";
import { publicScanCopy } from "@/lib/scans/public-copy";
import type { VisitorCopyJob } from "../queues";

/**
 * Make a photograph's full-size copy for visitors (see `lib/images/visitor-copy`), one at a time and under the heavy
 * lock: however large the picture, only one is being made at once. Writes nothing on the row: the copy is a file
 * beside the original, named for the picture it was made from, written under a name of its own and moved into place
 * whole. Older copies go, with the notes and half-written files of older makings; once it is there, so does
 * anything else of the same picture's.
 */
export async function makeVisitorCopy(job: VisitorCopyJob, signal?: AbortSignal): Promise<void> {
  if (job.tv) return makeTvCopy(job, signal);
  if (job.scan) return makeScanCopy(job, signal);
  const photo = await db.photo.findUnique({ where: { id: job.photoId }, select: { id: true, kind: true, storageKey: true, originalPath: true, originalName: true, mimeType: true, edits: true, imageVersion: true, renditions: true } });
  // Gone, or changed since it was asked for: whoever asks about the picture as it is now queues that one. An edited
  // photo is still copied (it may be waiting on its re-render), but one that is not processed yet has nothing to show.
  if (!photo || photo.kind !== "PHOTO" || !photo.renditions || photo.imageVersion !== job.imageVersion) return;
  const store = storage();
  if (await findVisitorCopy(photo)) return;
  const local = await localFileOf(store, photo.originalPath);
  if (!local) return;
  // What was made of the picture before it last changed is never looked for again, and a making that died part-way
  // left what it was writing.
  await forgetVisitorFiles(photo.storageKey, photo.imageVersion);

  const stem = visitorStem(photo);
  const tmp = `${stem}.${randomUUID()}.tmp`;
  let kept: string | null;
  try {
    kept = await withHeavyLock(async () => {
      // The picture may have changed while this waited its turn.
      if ((await db.photo.findUnique({ where: { id: photo.id }, select: { imageVersion: true } }))?.imageVersion !== photo.imageVersion) return null;
      const edits = editsOf(photo.edits);
      // A HEIC is decoded as its renditions were: sharp cannot read one, and the file's own bytes are never passed on.
      const input = isHeic(photo.mimeType, photo.originalName) ? await heicSource(store, photo.storageKey, local) : local;
      const plan = await planVisitorCopy(input, edits);
      if (!plan) {
        await store.putBuffer(`${stem}.withheld`, Buffer.from("too big to copy safely"));
        return `${stem}.withheld`;
      }
      signal?.throwIfAborted();
      // Straight into the item's folder, which is there while the item is: deleted meanwhile, the write fails
      // rather than making the folder again.
      await renderVisitorCopy(input, edits, plan, store.localPath!(tmp));
      signal?.throwIfAborted();
      await store.move(tmp, `${stem}.${plan.ext}`);
      return `${stem}.${plan.ext}`;
    }, signal);
  } catch (err) {
    await store.delete(tmp).catch(() => undefined);
    // Deleted for good while it was being made: nothing to note, and nothing to try again.
    if (await forgetFilesIfGone(photo.id)) return;
    // Noted, so visitors asking meanwhile are given the largest rendition rather than queueing it again and again;
    // pg-boss still retries it a couple of times.
    await store.putBuffer(`${stem}.failed`, Buffer.from(String(err).slice(0, 500))).catch(() => undefined);
    throw err;
  }
  if (kept === null || (await forgetFilesIfGone(photo.id))) return;
  await forgetVisitorFiles(photo.storageKey, photo.imageVersion, kept);
}

/**
 * Make a photograph's copy for a 4K television (see `lib/images/tv-copy`), the same careful way: one at a time under
 * the heavy lock, written under a name of its own and moved into place whole, with a note left when it cannot or
 * need not be made. An edited photo's is made from its edited full size, which has the edits on it already; any
 * other from the file as uploaded, fetched back first where originals are kept in S3.
 */
export async function makeTvCopy(job: VisitorCopyJob, signal?: AbortSignal): Promise<void> {
  const photo = await db.photo.findUnique({ where: { id: job.photoId }, select: { id: true, kind: true, storageKey: true, originalPath: true, originalName: true, mimeType: true, edits: true, imageVersion: true, renditions: true } });
  if (!photo || photo.kind !== "PHOTO" || !photo.renditions || photo.imageVersion !== job.imageVersion) return;
  const store = storage();
  const stem = tvStem(photo);
  if ((await store.exists(`${stem}.jpg`)) || (await store.exists(`${stem}.withheld`))) return;
  const edits = editsOf(photo.edits);
  const full = (photo.renditions as Renditions | null)?.full?.key;
  // Edited, and its edited full size not written yet: the re-render is on its way, and it is asked for again then.
  if (edits && !full) return;
  const local = await localFileOf(store, full ?? photo.originalPath);
  if (!local) return;

  const tmp = `${stem}.${randomUUID()}.tmp`;
  let kept: string | null;
  try {
    kept = await withHeavyLock(async () => {
      if ((await db.photo.findUnique({ where: { id: photo.id }, select: { imageVersion: true } }))?.imageVersion !== photo.imageVersion) return null;
      const input = !full && isHeic(photo.mimeType, photo.originalName) ? await heicSource(store, photo.storageKey, local) : local;
      if (!(await planTvCopy(input))) {
        await store.putBuffer(`${stem}.withheld`, Buffer.from("the medium copy serves"));
        return `${stem}.withheld`;
      }
      signal?.throwIfAborted();
      await renderTvCopy(input, store.localPath!(tmp));
      signal?.throwIfAborted();
      await store.move(tmp, `${stem}.jpg`);
      return `${stem}.jpg`;
    }, signal);
  } catch (err) {
    await store.delete(tmp).catch(() => undefined);
    if (await forgetFilesIfGone(photo.id)) return;
    await store.putBuffer(`${stem}.failed`, Buffer.from(String(err).slice(0, 500))).catch(() => undefined);
    throw err;
  }
  if (kept === null || (await forgetFilesIfGone(photo.id))) return;
  await forgetVisitorFiles(photo.storageKey, photo.imageVersion, kept);
}

/** A scan's cleaned model for visitors, made here rather than in a visitor's request, one at a time under the lock. */
async function makeScanCopy(job: VisitorCopyJob, signal?: AbortSignal): Promise<void> {
  const scan = await db.photo.findUnique({ where: { id: job.photoId }, select: { id: true, kind: true, storageKey: true, originalPath: true, scanFormat: true, status: true } });
  if (!scan || scan.kind !== "SCAN" || scan.status !== "READY") return;
  await withHeavyLock(() => publicScanCopy(scan), signal);
}
