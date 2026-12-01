import { cookies, headers } from "next/headers";
import { db } from "@/lib/db";
import { generateToken, hashToken } from "./tokens";
import { SESSION_COOKIE, SESSION_MAX_AGE_MS, SESSION_SLIDE_AFTER_MS, SESSION_TTL_MS, sessionCookieOptions } from "./session-cookie";
import { browserName, SESSION_TOUCH_MS } from "./sessions";

export { SESSION_COOKIE, SESSION_TTL_MS };

/**
 * Create a DB session and set the cookie. Only callable from a Route Handler or Server Action. A session this
 * browser already had is replaced rather than left behind, and a phone it said yes to now points at the new one.
 */
export async function createSession(userId: string): Promise<void> {
  const raw = generateToken();
  const id = hashToken(raw);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const store = await cookies();
  const previous = store.get(SESSION_COOKIE)?.value;
  const name = browserName((await headers()).get("user-agent"));
  await db.session.create({ data: { id, userId, expiresAt, name } });
  if (previous) {
    const old = hashToken(previous);
    if (old !== id) {
      await db.deviceToken.updateMany({ where: { sessionId: old, userId }, data: { sessionId: id } });
      await db.session.deleteMany({ where: { id: old } });
    }
  }
  store.set(SESSION_COOKIE, raw, sessionCookieOptions(expiresAt));
}

/** The id (the hash) of the browser session asking, or null. Pages use it to mark "this browser" in a list. */
export async function currentSessionId(): Promise<string | null> {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  return raw ? hashToken(raw) : null;
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  const raw = store.get(SESSION_COOKIE)?.value;
  if (raw) await db.session.deleteMany({ where: { id: hashToken(raw) } });
  store.delete(SESSION_COOKIE);
}

/** Resolve the current session's user from the cookie, or null. Never sets cookies. */
export async function readSessionUser() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!raw) return null;
  const session = await db.session.findUnique({ where: { id: hashToken(raw) }, include: { user: true } });
  // A member being removed was signed out when it began; a session made at that very moment is not honoured either.
  if (!session || session.user.removingAt) return null;
  const now = Date.now();
  // A session in use slides along, but never past a year from the sign-in: a browser left signed in on a borrowed
  // computer does not stay signed in for ever just because somebody keeps opening the album on it.
  const latest = session.createdAt.getTime() + SESSION_MAX_AGE_MS;
  if (session.expiresAt.getTime() < now || latest < now) {
    await db.session.delete({ where: { id: session.id } }).catch(() => {});
    return null;
  }
  // Sliding expiry: extend in the DB when the session is a week old. Pages cannot set cookies, so the proxy
  // (src/proxy.ts) pushes the cookie's own expiry forward on every page visit instead. "Last used" for the account
  // page's list is written at most hourly, with the slide when both are due.
  const slide = session.expiresAt.getTime() - now < SESSION_TTL_MS - SESSION_SLIDE_AFTER_MS && session.expiresAt.getTime() < latest;
  const touch = now - session.lastUsedAt.getTime() > SESSION_TOUCH_MS;
  if (slide || touch) {
    await db.session
      .update({ where: { id: session.id }, data: { ...(slide ? { expiresAt: new Date(Math.min(now + SESSION_TTL_MS, latest)) } : {}), lastUsedAt: new Date(now) } })
      .catch(() => {});
  }
  return session.user;
}
