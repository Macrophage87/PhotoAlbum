import { cache } from "react";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import type { Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { readSessionUser } from "./session";
import { bearerToken, readDeviceUser } from "./device-token";
import { isSameOriginRequest } from "./same-origin";
import { env } from "@/lib/env";

export type ViewerUser = { id: string; email: string; name: string | null; role: Role; /** Larger text and stronger contrast on every page (see src/lib/reading/large-text.ts). */ largeText?: boolean };

export type Viewer =
  | { kind: "user"; user: ViewerUser; shareTokens: Map<string, string> }
  | { kind: "anonymous"; user: null; shareTokens: Map<string, string> };

export const SHARE_COOKIE_PREFIX = "share_";

async function readShareCookies(): Promise<Map<string, string>> {
  const store = await cookies();
  const map = new Map<string, string>();
  for (const c of store.getAll()) {
    if (c.name.startsWith(SHARE_COOKIE_PREFIX)) map.set(c.name.slice(SHARE_COOKIE_PREFIX.length), c.value);
  }
  return map;
}

/** Who is looking: a signed-in member, or an anonymous visitor (possibly holding share cookies). Cached per request. */
export const getViewer = cache(async (): Promise<Viewer> => {
  const [user, shareTokens] = await Promise.all([readSessionUser(), readShareCookies()]);
  if (user) return { kind: "user", user: { id: user.id, email: user.email, name: user.name, role: user.role, largeText: user.largeText }, shareTokens };
  return { kind: "anonymous", user: null, shareTokens };
});

/**
 * Who is calling one of the routes the album's app uses: the browser's session as everywhere else, or failing that a
 * phone's token in the Authorization header (src/lib/auth/device-token.ts). Only those routes call this, so a phone's
 * token opens the upload, its status, the songs (/api/music), the place-name lookup (/api/geocode), /api/v1 and the pictures themselves (/api/photos/[id]/[size], for the app's
 * browsing screens) and nothing else. A phone carries no share cookies.
 *
 * The viewer answered for a token has its member's role, so on those routes an admin's phone has an admin's powers:
 * whatever /api/v1 lets an admin do (deleting a trip or collection for good among it) can be done with the token
 * alone. The website's admin pages and every Server Action still need the browser's session.
 */
export async function getApiViewer(request: Request): Promise<Viewer> {
  const viewer = await getViewer();
  if (viewer.kind === "user" && cookieMayAct(request)) return viewer;
  const token = bearerToken(request.headers);
  const user = token ? await readDeviceUser(db, token) : null;
  // A change sent with the browser's cookie from a page that is not the album's own counts as nobody's.
  if (!user) return viewer.kind === "user" ? { kind: "anonymous", user: null, shareTokens: viewer.shareTokens } : viewer;
  return { kind: "user", user: { id: user.id, email: user.email, name: user.name, role: user.role }, shareTokens: new Map() };
}

/**
 * Whether the browser's session cookie may stand for its member on this request. Reading is always fine; a change
 * (anything but GET or HEAD) must come from the album's own pages. SameSite=Lax keeps other sites' requests from
 * carrying the cookie, but not those of a sibling host under the same domain (a staging copy, say), and Server
 * Actions get this check from Next while route handlers do not. A phone's token is not sent by itself, so it needs
 * no such check and the app is unaffected.
 */
export function cookieMayAct(request: Request): boolean {
  return request.method === "GET" || request.method === "HEAD" || isSameOriginRequest(request.headers, env().APP_URL);
}

/** Redirects to sign-in when not a member. Use in pages that always need a member. */
export async function requireUser(nextPath?: string): Promise<ViewerUser> {
  const viewer = await getViewer();
  if (viewer.kind !== "user") {
    const q = nextPath ? `?next=${encodeURIComponent(nextPath)}` : "";
    redirect(`/auth/signin${q}`);
  }
  return viewer.user;
}

export async function requireAdmin(nextPath?: string): Promise<ViewerUser> {
  const user = await requireUser(nextPath);
  // Home, saying why, rather than a silent bounce that looks like a broken link.
  if (user.role !== "ADMIN") redirect("/?notice=admins-only");
  return user;
}

/** Throws instead of redirecting; for Server Actions and Route Handlers. */
export async function requireUserOrThrow(): Promise<ViewerUser> {
  const viewer = await getViewer();
  if (viewer.kind !== "user") throw new Error("Unauthorized");
  return viewer.user;
}

/** Throws instead of redirecting, for the Server Actions only an admin may run. */
export async function requireAdminOrThrow(): Promise<ViewerUser> {
  const user = await requireUserOrThrow();
  if (user.role !== "ADMIN") throw new Error("Admins only");
  return user;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
