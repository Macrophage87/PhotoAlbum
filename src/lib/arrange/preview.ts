import { describeWidening } from "@/lib/visibility/exposure";
import { containerRef, itemsById, previewChange } from "@/lib/visibility/preview";

/**
 * What putting photos somewhere would show to more people than can see them now, as sentences to confirm first;
 * empty when nothing becomes more visible. The website's pickers ask this before adding (photos/exposure-actions.ts),
 * and the app asks the same.
 */

export async function wideningIntoCollection(photoIds: string[], collectionId: string): Promise<string[]> {
  const collection = await containerRef("collection", collectionId);
  if (!collection) return [];
  const summary = await previewChange(await itemsById(photoIds), { kind: "addToCollection", collection });
  return describeWidening(summary, `through the collection ${collection.title}`);
}

export async function wideningOntoTrip(photoIds: string[], tripId: string | null): Promise<string[]> {
  const trip = tripId ? await containerRef("trip", tripId) : null;
  if (tripId && !trip) return [];
  const summary = await previewChange(await itemsById(photoIds), { kind: "moveToTrip", trip });
  return describeWidening(summary, trip ? `through the trip ${trip.title}` : "");
}
