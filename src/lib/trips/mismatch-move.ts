import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { canEditContainer, type Editor } from "@/lib/auth/ownership";
import { refileByClock } from "@/lib/activities/reassign";
import { requestGeotag } from "@/lib/photos/apply-date";
import { rejudgeFromAction } from "@/lib/annotation/rejudge-notice";
import { anyRelaxedRelease } from "@/lib/annotation/relaxed-release";
import { wideningOntoTrip } from "@/lib/arrange/preview";
import { ArrangeError } from "@/lib/arrange/common";
import { editableTrip, type EditableTrip } from "@/lib/arrange/trip";
import { localDayInZone, photoDay } from "@/lib/time/local-day";
import { describeWhat, shiftDay } from "./mismatch";
import { forgetWrongTripSummary } from "./mismatch-summary";

/**
 * Putting right a day (or an activity) filed on the wrong trip, in one step, and taking that back; or saying it
 * does belong, so the trip page stops asking.
 *
 * Who may: whoever arranges the trip it is on (whoever made it, or an admin), as they may already take anything off
 * it. What moves with it:
 *  - the photographs and clips of that day (or of that activity). A member's own always go, wherever to: the
 *    question before the move says who will be able to see them there, and it is their choice. Somebody else's go
 *    only where they would be seen no more widely than they are now (`othersMayGo`): the owner's rule is that a trip's
 *    setting may get more restrictive, not less. Otherwise they stay, and the answer says how many and why. Admins
 *    keep to the same rule for other people's photographs;
 *  - the activities that started that day, with all their photographs and their routes, and routes recorded that day,
 *    when the member may arrange the other trip as well. Otherwise they stay, the photographs leave them, and the
 *    answer says so. An activity cannot be on no trip, so moving to no trip leaves them too.
 * A cover left pointing at a photograph that went is let go, and the album picks one for itself again.
 */

export const KEY = /^(day:\d{4}-\d{2}-\d{2}|activity:[A-Za-z0-9_-]{1,64})$/;

/** What is in a group: its photographs (not those in the trash), activities and routes. */
async function contents(trip: { id: string; timezone: string }, key: string) {
  if (!KEY.test(key)) throw new ArrangeError("That is not a day or an activity of this trip.", 400);
  if (key.startsWith("activity:")) {
    const id = key.slice("activity:".length);
    const activity = await db.activity.findFirst({ where: { id, tripId: trip.id }, select: { id: true, trackId: true } });
    if (!activity) throw new ArrangeError("That activity is no longer on this trip.", 404);
    const photos = await db.photo.findMany({ where: { tripId: trip.id, activityId: id, trashedAt: null }, select: { id: true } });
    return { photoIds: photos.map((p) => p.id), activityIds: [id], trackIds: activity.trackId ? [activity.trackId] : [] };
  }
  const day = key.slice("day:".length);
  // A day anywhere in the world is within a day and a half of the same date in UTC; the exact day is then read the
  // way the timeline reads it (see photoDay).
  const from = new Date(`${shiftDay(day, -2)}T00:00:00Z`), to = new Date(`${shiftDay(day, 2)}T00:00:00Z`);
  const [photos, activities, tracks] = await Promise.all([
    db.photo.findMany({ where: { tripId: trip.id, trashedAt: null, takenAt: { gte: from, lt: to } }, select: { id: true, takenAt: true, tzOffsetMin: true } }),
    db.activity.findMany({ where: { tripId: trip.id, startTime: { gte: from, lt: to } }, select: { id: true, startTime: true, trackId: true } }),
    db.track.findMany({ where: { tripId: trip.id, startTime: { gte: from, lt: to } }, select: { id: true, startTime: true } }),
  ]);
  const onDay = activities.filter((a) => localDayInZone(a.startTime, trip.timezone) === day);
  const activityIds = onDay.map((a) => a.id);
  // An activity goes whole: its photographs from either side of midnight go with it.
  const inThem = activityIds.length ? await db.photo.findMany({ where: { tripId: trip.id, trashedAt: null, activityId: { in: activityIds } }, select: { id: true } }) : [];
  const photoIds = new Set([...photos.filter((p) => photoDay(p.takenAt!, p.tzOffsetMin, trip.timezone) === day).map((p) => p.id), ...inThem.map((p) => p.id)]);
  const trackIds = new Set([...tracks.filter((t) => localDayInZone(t.startTime, trip.timezone) === day).map((t) => t.id), ...onDay.flatMap((a) => (a.trackId ? [a.trackId] : []))]);
  return { photoIds: [...photoIds], activityIds, trackIds: [...trackIds] };
}

