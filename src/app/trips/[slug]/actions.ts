"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUserOrThrow } from "@/lib/auth/viewer";
import { fieldErrors, participantsFromForm, tripInputFromForm } from "@/lib/trips/validation";
import { generateToken } from "@/lib/auth/tokens";
import { enqueue } from "@/lib/jobs/boss";
import { QUEUES } from "@/lib/jobs/queues";
import type { TripFormState } from "@/app/trips/new/actions";
import { levelOf } from "@/lib/visibility/exposure";
import { writeContainerDescription } from "@/lib/annotation/container";
import { rejudgeFromAction } from "@/lib/annotation/rejudge-notice";
import { descriptionStaysHelpers } from "@/lib/annotation/helper-text";
import { changeTripAddress, deleteTripAs, editableTrip, removePhotosFromTrip, saveTripDetails, setTripCover, tripGone } from "@/lib/arrange/trip";
import { handWrittenStored } from "@/lib/arrange/common";
import { NAME_NOT_TO_BE_SHOWN, namesSomebodyRestricted } from "@/lib/people/forget";
import { albumNameCheck, NAME_CHECKS, nameCheckForTrip, tripNameCheck } from "@/lib/people/name-check";
import { noteRelaxedDescription } from "@/lib/annotation/relaxed-release";

/** The trip, where this member may change it: whoever made it, and admins (see lib/arrange/trip). */
async function loadEditableTrip(slug: string) {
  return editableTrip(await requireUserOrThrow(), slug);
}

const visibilitySchema = z.enum(["PRIVATE", "LINK", "PUBLIC"]);

/** Save the trip's details and, when the settings form sends one, its visibility, under a single button. */
export async function updateTrip(slug: string, _prev: TripFormState, fd: FormData): Promise<TripFormState> {
  const trip = await loadEditableTrip(slug);
  const parsed = tripInputFromForm(fd);
  if (!parsed.success) return { status: "error", fieldErrors: fieldErrors(parsed.error) };
  const v = parsed.data;
  const chosen = fd.has("visibility") ? visibilitySchema.safeParse(fd.get("visibility")) : null;
  if (chosen && !chosen.success) return { status: "error", message: "Pick who can see this trip." };
  const { changed } = await saveTripDetails(trip, v, chosen?.data, participantsFromForm(fd));
  if (changed) revalidatePath("/");
  revalidatePath(`/trips/${slug}`, "layout");
  redirect(`/trips/${slug}/settings?saved=1`);
}

export async function rotateShareToken(slug: string): Promise<void> {
  const trip = await loadEditableTrip(slug);
  if (trip.visibility !== "LINK") return;
  // Not a trip marked for deletion since it was read: its link was withdrawn with the mark.
  await db.trip.update({ where: { id: trip.id, deletingAt: null }, data: { shareToken: generateToken() } }).catch(tripGone);
  // New token, new rendition URLs: private caches keyed on the old ?v= stop matching.
  await db.photo.updateMany({ where: { tripId: trip.id }, data: { updatedAt: new Date(), imageVersion: { increment: 1 } } });
  revalidatePath(`/trips/${slug}/settings`);
}

/**
 * A new web address for the trip. It is made from the first title and never follows a rename, so it can still say
 * what the title no longer does — a forgotten person's name, say. Links to the old address stop working; there is
 * no redirect, since keeping the old address anywhere would keep what it said.
 */
export async function changeTripSlug(slug: string, fd: FormData): Promise<void> {
  const trip = await loadEditableTrip(slug);
  const wanted = z.string().trim().min(1).max(80).parse(fd.get("slug"));
  const next = await changeTripAddress(trip, wanted);
  revalidatePath("/", "layout");
  redirect(`/trips/${next}/settings?saved=1`);
}

/** Choose (or forget) the picture the trip is known by. The cover belongs to the trip, so it is the trip's to set. */
export async function setCoverPhoto(slug: string, photoId: string | null): Promise<void> {
  await setTripCover(await loadEditableTrip(slug), photoId);
  revalidatePath(`/trips/${slug}`, "layout");
  revalidatePath("/");
}

/**
 * Admins only. The trip, its activities and tracks go; every photo stays in the album and becomes a photo without a
 * trip, so nothing anyone uploaded is ever lost by deleting a container. A big trip lets go of its photographs a
 * batch at a time; see lib/trips/delete for the steps, and for how a deletion interrupted half-way is finished.
 */
export async function deleteTrip(slug: string): Promise<void> {
  const trip = await loadEditableTrip(slug);
  const done = await deleteTripAs(await requireUserOrThrow(), trip);
  revalidatePath("/", "layout");
  // A big one is finished by the worker; the Admin page says it is being deleted until then.
  redirect(done === "done" ? "/photos" : "/admin#being-deleted");
}

/** Clear track-derived positions and recompute them from the trip's current tracks. */
export async function regeotagPhotos(slug: string): Promise<void> {
  const trip = await loadEditableTrip(slug);
  await db.photo.updateMany({ where: { tripId: trip.id, gpsSource: "TRACK" }, data: { lat: null, lng: null, altitude: null, gpsSource: null } });
  await enqueue(QUEUES.geotagPhotos, { tripId: trip.id });
  revalidatePath(`/trips/${slug}`, "layout");
  redirect(`/trips/${slug}/settings?regeotag=1`);
}

