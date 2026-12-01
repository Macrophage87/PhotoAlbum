import { diskSpace, freeSpaceFloor } from "@/lib/health/status";

/** What a member is told when the album's disk is full: what happened, and who can put it right. */
export const ALBUM_FULL = "The album's storage is full, so nothing more can be added right now. Tell the family member who looks after the album.";

/**
 * Whether there is room on the photo disk for `bytes` more (the size an upload declares; 0 when it does not say),
 * keeping the album's floor free (see `freeSpaceFloor`) so the database and the job queue can still write. Answers
 * yes when the disk cannot be read: that is for the Admin page to report, not a reason to turn every upload away.
 */
export async function roomFor(bytes: number): Promise<boolean> {
  const { freeBytes, totalBytes } = await diskSpace();
  if (freeBytes === null) return true;
  return freeBytes - Math.max(0, bytes || 0) >= freeSpaceFloor(totalBytes);
}

/** The answer to an upload refused for want of room: 507 Insufficient Storage, with ALBUM_FULL as its error. */
export async function refuseWhenFull(request: Request): Promise<Response | null> {
  const declared = Number(request.headers.get("content-length"));
  if (await roomFor(Number.isFinite(declared) ? declared : 0)) return null;
  console.warn("[storage] an upload was refused: the photo disk is nearly full");
  return Response.json({ error: ALBUM_FULL, full: true }, { status: 507 });
}
