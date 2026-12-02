import { bearerToken } from "@/lib/auth/device-token";
import { env } from "@/lib/env";

/**
 * Which build of the Android app is calling. Every request the app makes carries its version code in this header
 * (AlbumApi.kt), so the album can tell a phone whose app is too old for it to update, instead of answering with
 * errors the member cannot do anything about. The website never sends it, and is never asked to.
 */
export const APP_VERSION_HEADER = "x-app-version";

/** What the app looks for in an answer to show its "Update the app" screen. */
export const UPDATE_NEEDED_CODE = "update-needed";

/** Read by apps that predate the update screen too: they show the album's own words for any error. */
export const UPDATE_NEEDED_MESSAGE = "This app is too old for the album. Update Family Album from the Play Store, then open it again.";

/** The version code a request says it comes from, or null when it says none (the website, or an app from before the header). */
export function appVersionOf(headers: Headers): number | null {
  const raw = headers.get(APP_VERSION_HEADER)?.trim() ?? "";
  if (!/^\d{1,9}$/.test(raw)) return null;
  return Number(raw);
}

/** The oldest app the album still answers, or null for none (the default). */
export function minAppVersion(): number | null {
  return env().MIN_APP_VERSION ?? null;
}

/**
 * The "update the app" answer (HTTP 426) for a phone whose app is older than MIN_APP_VERSION, or null to carry on.
 * Only a phone's own sign-in (a bearer token) is judged: a browser is never turned away. An app that sends no version
 * at all predates the header, so is older than any minimum that has been set.
 */
export function appTooOld(request: Request, min: number | null = minAppVersion()): Response | null {
  if (!min) return null;
  if (!bearerToken(request.headers)) return null;
  const version = appVersionOf(request.headers);
  if (version !== null && version >= min) return null;
  return Response.json({ error: UPDATE_NEEDED_MESSAGE, code: UPDATE_NEEDED_CODE, minAppVersion: min }, { status: 426 });
}
