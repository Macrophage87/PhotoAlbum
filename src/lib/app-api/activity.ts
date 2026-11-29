import { TZDate } from "@date-fns/tz";
import { db } from "@/lib/db";
import type { ViewerUser } from "@/lib/auth/viewer";
import { canEditContainer, canEditMedia } from "@/lib/auth/ownership";
import { ACTIVITY_LABEL, ACTIVITY_TYPES } from "@/lib/activities/types";
import { photoCardSelect } from "@/lib/photos/queries";
import { NOT_TRASHED } from "@/lib/photos/trash";
import { readableContainerDescription } from "@/lib/photos/readable-text";
import { familyMembers } from "@/lib/people/members";
import { statRows, type StatsLike } from "@/components/activities/StatsGrid";
import { toAppItem } from "@/lib/app-api/album";

/**
 * One activity as the phone app shows it: what its page on the website shows (its kind, times, figures, description,
 * photographs and route), and, for whoever arranges the trip, what its edit form offers. Only members reach this,
 * so the description is the members' reading of it, as on the website for a signed-in member.
 */

/** The most points of the route sent to the phone: plenty to draw it on a screen, and a small answer however long the day. */
export const MOST_TRACK_POINTS = 1500;

const pad = (n: number) => String(n).padStart(2, "0");

/** An instant as the clock on the trip read it, to the minute: what the website's form shows and takes. */
export function wallTime(at: Date, timezone: string): string {
  const z = new TZDate(at, timezone);
  return `${z.getFullYear()}-${pad(z.getMonth() + 1)}-${pad(z.getDate())}T${pad(z.getHours())}:${pad(z.getMinutes())}`;
}

/** Every so many points of a line, keeping its first and last, so that no more than `most` go. */
export function thinLine<T>(points: T[], most = MOST_TRACK_POINTS): T[] {
  if (points.length <= most) return points;
  const step = (points.length - 1) / (most - 1);
  return Array.from({ length: most }, (_, i) => points[Math.round(i * step)]);
}

/** The stored line as [lat, lng] pairs, leaving out anything that is not a pair of numbers. */
function lineOf(simplified: unknown): [number, number][] {
  if (!Array.isArray(simplified)) return [];
  return simplified.filter((p): p is [number, number] => Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number").map(([lat, lng]) => [lat, lng]);
}

/** The activity for the app, or null when there is none (or its trip is being deleted). */
export async function appActivity(user: ViewerUser, id: string) {
  const activity = await db.activity.findFirst({
    where: { id, trip: { deletingAt: null } },
    include: {
      trip: { select: { id: true, slug: true, title: true, timezone: true, createdById: true } },
      track: { select: { id: true, simplified: true, stats: true } },
      participants: { select: { id: true } },
    },
  });
  if (!activity) return null;
  const { trip } = activity;
  // Finished items only, as the app's other screens show them: something still processing has no picture to show yet.
  const photos = await db.photo.findMany({ where: { activityId: activity.id, ...NOT_TRASHED, status: "READY" }, orderBy: [{ takenAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }], select: photoCardSelect });
  const canEdit = canEditContainer(user, trip);
  const stats = activity.track?.stats as StatsLike | null | undefined;
  return {
    activity: {
      id: activity.id,
      title: activity.title,
      type: activity.type,
      label: ACTIVITY_LABEL[activity.type],
      start: wallTime(activity.startTime, trip.timezone),
      end: wallTime(activity.endTime, trip.timezone),
      timezone: trip.timezone,
      description: readableContainerDescription(activity, true),
      participants: activity.participants.map((p) => p.id),
      page: `/trips/${trip.slug}/activities/${activity.id}`,
    },
    trip: { id: trip.id, slug: trip.slug, title: trip.title },
    // The same figures, in the same words and order, as the website's grid of them.
    stats: stats ? statRows(stats, activity.type).map(([label, value]) => ({ label, value })) : [],
    track: activity.track ? { id: activity.track.id, line: thinLine(lineOf(activity.track.simplified)) } : null,
    items: photos.map((p) => ({ ...toAppItem(p), mine: canEditMedia(user, p) })),
    // Rearranging the activity is the trip's maker's (and admins'), as on the website; anyone else reads it.
    canEdit,
    types: ACTIVITY_TYPES.map((type) => ({ type, label: ACTIVITY_LABEL[type] })),
    members: canEdit ? await familyMembers() : [],
  };
}

export type AppActivity = NonNullable<Awaited<ReturnType<typeof appActivity>>>;
