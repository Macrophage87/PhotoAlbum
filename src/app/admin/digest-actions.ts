"use server";

import { revalidatePath } from "next/cache";
import { requireUserOrThrow } from "@/lib/auth/viewer";
import { setWeeklyDigest } from "@/lib/digest/digest";
import { db } from "@/lib/db";

/**
 * The Admin page's "Weekly email" switch for one member. The email is written for relatives who seldom open the
 * site, and they are the least likely to find the switch on their own account page, so whoever runs the album can
 * turn it on for them. Every email still carries the one-press way to stop it.
 */
export async function setMemberWeeklyEmail(userId: string, on: boolean): Promise<void> {
  const admin = await requireUserOrThrow();
  if (admin.role !== "ADMIN") throw new Error("Admins only");
  const member = await db.user.findUnique({ where: { id: userId }, select: { removingAt: true } });
  if (!member || member.removingAt) return;
  await setWeeklyDigest(userId, on);
  revalidatePath("/admin");
}
