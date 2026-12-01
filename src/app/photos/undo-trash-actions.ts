"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUserOrThrow } from "@/lib/auth/viewer";
import { untrash } from "@/lib/photos/untrash";

const ids = z.array(z.string().min(1)).min(1).max(500);

/**
 * "Undo" after "Move to trash": a member takes back what they themselves put in the trash within the day (an admin,
 * anything). Anything else in the list is left where it is. Answers how many came back.
 */
export async function undoTrash(photoIds: string[]): Promise<number> {
  const user = await requireUserOrThrow();
  const n = await untrash(user, ids.parse(photoIds));
  revalidatePath("/", "layout");
  return n;
}

/** The same for one item, as a form's action on its own page. */
export async function undoTrashPhoto(id: string): Promise<void> {
  await undoTrash([id]);
}
