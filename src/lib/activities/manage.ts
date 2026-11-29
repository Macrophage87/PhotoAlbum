import { db } from "@/lib/db";
import { formTimeToInstant, type ActivityInput } from "@/lib/activities/validation";
import { deleteActivityAndRefile, reassignPhotosForActivity } from "@/lib/activities/reassign";
import { deleteTrackAndItsPositions, placeAgain } from "@/lib/tracks/remove";
import { forgetTrackFiles } from "@/lib/tracks/files";
import { handWrittenDescription } from "@/lib/annotation/members-only";
import { descriptionStaysHelpers } from "@/lib/annotation/helper-text";
import type { ActivityType } from "@/generated/prisma/enums";

/**
 * Changing and deleting an activity, the same from the website's form (activities/actions.ts) and from the phone app
 * (api/v1/activities). Whoever calls these has already loaded the trip and checked that this member arranges it.
 */

/** The trip as these need it: which one, and the zone its clock is in. */
export type ActivityTrip = { id: string; timezone: string };

/** A description saved by hand, as stored; one held only for its trip's title keeps that reason while unchanged. */
export async function activityHandWritten(before: { description: string | null; descriptionMembersOnly: boolean; descriptionTitleOnly: boolean; descriptionSharedAt: Date | null } | null, text: string | null | undefined) {
  const { descriptionMembersOnly, descriptionSharedAt, unchanged } = await handWrittenDescription(before, text);
  return { descriptionMembersOnly, descriptionSharedAt, descriptionTitleOnly: Boolean(unchanged && before?.descriptionTitleOnly && descriptionMembersOnly) };
}

/**
 * Save an activity's title, kind, times, description and who was on it, then file again what its hours hold.
 * `there` is who was on it, or null to leave that as it was. False when the trip has no such activity.
 */
export async function updateActivityOnTrip(trip: ActivityTrip, id: string, v: ActivityInput, there: string[] | null): Promise<boolean> {
  const existing = await db.activity.findFirst({ where: { id, tripId: trip.id }, select: { id: true, trackId: true, participants: { select: { id: true } }, startTime: true, endTime: true, description: true, descriptionMembersOnly: true, descriptionTitleOnly: true, descriptionSharedAt: true, descriptionByHelper: true } });
  if (!existing) return false;
  // `set` reconciles to exactly what was ticked, so unticking somebody removes them; a form that never carried the
  // control at all leaves the list as it was.
  await db.activity.update({
    where: { id },
    data: {
      title: v.title,
      type: v.type as ActivityType,
      // The form shows whole minutes of a wall clock: a time it sends back as it was shown stays exactly as stored, its
      // seconds (an imported track's) and its side of a DST change (the autumn night's second 01:30) included.
      startTime: formTimeToInstant(v.start, existing.startTime, trip.timezone),
      endTime: formTimeToInstant(v.end, existing.endTime, trip.timezone),
      description: v.description,
      ...(await activityHandWritten(existing, v.description)),
      descriptionByHelper: descriptionStaysHelpers(existing, v.description),
      ...(there ? { participants: { set: there.map((pid) => ({ id: pid })) } } : {}),
    },
  });
  await reassignPhotosForActivity(id);
  // Who was on it decides whose photographs its track may place (see geotag-photos): naming people takes back the
  // places it gave everybody else's, and un-naming them lets it place theirs.
  const before = new Set(existing.participants.map((p) => p.id));
  if (existing.trackId && there && (there.length !== before.size || there.some((pid) => !before.has(pid)))) await placeAgain(trip.id);
  return true;
}

/**
 * Delete an activity, re-filing what was on it, and its track too when asked. False when the trip has no such
 * activity.
 */
export async function deleteActivityOnTrip(trip: ActivityTrip, id: string, deleteTrack: boolean): Promise<boolean> {
  const activity = await db.activity.findFirst({ where: { id, tripId: trip.id }, select: { id: true, trackId: true, track: { select: { originalFile: true } } } });
  if (!activity) return false;
  // What was on it goes to whatever else covers its time, rather than being left loose.
  await deleteActivityAndRefile(id);
  if (deleteTrack && activity.trackId) {
    // Takes back the positions the track gave and places those photos again from the trip's other tracks.
    await deleteTrackAndItsPositions(activity.trackId);
    // The uploaded file goes only once no track refers to it: a multisport file's other legs still do.
    await forgetTrackFiles([activity.track?.originalFile]);
  }
  return true;
}
