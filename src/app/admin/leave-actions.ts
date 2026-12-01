"use server";

import { revalidatePath } from "next/cache";
import { requireAdminOrThrow } from "@/lib/auth/viewer";
import { leaveRequestOf, removeUploadsOf } from "@/lib/account/leave";

/** Carry out the "remove my things" half of a member's request to leave: only for a member who asked for exactly that. */
export async function removeLeaverUploads(fd: FormData): Promise<void> {
  const admin = await requireAdminOrThrow();
  const memberId = String(fd.get("userId") ?? "");
  const asked = await leaveRequestOf(memberId);
  if (!asked || asked.keepUploads) throw new Error("This member did not ask for their things to be removed");
  await removeUploadsOf(memberId, admin.id);
  revalidatePath("/admin");
}
