"use server";

import { z } from "zod";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { requestMagicLink, withdrawMagicLink } from "@/lib/auth/magic-link";
import { magicLinkEmail, sendMail } from "@/lib/auth/email";
import { generateToken, safeNextPath } from "@/lib/auth/tokens";
import { allowSignInCode, allowSignInRequest, signInMailPerHour } from "@/lib/auth/rate-limit";
import { forwardedClient, warnOnceIfNoClient } from "@/lib/auth/client-address";
import { createSession } from "@/lib/auth/session";
import { SIGN_IN_REQUEST_COOKIE, looksLikeRequestId, signInRequestCookieOptions } from "@/lib/auth/sign-in-code";
import { verifySignInCode } from "@/lib/auth/sign-in-code-check";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { isPhoneNext, PHONE_NEXT_COOKIE, PHONE_PAGE, phoneNextCookieOptions } from "@/lib/auth/phone-next";
import { after } from "next/server";

// An error keeps what was typed (email), so the box is not emptied and the whole address typed again.
export type SignInState = { status: "idle" } | { status: "sent"; email: string } | { status: "error"; message: string; email?: string };

const TOO_MANY = { status: "error", message: "Too many sign-in links were asked for just now. Please wait 10 minutes and try again." } as const;
// Conditional, like the first answer: a stranger's address is told the same, so it says nothing about membership.
const RECENTLY_SENT = { status: "error", message: "If this address belongs to a family member, sign-in links have already gone to it in the last few minutes. Please use the newest one in that inbox." } as const;
const BUSY = { status: "error", message: "The album has sent a lot of sign-in email in the last hour. Please try again a little later." } as const;

const schema = z.object({ email: z.string().email(), next: z.string().optional() });

export async function requestSignIn(_prev: SignInState, formData: FormData): Promise<SignInState> {
  const parsed = schema.safeParse({ email: formData.get("email"), next: formData.get("next") || undefined });
  const typed = typeof formData.get("email") === "string" ? String(formData.get("email")) : "";
  if (!parsed.success) return { status: "error", message: "That does not look like an email address. Check it and try again.", email: typed };

  // Throttle link requests so the form cannot be used to flood anybody's inbox or the mail provider's quota, and
  // say so out loud when it bites: a quietly swallowed request looks exactly like an email that never came.
  // - Per client (and per wider network), as the proxy reports it; requests without one share a single bucket.
  // - Per address: an address holds at most a few live links; asking again sends nothing more but leaves those
  //   working, so however many people ask on somebody's behalf, they can neither flood nor lock that person out.
  // - All together: SIGN_IN_MAIL_PER_HOUR, for an address's second and third live link only, so the first always
  //   goes out and a full allowance can delay a repeat link but never stop anybody signing in.
  // Every answer is the same whether or not the address belongs to anybody, so none of them reveals membership.
  const email = parsed.data.email.trim().toLowerCase();
  const client = forwardedClient(await headers());
  warnOnceIfNoClient(client);
  if (!allowSignInRequest(client)) return { ...TOO_MANY, email: typed };

  // This browser's request id, kept in a cookie only it holds: the email's code signs in this browser alone. One id
  // serves every link asked for here, so the code from any of them works on this screen.
  const jar = await cookies();
  const held = jar.get(SIGN_IN_REQUEST_COOKIE)?.value;
  const requestId = looksLikeRequestId(held) ? held : generateToken();
  jar.set(SIGN_IN_REQUEST_COOKIE, requestId, signInRequestCookieOptions());

  const mail = signInMailPerHour(env().SIGN_IN_MAIL_PER_HOUR);
  const result = await requestMagicLink(email, { db, adminEmail: env().ADMIN_EMAIL, mail }, { requestId });
  if (!result.ok && result.reason === "recently_sent") return { ...RECENTLY_SENT, email: typed };
  if (!result.ok && result.reason === "busy") return { ...BUSY, email: typed };
  if (!result.ok) return { status: "sent", email };

  const url = new URL("/auth/verify", env().APP_URL);
  url.searchParams.set("token", result.token);
  const next = safeNextPath(parsed.data.next);
  if (isPhoneNext(next)) {
    // Only this browser knows which phone is asking: see src/lib/auth/phone-next.ts.
    (await cookies()).set(PHONE_NEXT_COOKIE, next, phoneNextCookieOptions());
    url.searchParams.set("next", PHONE_PAGE);
  } else if (next !== "/") url.searchParams.set("next", next);
  // The email goes out after the answer does: a member's request then takes no longer than a stranger's (whose
  // placeholder sends nothing), so response time says nothing about membership either. Mail that fails is
  // withdrawn, so the address is not later told a link is on its way when none ever came.
  const { token, charged, code } = result;
  after(async () => {
    try {
      await sendMail(magicLinkEmail(result.email, url.toString(), code));
    } catch (err) {
      console.error("[sign-in] could not send the sign-in email", err instanceof Error ? err.message : err);
      await withdrawMagicLink(token, charged, { db, mail }).catch(() => {});
    }
  });
  return { status: "sent", email: result.email };
}

export type CodeState = { status: "idle" } | { status: "error"; message: string };

const CODE_MESSAGES = {
  wrong: "That code is not right. Type the 6 numbers from the newest email from the album.",
  none: "That code no longer works. A code lasts 15 minutes and works once. Press “Change it” above to get a new email.",
  locked: "Too many wrong codes for this email. Press the link in the email instead, or press “Change it” above to get a new email with a new code.",
  lockedToday: "Too many wrong codes have been typed for this address today, so codes are switched off until tomorrow. Press the link in the email instead: it still works. If that does not help, ask whoever runs the album.",
  invalid: "This address cannot sign in any more. Ask whoever runs the album.",
} as const;

/**
 * The "Type the code from the email" box: signs in this browser, the one that asked for the email, even when the
 * email was read on another device. See src/lib/auth/sign-in-code.ts for what keeps the code safe.
 */
export async function signInWithCode(_prev: CodeState, formData: FormData): Promise<CodeState> {
  const client = forwardedClient(await headers());
  if (!allowSignInCode(client)) return { status: "error", message: "Too many tries just now. Please wait 10 minutes, or press the link in the email instead." };
  const jar = await cookies();
  const requestId = jar.get(SIGN_IN_REQUEST_COOKIE)?.value;
  const result = await verifySignInCode(looksLikeRequestId(requestId) ? requestId : "", formData.get("code"), { db, adminEmail: env().ADMIN_EMAIL });
  if (!result.ok) return { status: "error", message: CODE_MESSAGES[result.reason] };
  await createSession(result.userId);
  jar.delete({ name: SIGN_IN_REQUEST_COOKIE, path: signInRequestCookieOptions().path });
  redirect(safeNextPath(formData.get("next")));
}