type Target = { id: string; slug: string; title: string; visibility: "PRIVATE" | "LINK" | "PUBLIC"; createdById: string | null } | null;

async function targetOf(source: EditableTrip, targetId: string | null): Promise<Target> {
  if (!targetId) return null;
  if (targetId === source.id) throw new ArrangeError("They are on this trip already.", 400);
  const t = await db.trip.findUnique({ where: { id: targetId, deletingAt: null }, select: { id: true, slug: true, title: true, visibility: true, createdById: true } });
  if (!t) throw new ArrangeError("That trip no longer exists.", 404);
  return t;
}

/** Who may move what, worked out once for the question before and for the move itself. */
async function plan(user: Editor, source: EditableTrip, key: string, target: Target) {
  const c = await contents(source, key);
  const photos = await db.photo.findMany({ where: { id: { in: c.photoIds } }, select: { id: true, uploaderId: true, activityId: true, activitySetById: true } });
  const othersMayGo = othersMayGoTo(source, target);
  // "Their own" means uploaded by them: an admin may change anybody's, but not choose to show it more widely.
  const going = photos.filter((p) => p.uploaderId === user.id || othersMayGo);
  const carry = Boolean(target && canEditContainer(user, target));
  return {
    going,
    staying: photos.length - going.length,
    activityIds: carry ? c.activityIds : [],
    activitiesLeft: carry ? 0 : c.activityIds.length,
    trackIds: carry ? c.trackIds : [],
    routesLeft: carry ? 0 : c.trackIds.length,
    allActivityIds: c.activityIds,
  };
}

/** The sentences to confirm before the move: what goes, what stays, and who will see them there. */
export async function previewMismatchMove(user: Editor, slug: string, key: string, targetId: string | null): Promise<string[]> {
  const source = await editableTrip(user, slug);
  const target = await targetOf(source, targetId);
  const p = await plan(user, source, key, target);
  const parts = [
    ...(p.going.length ? [describeWhat({ items: p.going.length, routes: 0 })] : []),
    ...(p.activityIds.length ? [p.activityIds.length === 1 ? "1 activity" : `${p.activityIds.length} activities`] : []),
    ...(p.trackIds.length ? [describeWhat({ items: 0, routes: p.trackIds.length })] : []),
  ];
  const what = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : (parts[0] ?? "nothing");
  const lines = [`Move ${what} to ${target ? target.title : "photos without a trip"}?`];
  lines.push(...leftBehind(p, target));
  if (target && p.going.length) lines.push(...(await wideningOntoTrip(p.going.map((g) => g.id), target.id)));
  return lines;
}

const WIDTH = { PRIVATE: 0, LINK: 1, PUBLIC: 2 } as const;

/**
 * Whether somebody else's photographs may be moved from `source` to `target`: only to somewhere seen no more widely.
 * No trip is the narrowest of all (on no trip a photograph is members-only, but for a public collection it is in,
 * which the move does not change; see visibleMediaWhere), then a members-only trip, then a link-shared one, then a
 * public one. A public trip's photographs may go to another public trip (the same everyone) or to a link-shared one;
 * a link-shared trip's never to a different link-shared trip, whose link goes to different people.
 */
export function othersMayGoTo(source: { id: string; visibility: keyof typeof WIDTH }, target: { id: string; visibility: keyof typeof WIDTH } | null): boolean {
  if (!target || target.visibility === "PRIVATE") return true;
  const from = WIDTH[source.visibility], to = WIDTH[target.visibility];
  if (to < from) return true;
  return to === from && target.visibility === "PUBLIC";
}

