import { db } from "@/lib/db";
import { isAdmin, type Editor } from "@/lib/auth/ownership";
import type { Viewer } from "@/lib/auth/viewer";
import { uploaderLabel } from "@/components/photos/toGrid";

/**
 * Family comments on a photograph: who is in it, or a memory of it. They are the family's alone. Only a signed-in
 * member (in a browser, or the phone app with its token) reads or writes them; a visitor, a share link's holder and a
 * member previewing a share page never get them, and nothing outside this file and its routes reads the table — no
 * share or public page, no search, no link preview, no slideshow, and never the AI helper — so a name written in one
 * cannot leave the family that way.
 *
 * Anyone in the family may comment on any photograph, as anyone may see it: a comment is the commenter's own words,
 * not a change to the uploader's account of the photo. Only whoever wrote a comment changes or deletes it, and
 * admins, as with everything else in the album. A member being removed changes nothing. When a member's account
 * goes, what they wrote stays as a former member's (the foreign key empties its author; see remove-member.ts); when a
 * photograph is deleted for good its comments go with it, and while it is in the trash they stay, unchanged, for
 * when it comes back.
 */

export const COMMENT_MAX = 2000;

export type PhotoCommentView = {
  id: string;
  body: string;
  /** The member's name as the album shows it elsewhere ("Uploaded by …"), or "A former member" once their account has gone. */
  author: string;
  mine: boolean;
  /** Whether this member may change or delete it: whoever wrote it, and admins. */
  canChange: boolean;
  createdAt: string;
  editedAt: string | null;
};

export type PhotoComments = {
  photoId: string;
  comments: PhotoCommentView[];
  /** False while the photograph is in the trash: its comments are kept, but nothing new is added until it is back. */
  canAdd: boolean;
};

export class CommentError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export const NOT_YOUR_COMMENT = "Only the family member who wrote this comment, or an admin, can change it.";
const MEMBERS_ONLY = "Comments are for signed-in family members.";

/** The member asking, or a refusal: comments are never anybody else's to read. */
export function commenter(viewer: Viewer): Editor & { name: string | null; email: string } {
  if (viewer.kind !== "user") throw new CommentError(MEMBERS_ONLY, 401);
  return viewer.user;
}

/** Whoever wrote it, and admins; never a member being removed, and nobody for a comment whose author has gone but admins. */
export function canChangeComment(user: Editor | null, comment: { authorId: string | null }): boolean {
  return Boolean(user) && !user!.removingAt && (isAdmin(user!) || (comment.authorId !== null && comment.authorId === user!.id));
}

/**
 * The words as typed, with Windows line endings made plain, any other control character dropped, and no more than
 * two blank lines in a row. An empty comment, or one past the limit, is refused in plain words.
 */
export function cleanComment(raw: unknown): string {
  const body = (typeof raw === "string" ? raw : "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!body) throw new CommentError("Please write a comment first.", 400);
  if (body.length > COMMENT_MAX) throw new CommentError("Please keep a comment under 2,000 characters.", 400);
  return body;
}

const select = { id: true, body: true, authorId: true, createdAt: true, editedAt: true, author: { select: { name: true, email: true } } } as const;
type Row = { id: string; body: string; authorId: string | null; createdAt: Date; editedAt: Date | null; author: { name: string | null; email: string } | null };

function view(user: Editor, c: Row): PhotoCommentView {
  return {
    id: c.id,
    body: c.body,
    author: c.author ? uploaderLabel(c.author.name, c.author.email) : "A former member",
    mine: c.authorId === user.id,
    canChange: canChangeComment(user, c),
    createdAt: c.createdAt.toISOString(),
    editedAt: c.editedAt?.toISOString() ?? null,
  };
}

async function loadPhoto(photoId: string): Promise<{ id: string; trashedAt: Date | null }> {
  const photo = await db.photo.findUnique({ where: { id: photoId }, select: { id: true, trashedAt: true } });
  if (!photo) throw new CommentError("That photo is not in the album.", 404);
  return photo;
}

/** How many of a photograph's comments are read at once: the newest ones. */
export const MOST_COMMENTS = 200;

/** A photograph's comments, oldest first, as this member may act on them. */
export async function readComments(viewer: Viewer, photoId: string): Promise<PhotoComments> {
  const user = commenter(viewer);
  const photo = await loadPhoto(photoId);
  // The newest ones, should a photograph ever gather more than a page or a phone can show at once; still oldest first.
  const newest = await db.photoComment.findMany({ where: { photoId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: MOST_COMMENTS, select });
  const rows = newest.reverse();
  return { photoId, comments: rows.map((c) => view(user, c)), canAdd: !photo.trashedAt && !user.removingAt };
}

/** Adds this member's comment, and answers as readComments does. */
export async function addComment(viewer: Viewer, photoId: string, raw: unknown): Promise<PhotoComments> {
  const user = commenter(viewer);
  const photo = await loadPhoto(photoId);
  if (user.removingAt) throw new CommentError(NOT_YOUR_COMMENT, 403);
  if (photo.trashedAt) throw new CommentError("This photo is in the trash, so it cannot take new comments until it is restored.", 409);
  await db.photoComment.create({ data: { photoId, authorId: user.id, body: cleanComment(raw) } });
  return readComments(viewer, photoId);
}

async function loadComment(photoId: string, commentId: string) {
  const comment = await db.photoComment.findUnique({ where: { id: commentId }, select: { id: true, photoId: true, authorId: true, body: true, photo: { select: { trashedAt: true } } } });
  // A comment asked for under another photograph's address is not there.
  if (!comment || comment.photoId !== photoId) throw new CommentError("That comment is not there any more.", 404);
  return comment;
}

/** Changes the words of a comment: its writer's, or an admin's to change. */
export async function editComment(viewer: Viewer, photoId: string, commentId: string, raw: unknown): Promise<PhotoComments> {
  const user = commenter(viewer);
  const comment = await loadComment(photoId, commentId);
  if (!canChangeComment(user, comment)) throw new CommentError(NOT_YOUR_COMMENT, 403);
  if (comment.photo.trashedAt) throw new CommentError("This photo is in the trash, so its comments cannot be changed until it is restored.", 409);
  const body = cleanComment(raw);
  // Saved with the same words, nothing was edited, so it is not marked as edited.
  if (body !== comment.body) await db.photoComment.update({ where: { id: commentId }, data: { body, editedAt: new Date() } });
  return readComments(viewer, photoId);
}

/** Deletes a comment for good: its writer's, or an admin's to delete, in the trash or out of it. */
export async function deleteComment(viewer: Viewer, photoId: string, commentId: string): Promise<PhotoComments> {
  const user = commenter(viewer);
  const comment = await loadComment(photoId, commentId);
  if (!canChangeComment(user, comment)) throw new CommentError(NOT_YOUR_COMMENT, 403);
  await db.photoComment.delete({ where: { id: commentId } });
  return readComments(viewer, photoId);
}
