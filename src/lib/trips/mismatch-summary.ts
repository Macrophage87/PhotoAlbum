import { mismatchesEverywhere } from "./mismatch-facts";

/**
 * The Admin page's list of trips with photos that look like another trip's. Working it out reads the whole album
 * (every photograph on a trip, every route and activity), so it is kept for a while rather than worked out on every
 * visit, and admins opening the page at once share one reading. Moving a day, undoing that, or saying it belongs
 * (./mismatch-move.ts) forgets it, so the list never goes on naming what an admin has just put right. Anything else
 * that changes it shows within WRONG_TRIP_SUMMARY_MS. This process only, which is the one the website runs in.
 */
export const WRONG_TRIP_SUMMARY_MS = 5 * 60_000;

type Summary = Awaited<ReturnType<typeof mismatchesEverywhere>>;
const holder = globalThis as unknown as { wrongTripSummary?: { at: number; value: Promise<Summary> } | null };

export function wrongTripSummary(now = Date.now()): Promise<Summary> {
  const held = holder.wrongTripSummary;
  if (held && now - held.at < WRONG_TRIP_SUMMARY_MS) return held.value;
  const value = mismatchesEverywhere();
  const mine = { at: now, value };
  holder.wrongTripSummary = mine;
  // A reading that failed is not kept: the next visit tries again.
  value.catch(() => {
    if (holder.wrongTripSummary === mine) holder.wrongTripSummary = null;
  });
  return value;
}

export function forgetWrongTripSummary(): void {
  holder.wrongTripSummary = null;
}
