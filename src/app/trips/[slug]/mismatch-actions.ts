"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireUserOrThrow } from "@/lib/auth/viewer";
import { ArrangeError } from "@/lib/arrange/common";
import { keepOnTrip, moveMismatch, previewMismatchMove, undoMismatchMove, type MismatchMoved } from "@/lib/trips/mismatch-move";

/*
 * The trip page's answers to "these look like they are from another trip" (see lib/trips/mismatch). Each one checks
 * again who is asking: only whoever arranges the trip is shown the question, and only they may answer it.
 */

const key = z.string().min(1).max(80);
const id = z.string().min(1).max(100).nullable();

/** A refusal in the album's words, rather than a page that broke. */
async function said<T>(work: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ArrangeError) return { error: err.message };
    throw err;
  }
}

export async function previewWrongTripMove(slug: string, k: string, targetId: string | null): Promise<string[] | { error: string }> {
  const user = await requireUserOrThrow();
  return said(() => previewMismatchMove(user, slug, key.parse(k), id.parse(targetId)));
}

export async function moveWrongTrip(slug: string, k: string, targetId: string | null): Promise<MismatchMoved | { error: string }> {
  const user = await requireUserOrThrow();
  const r = await said(() => moveMismatch(user, slug, key.parse(k), id.parse(targetId)));
  revalidatePath("/", "layout");
  return r;
}

export async function keepOnThisTrip(slug: string, k: string): Promise<{ ok: true } | { error: string }> {
  const user = await requireUserOrThrow();
  const r = await said(async () => { await keepOnTrip(user, slug, key.parse(k)); return { ok: true as const }; });
  revalidatePath(`/trips/${slug}`);
  return r;
}

export async function undoWrongTripMove(token: string): Promise<{ back: number } | { error: string }> {
  const user = await requireUserOrThrow();
  const r = await undoMismatchMove(user, z.string().min(1).max(100).parse(token));
  if (!r) return { error: "That can no longer be undone. Move them back with Select photos on the other trip." };
  revalidatePath("/", "layout");
  return { back: r.back };
}
