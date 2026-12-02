"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdminOrThrow, requireUserOrThrow } from "@/lib/auth/viewer";
import { currentSessionId, destroySession } from "@/lib/auth/session";
import { signOutEverywhere, signOutPhoneAndBrowser, signOutSession } from "@/lib/auth/sessions";

/**
 * Ending the places a member is signed in (src/lib/auth/sessions.ts): their own, from Your account, and any
 * member's, from the Admin page. An id names nothing unless it belongs to the member named, so a guessed one does
 * nothing.
 */

/** Sign one of my browsers out. The one I am using is the ordinary sign-out, and lands on the home page. */
export async function signOutMyBrowser(fd: FormData): Promise<void> {
  const user = await requireUserOrThrow();
  const id = fd.get("id");
  if (typeof id !== "string") return;
  if (id === (await currentSessionId())) {
    await destroySession();
    redirect("/");
  }
  await signOutSession(db, user.id, id);
  revalidatePath("/account");
}

/**
 * Sign one of my phones out, and with `browser=1` the album's website in that phone's browser too (or, when the
 * album cannot tell which browser that is, every browser but this one). The account page then says which it was.
 */
export async function signOutMyPhone(fd: FormData): Promise<void> {
  const user = await requireUserOrThrow();
  const id = fd.get("id");
  if (typeof id !== "string") return;
  const alsoBrowser = fd.get("browser") === "1";
  const done = await signOutPhoneAndBrowser(db, user.id, id, alsoBrowser, await currentSessionId());
  if (!alsoBrowser || !done.phone) return revalidatePath("/account");
  redirect(`/account?lost=${done.everyBrowser ? "all" : "1"}`);
}

/** Every browser but this one, and every phone. */
export async function signOutMyOtherPlaces(): Promise<void> {
  const user = await requireUserOrThrow();
  await signOutEverywhere(db, user.id, await currentSessionId());
  redirect("/account?signedOut=1");
}

/** The admin signs one of a member's browsers out. */
export async function adminSignOutBrowser(userId: string, fd: FormData): Promise<void> {
  await requireAdminOrThrow();
  const id = fd.get("id");
  if (typeof id === "string") await signOutSession(db, userId, id);
  revalidatePath("/admin");
}

/** The admin signs one of a member's phones out, with the browser on it when `browser=1`. */
export async function adminSignOutPhone(userId: string, fd: FormData): Promise<void> {
  const id = fd.get("id");
  const admin = await requireAdminOrThrow();
  if (typeof id === "string") await signOutPhoneAndBrowser(db, userId, id, fd.get("browser") === "1", admin.id === userId ? await currentSessionId() : null);
  revalidatePath("/admin");
}

/** The admin signs a member out everywhere; their own browser they are using stays signed in. */
export async function adminSignOutEverywhere(userId: string): Promise<void> {
  const admin = await requireAdminOrThrow();
  await signOutEverywhere(db, userId, admin.id === userId ? await currentSessionId() : null);
  revalidatePath("/admin");
}
