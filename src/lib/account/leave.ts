import { db } from "@/lib/db";
import { enqueue } from "@/lib/jobs/boss";
import { QUEUES } from "@/lib/jobs/queues";
import { deleteTrackAndItsPositions } from "@/lib/tracks/remove";

/**
 * A member asking to leave the album, from Your account. Nothing is removed by asking: the admins are told (as a
 * note, which every admin is emailed and which waits on the Admin page's notes), and the request waits on the Admin
 * page with what the member chose for what they added. An admin then carries it out: their photos put in the trash
 * and their routes deleted when they asked for that (`removeUploadsOf`), and the member removed as any member is.
 */
export type LeaveChoice = "keep" | "remove";

export function leaveMessage(choice: LeaveChoice): string {
  return [
    "I would like to be removed from the family album.",
    "",
    choice === "keep"
      ? "My photos, videos and routes: please KEEP them in the album for the family."
      : "My photos, videos and routes: please REMOVE them from the album.",
    "",
    "(Sent from Your account. The request is on the Admin page, under Requests to leave.)",
  ].join("\n");
}

export async function requestToLeave(user: { id: string; name: string | null; email: string }, choice: LeaveChoice): Promise<void> {
  const keepUploads = choice === "keep";
  await db.leaveRequest.upsert({ where: { userId: user.id }, create: { userId: user.id, keepUploads }, update: { keepUploads, createdAt: new Date() } });
  // Told the way a note is: every admin emailed, and kept on the notes page. A member's note is never held back by the day's cap.
  const note = await db.visitorNote.create({
    data: { name: user.name?.trim() || user.email.split("@")[0], email: user.email, message: leaveMessage(choice), clientHash: `member:${user.id}` },
    select: { id: true },
  });
  await enqueue(QUEUES.mailVisitorNote, { noteId: note.id, member: true }).catch((err) => {
    console.error("[account] could not queue the email about a request to leave; it is on the Admin page", err instanceof Error ? err.message : err);
  });
}

export async function withdrawLeaveRequest(userId: string): Promise<void> {
  await db.leaveRequest.deleteMany({ where: { userId } });
}

export async function leaveRequestOf(userId: string) {
  return db.leaveRequest.findUnique({ where: { userId } });
}

/** Every request waiting, with who asked, for the Admin page. */
export async function leaveRequests() {
  const rows = await db.leaveRequest.findMany({ orderBy: { createdAt: "asc" } });
  if (!rows.length) return [];
  const users = await db.user.findMany({ where: { id: { in: rows.map((r) => r.userId) } }, select: { id: true, name: true, email: true, _count: { select: { photos: { where: { trashedAt: null } } } } } });
  const byId = new Map(users.map((u) => [u.id, u]));
  return rows.flatMap((r) => {
    const u = byId.get(r.userId);
    return u ? [{ userId: u.id, name: u.name, email: u.email, keepUploads: r.keepUploads, createdAt: r.createdAt, photos: u._count.photos }] : [];
  });
}

/**
 * What a member who asked for their things to go added: their photographs and clips put in the trash (out of the
 * album at once, for an admin to delete for good from the trash), and their recorded routes deleted, along with the
 * positions those routes gave photographs. Returns how many of each.
 */
export async function removeUploadsOf(memberId: string, adminId: string): Promise<{ photos: number; routes: number }> {
  const photos = await db.photo.updateMany({
    where: { uploaderId: memberId, trashedAt: null },
    data: { trashedAt: new Date(), trashedById: adminId, trashReason: "SOMEONE_ASKED", trashNote: "Its uploader asked to leave the album and for their things to be removed." },
  });
  const tracks = await db.track.findMany({ where: { uploaderId: memberId }, select: { id: true } });
  for (const t of tracks) await deleteTrackAndItsPositions(t.id);
  return { photos: photos.count, routes: tracks.length };
}
