"use server";

import { revalidatePath } from "next/cache";
import { requireAdminOrThrow } from "@/lib/auth/viewer";
import { addPrivatePlace, removePrivatePlace } from "@/lib/privacy/manage";

export type PrivatePlaceState = { status: "idle" } | { status: "added" } | { status: "error"; message: string };

/** The Admin page's "Hide the area around home from visitors". */
export async function addPrivatePlaceAction(_prev: PrivatePlaceState, fd: FormData): Promise<PrivatePlaceState> {
  const admin = await requireAdminOrThrow();
  const res = await addPrivatePlace({ label: String(fd.get("label") ?? ""), where: String(fd.get("where") ?? ""), radiusM: fd.get("radius"), adminId: admin.id });
  if (!res.ok) return { status: "error", message: res.message };
  revalidatePath("/admin");
  return { status: "added" };
}

export async function removePrivatePlaceAction(fd: FormData): Promise<void> {
  await requireAdminOrThrow();
  await removePrivatePlace(String(fd.get("id") ?? ""));
  revalidatePath("/admin");
}
