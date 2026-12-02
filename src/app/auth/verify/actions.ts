"use server";

import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { verifyMagicLink } from "@/lib/auth/magic-link";
import { createSession } from "@/lib/auth/session";
import { safeNextPath } from "@/lib/auth/tokens";
import { getViewer } from "@/lib/auth/viewer";
import { cookies } from "next/headers";
import { isPhoneNext, PHONE_NEXT_COOKIE, PHONE_PAGE } from "@/lib/auth/phone-next";

/**
 * Where to go after signing in. A sign-in on the way to connecting a phone goes back to that phone's request only
 * in the browser that asked for the email (src/lib/auth/phone-next.ts); the email alone leads to the bare page.
 */
async function landing(next: string): Promise<string> {
  if (next !== PHONE_PAGE) return next;
  const jar = await cookies();
  const kept = safeNextPath(jar.get(PHONE_NEXT_COOKIE)?.value, PHONE_PAGE);
  jar.delete(PHONE_NEXT_COOKIE);
  return isPhoneNext(kept) ? kept : PHONE_PAGE;
}

/** The "Sign in" button on the emailed link's page: only this uses the token up and starts a session. */
export async function confirmSignIn(formData: FormData): Promise<void> {
  const token = formData.get("token");
  let next = safeNextPath(formData.get("next"));
  // A phone's own request can only come from the cookie, never from the emailed link: see landing() above.
  if (isPhoneNext(next)) next = PHONE_PAGE;
  const result = await verifyMagicLink(typeof token === "string" ? token : "", { db, adminEmail: env().ADMIN_EMAIL });
  if (!result.ok) {
    // A second tap, or the link opened again in the browser it already signed in: carry on rather than scold.
    if (result.reason === "used" && (await getViewer()).kind === "user") redirect(await landing(next));
    redirect(`/auth/signin?error=${result.reason}`);
  }
  await createSession(result.userId);
  redirect(await landing(next));
}
