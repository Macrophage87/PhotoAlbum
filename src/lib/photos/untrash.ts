import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/boss";
import { QUEUES } from "@/lib/jobs/queues";
import type { ViewerUser } from "@/lib/auth/viewer";

/**
 * How long a member may take back their own "Move to trash". Long enough for "oh no, not that one" the next
 * morning; after it, what is in the trash is the admin's to decide, as before.
 */
export const UNDO_WINDOW_MS = 24 * 3600_000;

/** What of `ids` this member may take out of the trash themselves: what they put there within the day; for an admin, anything. */
export function undoableWhere(user: Pick<ViewerUser, "id" | "role">, ids: string[], now = new Date()) {
  const inTrash = { id: { in: ids }, trashedAt: { not: null } };
  if (user.role === "ADMIN") return inTrash;
  return { ...inTrash, trashedById: user.id, trashedAt: { gte: new Date(now.getTime() - UNDO_WINDOW_MS) } };
}

/** Whether this one item is the member's to take back out of the trash now. */
export function canUndoTrash(user: Pick<ViewerUser, "id" | "role">, photo: { trashedAt: Date | null; trashedById: string | null }, now = new Date()): boolean {
  if (!photo.trashedAt) return false;
  if (user.role === "ADMIN") return true;
  return photo.trashedById === user.id && now.getTime() - photo.trashedAt.getTime() <= UNDO_WINDOW_MS;
}

/**
 * Put items back exactly as they were, as the admin's restore does: the trash keeps the record and the file, so
 * nothing has to be rebuilt. Answers how many came back.
 */
export async function untrash(user: Pick<ViewerUser, "id" | "role">, ids: string[]): Promise<number> {
  const where = undoableWhere(user, ids);
  const trips = await db.photo.findMany({ where: { ...where, tripId: { not: null } }, select: { tripId: true }, distinct: ["tripId"] });
  const r = await db.photo.updateMany({ where, data: { trashedAt: null, trashedById: null, trashReason: null, trashNote: null } });
  // A track deleted while they were in the trash took back the positions it gave them; place them from what is left.
  for (const { tripId } of trips) {
    await enqueue(QUEUES.geotagPhotos, { tripId: tripId! }, { singletonKey: `geotag:${tripId}`, singletonSeconds: 10, singletonNextSlot: true }).catch((err) => {
      console.error(`[trash] could not queue geotagging for trip ${tripId} after an undo`, err);
    });
  }
  return r.count;
}
