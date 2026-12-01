import { HeicTooLargeError } from "./heic";

/**
 * Failures that come back the same however often a picture is tried: too many pixels to open, or bytes that are no
 * picture sharp knows. A job that meets one stops there rather than being handed back to run (and fill memory) again.
 */
export function isPermanentImageError(err: unknown): boolean {
  if (err instanceof HeicTooLargeError) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /exceeds pixel limit|unsupported image format/i.test(message);
}

/** What a member is told on the item when it fails: plain words for the failures people meet, the error otherwise. */
export function plainImageError(err: unknown): string {
  if (err instanceof HeicTooLargeError) return err.message;
  const message = err instanceof Error ? err.message : String(err);
  if (/exceeds pixel limit/i.test(message)) return "This picture has more pixels than the album can open. Try a smaller copy of it.";
  if (/unsupported image format/i.test(message)) return "This file is not a picture the album can open.";
  return message;
}
