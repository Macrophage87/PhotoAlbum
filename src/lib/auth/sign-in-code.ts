import { createHash, randomInt, timingSafeEqual } from "node:crypto";

/**
 * The short code that comes in the same email as the sign-in link. The link signs in whichever device opens it,
 * which is often the phone the email is read on rather than the computer that asked; typing the code on the
 * "Check your email" screen signs in the device that asked instead.
 *
 * The code is bound to that one browser: asking for a link there sets a cookie holding a random request id, and the
 * code only works together with it. Only hashes are kept: the request id's own, and the code's salted with the
 * request id, so a stolen table cannot be searched through the million possible codes. A code dies with its link
 * (used, expired or withdrawn), after MAX_CODE_ATTEMPTS wrong tries at it, or once its address has had
 * MAX_DAILY_CODE_FAILURES wrong tries in a day; none of that touches the link itself.
 */
export const SIGN_IN_CODE_DIGITS = 6;
export const MAX_CODE_ATTEMPTS = 5;
export const MAX_DAILY_CODE_FAILURES = 10;

/**
 * The cookie that holds the asking browser's request id. It is sent to every page, not only /auth: the code box is
 * also on the invitation page (/invite/<token>), whose form posts there, and a cookie kept to /auth never reached it.
 */
export const SIGN_IN_REQUEST_COOKIE = "signin_request";

export function signInRequestCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    // As long as a link lasts (MAGIC_LINK_TTL_MS in magic-link.ts).
    maxAge: 15 * 60,
  };
}

/** Six random digits, leading zeros kept. */
export function generateSignInCode(): string {
  return String(randomInt(0, 10 ** SIGN_IN_CODE_DIGITS)).padStart(SIGN_IN_CODE_DIGITS, "0");
}

export function hashSignInCode(requestId: string, code: string): string {
  return createHash("sha256").update(`${requestId}:${code}`).digest("hex");
}

/** Equal hex digests, compared in constant time. */
export function sameDigest(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** What was typed, as the code's digits: spaces and dashes are forgiven, anything else is not a code. */
export function normalizeSignInCode(typed: unknown): string | null {
  if (typeof typed !== "string") return null;
  const digits = typed.replace(/[\s-]/g, "");
  return new RegExp(`^\\d{${SIGN_IN_CODE_DIGITS}}$`).test(digits) ? digits : null;
}

/** "123 456": easier to read out and to copy by eye. */
export function formatSignInCode(code: string): string {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

/** A request id as the cookie carries it (base64url of 32 random bytes), or null. */
export function looksLikeRequestId(value: string | undefined): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}