function leftBehind(p: { staying: number; activitiesLeft: number; routesLeft: number }, target: Target): string[] {
  const out: string[] = [];
  const it = (n: number) => (n === 1 ? "it" : "them");
  // Only ever to a trip shared outside the family: anywhere narrower takes everybody's.
  const wider = target?.visibility === "PUBLIC" ? "anyone on the internet" : `anyone holding the link to ${target?.title ?? "that trip"}`;
  if (p.staying) out.push(`${p.staying === 1 ? "1 photo was" : `${p.staying} photos were`} added by somebody else, and on ${target?.title ?? "that trip"} ${p.staying === 1 ? "it" : "they"} could be seen by ${wider}, so ${p.staying === 1 ? "it stays" : "they stay"} here. Only whoever added ${it(p.staying)} can choose to show ${it(p.staying)} more widely.`);
  if (p.activitiesLeft || p.routesLeft) {
    const what = [...(p.activitiesLeft ? [p.activitiesLeft === 1 ? "1 activity" : `${p.activitiesLeft} activities`] : []), ...(p.routesLeft ? [p.routesLeft === 1 ? "1 route" : `${p.routesLeft} routes`] : [])].join(" and ");
    const n = p.activitiesLeft + p.routesLeft;
    const stay = n === 1 ? "stays" : "stay";
    out.push(target ? `${what} of that day ${stay} on this trip: only whoever made ${target.title}, or an admin, can add ${it(n)} there.` : `${what} of that day ${stay} on this trip, because an activity has to be on a trip. You can delete ${it(n)} from the Activities tab.`);
  }
  return out;
}

export type MismatchMoved = { moved: number; activities: number; routes: number; notes: string[]; undo: string | null; to: { slug: string; title: string } | null };

/** Move it. Answers what went, what stayed and why, and a note for Undo. */
export async function moveMismatch(user: Editor, slug: string, key: string, targetId: string | null): Promise<MismatchMoved> {
  const source = await editableTrip(user, slug);
  const target = await targetOf(source, targetId);
  const p = await plan(user, source, key, target);
  const goingIds = p.going.map((g) => g.id);
  const carried = new Set(p.activityIds);
  // Photographs that go without their activity leave it; those that stay while their activity goes leave it too.
  const looseIds = p.going.filter((g) => !g.activityId || !carried.has(g.activityId)).map((g) => g.id);
  const stayingInMoved = p.activityIds.length ? await db.photo.findMany({ where: { tripId: source.id, activityId: { in: p.activityIds }, id: { notIn: goingIds } }, select: { id: true, activityId: true, activitySetById: true } }) : [];
  const covers = await db.activity.findMany({ where: { tripId: source.id, coverPhotoId: { not: null } }, select: { id: true, coverPhotoId: true } });
  const going = new Set(goingIds);
  // A cover is let go where the move parts it from what it fronts: the photograph went and the activity stayed, or
  // the other way round.
  const coversLost = covers.filter((a) => going.has(a.coverPhotoId!) !== carried.has(a.id));
  await db.$transaction(async (tx) => {
    if (p.activityIds.length) await tx.activity.updateMany({ where: { id: { in: p.activityIds }, tripId: source.id }, data: { tripId: target!.id } });
    if (p.trackIds.length) await tx.track.updateMany({ where: { id: { in: p.trackIds }, tripId: source.id }, data: { tripId: target!.id } });
    if (goingIds.length) await tx.photo.updateMany({ where: { id: { in: goingIds }, tripId: source.id }, data: { tripId: target?.id ?? null } });
    if (looseIds.length) await tx.photo.updateMany({ where: { id: { in: looseIds } }, data: { activityId: null, activitySetById: null } });
    if (stayingInMoved.length) await tx.photo.updateMany({ where: { id: { in: stayingInMoved.map((s) => s.id) } }, data: { activityId: null, activitySetById: null } });
    if (coversLost.length) await tx.activity.updateMany({ where: { id: { in: coversLost.map((a) => a.id) } }, data: { coverPhotoId: null } });
    if (source.coverPhotoId && going.has(source.coverPhotoId)) await tx.trip.update({ where: { id: source.id }, data: { coverPhotoId: null } });
  });
  // On the new trip, what came without its activity is filed by its time, as an upload there would be; what stayed
  // behind without its activity likewise on this one.
  if (target && looseIds.length) await refileByClock(target.id, { id: { in: looseIds } });
  if (stayingInMoved.length) await refileByClock(source.id, { id: { in: stayingInMoved.map((s) => s.id) } });
  if (target) await requestGeotag(target.id);
  if (p.trackIds.length) await requestGeotag(source.id);
  if (target) await rejudgeFromAction({ tripId: target.id });
  else if (goingIds.length && (await anyRelaxedRelease())) await rejudgeFromAction({ recheck: {} });
  forgetWrongTripSummary();
  const undo = goingIds.length || p.activityIds.length || p.trackIds.length
    ? remember({
        userId: user.id,
        from: source.id,
        to: target?.id ?? null,
        photos: [...p.going, ...stayingInMoved].map((g) => ({ id: g.id, activityId: g.activityId, activitySetById: g.activitySetById, went: going.has(g.id) })),
        activities: p.activityIds,
        tracks: p.trackIds,
        cover: source.coverPhotoId && going.has(source.coverPhotoId) ? source.coverPhotoId : null,
        activityCovers: coversLost.map((a) => ({ id: a.id, coverPhotoId: a.coverPhotoId! })),
      })
    : null;
  return { moved: goingIds.length, activities: p.activityIds.length, routes: p.trackIds.length, notes: leftBehind(p, target), undo, to: target ? { slug: target.slug, title: target.title } : null };
}

