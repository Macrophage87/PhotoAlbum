"use server";

import { z } from "zod";
import { requireUserOrThrow } from "@/lib/auth/viewer";
import { wideningIntoCollection, wideningOntoTrip } from "@/lib/arrange/preview";

const ids = z.array(z.string().min(1)).min(1).max(500);

/** Sentences to confirm before adding photos to a collection; empty when nothing becomes more visible. */
export async function previewAddToCollection(photoIds: string[], collectionId: string): Promise<string[]> {
  await requireUserOrThrow();
  return wideningIntoCollection(ids.parse(photoIds), collectionId);
}

/** Sentences to confirm before moving photos to a trip; empty when nothing becomes more visible. */
export async function previewMoveToTrip(photoIds: string[], tripId: string | null): Promise<string[]> {
  await requireUserOrThrow();
  return wideningOntoTrip(ids.parse(photoIds), tripId);
}
