import type { Db } from "@/lib/db";

/**
 * Every place a member is signed in: the browsers (Session rows, one per sign-in) and the phones with the album's
 * app (DeviceToken rows, see phones.ts). The account page lists both and can end any of them, or all of them at
 * once, and the Admin page can do the same for any member who rings to say a phone or a laptop is gone.
 */

/** How stale a session's `lastUsedAt` may get before a page visit writes it again, so a busy evening is not a write per page. */
export const SESSION_TOUCH_MS = 60 * 60 * 1000;

export type BrowserSession = {
  /** What names the session to sign it out: the hash of its cookie, never the cookie itself. */
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date;
  /** Whether it is the browser asking: signing that one out is the ordinary "Sign out". */
  thisBrowser: boolean;
};

/**
 * A plain name for a browser from its own description of itself: "Chrome on a Windows computer", "Safari on an
 * iPhone". Nothing more precise is kept (no version, no address): it is only there so a member can tell the places
 * they are signed in apart.
 */
export function browserName(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const browser =
    /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /Edg(e|A|iOS)?\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /Firefox\/|FxiOS\//.test(ua) ? "Firefox"
    : /Chrome\/|CriOS\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : null;
  const device =
    /iPad/.test(ua) ? "an iPad"
    : /iPhone|iPod/.test(ua) ? "an iPhone"
    : /Android/.test(ua) ? (/Mobile/.test(ua) ? "an Android phone" : "an Android tablet")
    : /CrOS/.test(ua) ? "a Chromebook"
    : /Windows/.test(ua) ? "a Windows computer"
    : /Macintosh|Mac OS X/.test(ua) ? "a Mac"
    : /Linux/.test(ua) ? "a Linux computer"
    : null;
  if (browser && device) return `${browser} on ${device}`;
  if (browser) return browser;
  if (device) return `A browser on ${device}`;
  return "A web browser";
}

/** A member's browser sessions that are still good, most recently used first. Expired rows are cleared on the way. */
export async function listSessions(db: Db, userId: string, currentId?: string | null, now: Date = new Date()): Promise<BrowserSession[]> {
  await db.session.deleteMany({ where: { userId, expiresAt: { lt: now } } });
  const rows = await db.session.findMany({
    where: { userId },
    orderBy: { lastUsedAt: "desc" },
    select: { id: true, name: true, createdAt: true, lastUsedAt: true },
  });
  return rows.map((row) => ({ ...row, name: row.name ?? "A web browser", thisBrowser: row.id === currentId }));
}

/** Signs one browser out. Only ever the member's own: an id that is somebody else's names nothing. */
export async function signOutSession(db: Db, userId: string, id: string): Promise<boolean> {
  const { count } = await db.session.deleteMany({ where: { id, userId } });
  return count > 0;
}

/** What signing a lost phone out did: whether there was such a phone, and which browsers went with it. */
export type LostPhoneResult = {
  phone: boolean;
  browsers: number;
  /** No browser could be told apart as the phone's own, so every browser but `keepSessionId` was signed out. */
  everyBrowser: boolean;
};

/**
 * Signs one phone out and, when asked, the browser on that phone too: the browser session that said yes when the
 * phone was connected (it is the phone's own browser, since the app opens it there). A lost phone carries both,
 * and its browser could otherwise connect the app again. A phone connected before that was recorded, or whose
 * browser has signed in afresh since, names no live session: then every browser the member is signed in on is
 * signed out except `keepSessionId` (the member's own, when they are the one asking), so the phone's browser is
 * certainly among them, and the result says so.
 */
export async function signOutPhoneAndBrowser(db: Db, userId: string, id: string, alsoBrowser: boolean, keepSessionId?: string | null): Promise<LostPhoneResult> {
  return db.$transaction(async (tx) => {
    const phone = await tx.deviceToken.findFirst({ where: { id, userId }, select: { sessionId: true } });
    if (!phone) return { phone: false, browsers: 0, everyBrowser: false };
    await tx.deviceToken.deleteMany({ where: { id, userId } });
    if (!alsoBrowser) return { phone: true, browsers: 0, everyBrowser: false };
    const linked = phone.sessionId && phone.sessionId !== keepSessionId ? await tx.session.deleteMany({ where: { id: phone.sessionId, userId } }) : { count: 0 };
    if (linked.count > 0) return { phone: true, browsers: linked.count, everyBrowser: false };
    const all = await tx.session.deleteMany({ where: { userId, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) } });
    return { phone: true, browsers: all.count, everyBrowser: true };
  });
}

/**
 * Signs a member out everywhere: every browser but `keepSessionId` (the one asking, when it is the member
 * themselves), every phone, every phone connection not yet finished, and any sign-in link still unused in their
 * email. Returns how many browsers and phones were signed out.
 */
export async function signOutEverywhere(db: Db, userId: string, keepSessionId?: string | null): Promise<{ browsers: number; phones: number }> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!user) return { browsers: 0, phones: 0 };
  const [browsers, phones] = await db.$transaction([
    db.session.deleteMany({ where: { userId, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) } }),
    db.deviceToken.deleteMany({ where: { userId } }),
    db.phoneLink.deleteMany({ where: { userId } }),
    db.magicLinkToken.deleteMany({ where: { email: user.email, usedAt: null } }),
  ]);
  return { browsers: browsers.count, phones: phones.count };
}

/** "today", "yesterday", "3 days ago", "2 months ago": how long ago, in words a member reads at a glance. */
export function howLongAgo(at: Date, now: Date = new Date()): string {
  const days = Math.floor((now.getTime() - at.getTime()) / (24 * 60 * 60 * 1000));
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  if (days < 730) return `${Math.floor(days / 30)} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}