/** "They belong here": remembered on the trip, so the page does not ask about them again. */
export async function keepOnTrip(user: Editor, slug: string, key: string): Promise<void> {
  if (!KEY.test(key)) throw new ArrangeError("That is not a day or an activity of this trip.", 400);
  const trip = await editableTrip(user, slug);
  if (trip.wrongTripKept.includes(key)) return;
  await db.trip.update({ where: { id: trip.id }, data: { wrongTripKept: { push: key } } });
  forgetWrongTripSummary();
}

/*
 * Undo, as the placing screen's (see photos/place-undo): what the move changed is noted on the server for an hour,
 * and the browser or phone holds only a token for it. Only what is still exactly where the move left it goes back.
 */

type MoveNote = {
  at: number;
  userId: string;
  from: string;
  to: string | null;
  photos: { id: string; activityId: string | null; activitySetById: string | null; went: boolean }[];
  activities: string[];
  tracks: string[];
  cover: string | null;
  activityCovers: { id: string; coverPhotoId: string }[];
};

const TTL_MS = 60 * 60_000;
const holder = globalThis as unknown as { mismatchUndo?: Map<string, MoveNote> };
const store = (holder.mismatchUndo ??= new Map());

function remember(note: Omit<MoveNote, "at">, now = Date.now()): string {
  for (const [token, s] of store) if (now - s.at > TTL_MS) store.delete(token);
  const token = randomUUID();
  store.set(token, { ...note, at: now });
  return token;
}

/** Put a move back. Answers how many photographs went back; null when there is nothing to take back any more. */
export async function undoMismatchMove(user: Editor, token: string): Promise<{ back: number; slug: string } | null> {
  const note = store.get(token);
  if (!note || note.userId !== user.id || Date.now() - note.at > TTL_MS) return null;
  store.delete(token);
  const from = await db.trip.findUnique({ where: { id: note.from, deletingAt: null }, select: { id: true, slug: true, coverPhotoId: true } });
  if (!from) return null;
  const back = await db.$transaction(async (tx) => {
    if (note.activities.length) await tx.activity.updateMany({ where: { id: { in: note.activities }, tripId: note.to ?? "" }, data: { tripId: from.id } });
    if (note.tracks.length) await tx.track.updateMany({ where: { id: { in: note.tracks }, tripId: note.to ?? "" }, data: { tripId: from.id } });
    const onFrom = new Set((await tx.activity.findMany({ where: { tripId: from.id }, select: { id: true } })).map((a) => a.id));
    let n = 0;
    for (const p of note.photos) {
      // Each one only from where the move left it: on the other trip (or none), or here without its activity.
      const where = p.went ? { id: p.id, tripId: note.to } : { id: p.id, tripId: from.id, activityId: null };
      const activity = p.activityId && onFrom.has(p.activityId) ? { activityId: p.activityId, activitySetById: p.activitySetById } : { activityId: null, activitySetById: null };
      const r = await tx.photo.updateMany({ where, data: { tripId: from.id, ...activity } });
      if (p.went) n += r.count;
    }
    if (note.cover && !from.coverPhotoId) await tx.trip.updateMany({ where: { id: from.id, coverPhotoId: null }, data: { coverPhotoId: note.cover } });
    for (const c of note.activityCovers) await tx.activity.updateMany({ where: { id: c.id, coverPhotoId: null }, data: { coverPhotoId: c.coverPhotoId } });
    return n;
  });
  await requestGeotag(from.id);
  if (note.to) await requestGeotag(note.to);
  await rejudgeFromAction({ tripId: from.id });
  forgetWrongTripSummary();
  return { back, slug: from.slug };
}
