/**
 * Signing in on the way to connecting the album's app. The app opens /account/phone with its challenge, the member
 * is sent to sign in, and the sign-in email would normally bring them back to that address. But anybody can type a
 * member's email into the sign-in form with such an address of their own making, and the album's genuine email would
 * then lead the member to "Connect this phone" for somebody else's phone. So the address with the challenge in it
 * is kept in a cookie in the browser that asked for the email, and the email itself only says "/account/phone":
 * opened in that same browser (the usual case: the member asks and reads their email on the phone the app is on), it
 * carries on to the consent page; opened anywhere else, it lands on a page saying to start again from the app.
 */
export const PHONE_NEXT_COOKIE = "phone_next";
export const PHONE_PAGE = "/account/phone";
const PHONE_NEXT_MAX_AGE_S = 30 * 60;

/** Whether a sign-in's next address is the phone-connect page (with or without its query). */
export function isPhoneNext(next: string): boolean {
  return next === PHONE_PAGE || next.startsWith(`${PHONE_PAGE}?`);
}

export function phoneNextCookieOptions() {
  return { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: PHONE_NEXT_MAX_AGE_S };
}
