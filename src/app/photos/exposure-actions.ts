"use server";

import { z } from "zod";
import { requireUserOrThrow } from "@/lib/auth/viewer";
import { wideningIntoCollection, wideningOntoTrip } from "@/lib/arrange/preview";
import { mismatchOnMove } from "@/lib/trips/mismatch-facts";

const ids = z.array(z.string().min(1)).min(1).max(500);

/** Sentences to confirm before adding photos to a collection; empty when nothing becomes more visible. */
export async function previewAddToCollection(photoIds: string[], collectionId: string): Promise<string[]> {
  await requireUserOrThrow();
  return wideningIntoCollection(ids.parse(photoIds), collectionId);
}

/**
 * Sentences to confirm before moving photos to a trip; empty when nothing becomes more visible and nothing in the
 * batch looks like another trip's (a day of Italy being put on Scotland: see lib/trips/mismatch). Asked, never refused.
 */
export async function previewMoveToTrip(photoIds: string[], tripId: string | null): Promise<string[]> {
  await requireUserOrThrow();
  const list = ids.parse(photoIds);
  return [...(await mismatchOnMove(list, tripId)), ...(await wideningOntoTrip(list, tripId))];
}
