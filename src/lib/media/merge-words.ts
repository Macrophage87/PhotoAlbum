/**
 * What the album says about an upload that turned out to be a picture it already had (src/lib/media/same-photo.ts),
 * in the words the website and the phone app both use.
 */
export type MergedAnswer = { into: string; outcome: "details-added" | "already-complete"; details: string[] };

export function mergedLine(details: string[]): string {
  const date = details.includes("date");
  const place = details.includes("place");
  if (date && place) return "Already in the album. Added its date and place.";
  if (date) return "Already in the album. Added its date.";
  if (place) return "Already in the album. Added its place.";
  if (details.length) return "Already in the album. Added its details.";
  return "Already in the album.";
}
