import type { LocalDay } from "@/lib/time/local-day";
import type { TripVisibility } from "@/generated/prisma/enums";
import { dateColumnToDay } from "@/lib/time/local-day";

export type TripDateRange = { id: string; startDate: Date; endDate: Date };

/** The single trip whose date range contains `day`; null when none or ambiguous. */
export function pickTripByDay<T extends TripDateRange>(trips: T[], day: LocalDay): T | null {
  const matches = trips.filter((t) => dateColumnToDay(t.startDate) <= day && day <= dateColumnToDay(t.endDate));
  return matches.length === 1 ? matches[0] : null;
}

export type ActivityWindow = { id: string; startTime: Date; endTime: Date };

/** Activity whose time window contains the instant; the shortest window wins if they overlap. */
export function pickActivityByTime<T extends ActivityWindow>(activities: T[], instant: Date): T | null {
  const t = instant.getTime();
  const matches = activities.filter((a) => a.startTime.getTime() <= t && t <= a.endTime.getTime());
  if (matches.length === 0) return null;
  matches.sort((a, b) => a.endTime.getTime() - a.startTime.getTime() - (b.endTime.getTime() - b.startTime.getTime()));
  return matches[0];
}

/**
 * Where-clause for "this member's photographs may be filed here": a trip or an activity with nobody named on it,
 * or one that names them.
 *
 * Filing is by the clock, and a clock cannot tell two families apart. Where both were uploading photographs from
 * the same fortnight, each was collecting the other's — so a trip may say who was on it, and an outing may say who
 * was on that. Nobody named means everybody, which is what every trip made before this said and goes on saying.
 *
 * It restricts the album's own guess and nothing else: a photograph somebody uploads into a trip or files on an
 * activity by hand is their answer, and stays put whoever they are.
 */
export function whoWasThere(uploaderId: string) {
  return { OR: [{ participants: { none: {} } }, { participants: { some: { id: uploaderId } } }] };
}

/** The same rule over activities already loaded with their participants: the ones this uploader may be filed on. */
export function openTo<T extends { participants: { id: string }[] }>(activities: T[], uploaderId: string): T[] {
  return activities.filter((a) => a.participants.length === 0 || a.participants.some((p) => p.id === uploaderId));
}

/**
 * Whether the album's own guess (a photograph's date falling on a trip's days, or on one of its outings' hours) may
 * put a photograph on this trip: only when the trip is members-only. A guess is not the uploader's choice, and a
 * public or link-shared trip would show the photograph to people outside the family the moment it was processed,
 * whatever it shows (a Takeout or Google Photos import brings years of pictures that merely share a trip's dates).
 * Such a photograph stays without a trip, where its uploader finds it and can file it, with the usual warning about
 * who will see it. A trip the uploader chose themselves is their answer and is never second-guessed here.
 */
export function guessMayFileOn(trip: { visibility: TripVisibility }): boolean {
  return trip.visibility === "PRIVATE";
}

/**
 * Where-clause for the activities the clock may file a photograph on, on a trip of this visibility: an outing with
 * its own secret link shows its photographs to whoever holds the link, so the clock files onto one only when the
 * trip is public anyway. `keep` is the activity the photograph is on already, which the clock does not take it off.
 */
export function clockMayFileOnActivity(tripVisibility: TripVisibility | null | undefined, keep?: string | null) {
  if (tripVisibility === "PUBLIC") return {};
  return keep ? { OR: [{ shareToken: null }, { id: keep }] } : { shareToken: null };
}