/** Remove this trip's photos from every collection that shows them more widely than the trip does. */
export async function detachExposedFromCollections(slug: string): Promise<void> {
  const trip = await loadEditableTrip(slug);
  const level = levelOf(trip.visibility);
  const items = await db.collectionItem.findMany({ where: { photo: { tripId: trip.id } }, select: { id: true, photoId: true, collection: { select: { visibility: true, coverPhotoId: true, id: true } } } });
  const doomed = items.filter((i) => levelOf(i.collection.visibility) > level);
  if (doomed.length) {
    await db.collectionItem.deleteMany({ where: { id: { in: doomed.map((d) => d.id) } } });
    const covers = doomed.filter((d) => d.collection.coverPhotoId === d.photoId);
    for (const c of covers) await db.collection.update({ where: { id: c.collection.id }, data: { coverPhotoId: null } });
    await db.photo.updateMany({ where: { id: { in: doomed.map((d) => d.photoId) } }, data: { updatedAt: new Date(), imageVersion: { increment: 1 } } });
  }
  revalidatePath(`/trips/${slug}`, "layout");
  revalidatePath("/", "layout");
  redirect(`/trips/${slug}/settings?saved=1`);
}

/**
 * Take photographs off this trip. They stay in the album, with nothing claiming them, exactly as if they had never
 * been filed onto it — which is the point: a trip is an arrangement of the album, not a container things are
 * locked inside, and deleting a whole trip already leaves every photograph behind.
 *
 * Who may do it follows the same rule as taking something out of a collection. Whoever made the trip may tidy it,
 * whatever anyone else put on it; everybody else may take off the photographs they uploaded themselves.
 */
export async function removeFromTrip(slug: string, photoIds: string[]): Promise<{ removed: number; notYours: number }> {
  const user = await requireUserOrThrow();
  const asked = z.array(z.string().min(1)).min(1).max(500).parse(photoIds);
  const r = await removePhotosFromTrip(user, slug, asked);
  if (!r.removed && r.notYours === asked.length) return r;
  revalidatePath(`/trips/${slug}`, "layout");
  revalidatePath("/", "layout");
  return r;
}

/** Long enough to be either: a description somebody writes out, or a note for the helper to build one around. */
const DESCRIPTION_TEXT = z.string().max(4000);

/**
 * Write the trip's description by hand, from the header where it is read.
 *
 * It is still on the settings form, with everything else that shapes a trip. This is the quick path, and the one
 * that sits beside the button that asks the helper. An empty box clears it rather than storing a blank line.
 */
export async function setTripDescription(slug: string, text: string): Promise<void> {
  const trip = await loadEditableTrip(slug);
  const description = DESCRIPTION_TEXT.parse(text).trim();
  await db.trip.update({ where: { id: trip.id }, data: { description: description || null, ...(await handWrittenStored(trip, description)), descriptionByHelper: descriptionStaysHelpers(trip, description) } });
  revalidatePath(`/trips/${slug}`, "layout");
}

/**
 * Show the trip's description to everyone who may open the trip, or keep it for the family. The one way a
 * members-only description becomes public: saving it, however it was edited, never does.
 */
export async function setTripDescriptionShared(slug: string, everyone: boolean): Promise<void> {
  const trip = await loadEditableTrip(slug);
  // Never the helper's description while it names somebody who may not be named there (see namesSomebodyRestricted),
  // checked at the trip's level (name-check.ts); a member's own words are theirs to show, as their captions are.
  if (everyone && trip.descriptionByHelper && (await namesSomebodyRestricted([trip.description], [], await nameCheckForTrip(trip.id)))) throw new Error(NAME_NOT_TO_BE_SHOWN);
  await db.trip.update({ where: { id: trip.id }, data: { descriptionMembersOnly: !everyone, descriptionSharedAt: everyone ? new Date() : null } });
  await noteRelaxedDescription("trip", trip.id);
  revalidatePath(`/trips/${slug}`, "layout");
}

/**
 * How names are checked before this trip's words are shown to everyone: the album's ("INHERIT"), or its own (see
 * lib/people/name-check). Whoever arranges the trip decides, recorded with who and when. Made stricter than it was,
 * what the trip already shows is checked again in the background at once (and by the nightly sweep, should that not
 * run); made relaxed, nothing kept for the family is let out by it.
 */
export async function setTripNameCheck(slug: string, fd: FormData): Promise<void> {
  const user = await requireUserOrThrow();
  const trip = await loadEditableTrip(slug);
  const chosen = z.enum(["INHERIT", ...NAME_CHECKS]).parse(fd.get("nameCheck"));
  const level = chosen === "INHERIT" ? null : chosen;
  const album = await albumNameCheck();
  const stricter = tripNameCheck(trip, album) === "RELAXED" && tripNameCheck({ nameCheck: level }, album) === "STRICT";
  const now = new Date();
  await db.trip.update({ where: { id: trip.id, deletingAt: null }, data: { nameCheck: level, nameCheckSetAt: now, nameCheckSetById: user.id } }).catch(tripGone);
  // What it shows that was judged relaxed is checked again now; the nightly sweep does it too, should this not run.
  if (stricter) await rejudgeFromAction({ recheck: { tripId: trip.id } });
  revalidatePath(`/trips/${slug}`, "layout");
}

/**
 * Ask the helper to write the trip's description, from a dozen of its photographs spread across the whole of it
 * and whatever the person pressing the button typed into the box first.
 *
 * Returned as well as saved, so what comes back can be edited before it is kept.
 */
export async function describeTripWithAi(slug: string, note?: string): Promise<string> {
  const trip = await loadEditableTrip(slug);
  const written = await writeContainerDescription("trip", trip.id, DESCRIPTION_TEXT.parse(note ?? ""));
  revalidatePath(`/trips/${slug}`, "layout");
  return written;
}
