"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUserOrThrow } from "@/lib/auth/viewer";
import { requestToLeave, withdrawLeaveRequest } from "@/lib/account/leave";

/** "Ask to be removed from the album", with what should happen to what they added. */
export async function askToLeave(fd: FormData): Promise<void> {
  const me = await requireUserOrThrow();
  const choice = fd.get("uploads") === "remove" ? "remove" : fd.get("uploads") === "keep" ? "keep" : null;
  if (!choice) redirect("/account?leave=choose#leave");
  await requestToLeave(me, choice);
  revalidatePath("/account");
  redirect("/account?leave=sent#leave");
}

export async function stayAfterAll(): Promise<void> {
  const me = await requireUserOrThrow();
  await withdrawLeaveRequest(me.id);
  revalidatePath("/account");
  redirect("/account#leave");
}
