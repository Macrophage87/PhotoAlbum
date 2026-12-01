import type { Db } from "@/lib/db";
import { generateToken, hashToken } from "./tokens";

/**
 * A phone's sign-in for the album's app. Unlike a browser's cookie it is not sent by itself, so it cannot be used
 * by a page somebody else wrote (no cross-site forgery to guard against); the other side of that is that it has to
 * be asked for explicitly. Only the routes the app calls ask (getApiViewer in viewer.ts): the upload and its status, the songs (/api/music),
 * everything under /api/v1, and the pictures themselves (/api/photos/[id]/[size]). Pages and Server Actions stay
 * with the browser's session, and so do the website's admin pages.
 *
 * The token stands for its member in full on those routes, role included. The family asked for the app to do what
 * the website does, so an admin's phone can do an admin's things wherever /api/v1 offers them: delete a trip or a
 * collection for good (/api/v1/album/arrange/delete), arrange, share or take photos off a trip that somebody else
 * made, edit or trash anybody's item, change or delete anybody's comment. A lost admin's phone is therefore worth
 * signing out at once, from the account page; a token left unused for DEVICE_TOKEN_IDLE_MS stops working by itself.
 */

/** Left unused this long, a phone's token is no longer honoured: a phone lost in a drawer is not a way in forever. */
export const DEVICE_TOKEN_IDLE_MS = 180 * 24 * 60 * 60 * 1000;
/** How stale `lastUsedAt` may get before a request writes it again; an upload of 200 photos is not 200 writes. */
export const DEVICE_TOKEN_TOUCH_MS = 60 * 60 * 1000;
const MAX_NAME = 60;

/** The token in an `Authorization: Bearer …` header, when it has the shape of one of ours. */
export function bearerToken(headers: Headers): string | null {
  const match = /^Bearer\s+([A-Za-z0-9_-]{43})$/i.exec(headers.get("authorization")?.trim() ?? "");
  return match ? match[1] : null;
}

/**
 * A name fit to show in a list of phones: one line of letters, digits, spaces and a little punctuation, not too
 * long, never empty. The name arrives in the address of the "Connect your phone" page, which anybody can write, so
 * nothing in it may read as a message from the album.
 */
export function deviceName(value: string | null | undefined): string {
  const name = (value ?? "")
    .replace(/[^\p{L}\p{N} '’.,()+-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_NAME)
    .trim();
  return name || "Phone";
}

/**
 * Sign a phone in as this member. The token is returned once and never stored: only its hash is. `sessionId` is
 * the browser session that said yes. The same browser connecting a phone of the same name again is the same phone
 * connected again (after the app was reinstalled, or signed itself out), so the earlier line for it is replaced
 * rather than left to pile up beside the new one.
 */
export async function createDeviceToken(db: Db, userId: string, name?: string | null, sessionId: string | null = null): Promise<{ id: string; token: string }> {
  const token = generateToken();
  const shown = deviceName(name);
  const row = await db.$transaction(async (tx) => {
    if (sessionId) await tx.deviceToken.deleteMany({ where: { userId, sessionId, name: shown } });
    return tx.deviceToken.create({ data: { id: hashToken(token), userId, name: shown, sessionId }, select: { id: true } });
  });
  return { id: row.id, token };
}

/** Whose phone this token is, or null: unknown, left unused too long, or its member is being removed. */
export async function readDeviceUser(db: Db, token: string, now: Date = new Date()) {
  const row = await db.deviceToken.findUnique({ where: { id: hashToken(token) }, include: { user: true } });
  // As a session is: a member being removed is signed out everywhere, and a token made at that very moment with them.
  if (!row || row.user.removingAt) return null;
  const idle = now.getTime() - row.lastUsedAt.getTime();
  if (idle > DEVICE_TOKEN_IDLE_MS) {
    await db.deviceToken.delete({ where: { id: row.id } }).catch(() => {});
    return null;
  }
  if (idle > DEVICE_TOKEN_TOUCH_MS) {
    await db.deviceToken.update({ where: { id: row.id }, data: { lastUsedAt: now } }).catch(() => {});
  }
  return row.user;
}
