"use server";

import { revalidatePath } from "next/cache";
import { candidatePhotoPage } from "@/lib/photos/page";
import { parsePickerFilter } from "@/lib/photos/picker-filter";
import { toGridPhoto } from "@/components/photos/toGrid";
import type { GridPhoto } from "@/components/photos/PhotoGrid";
import { redirect } from "next/navigation";
import { z } from "zod";
import { db } from "@/lib/db";
import { levelOf } from "@/lib/visibility/exposure";
import { requireUserOrThrow } from "@/lib/auth/viewer";
import { generateToken } from "@/lib/auth/tokens";
import { uniqueSlug } from "@/lib/trips/slug";
import { handWrittenStored } from "@/lib/arrange/common";
import { addPhotosToCollection, bumpItemVersions, changeCollectionAddress, deleteCollectionAs, editableCollection, removePhotosFromCollection, reorderCollectionItems, saveCollectionDetails, setCollectionCoverPhoto, sortCollectionItemsByDate } from "@/lib/arrange/collection";
import { NAME_NOT_TO_BE_SHOWN, namesSomebodyRestricted } from "@/lib/people/forget";
import { nameCheckForContainer } from "@/lib/people/name-check";
import { noteRelaxedDescription } from "@/lib/annotation/relaxed-release";
import { fieldErrors } from "@/lib/trips/validation";
import { collectionInputFromForm } from "@/lib/collections/validation";
import { writeContainerDescription } from "@/lib/annotation/container";
import type { TripFormState } from "@/app/trips/new/actions";
import { descriptionStaysHelpers } from "@/lib/annotation/helper-text";
import { searchParamsObject } from "@/lib/search-params";

export type CollectionFormState = TripFormState;

/** The collection, where this member may change it: whoever gathered it, and admins. */
async function loadEditableCollection(slug: string) {
  return editableCollection(await requireUserOrThrow(), slug);
}

/**
 * A new web address for the collection: made from its first title and never following a rename, it can still say
 * what the title no longer does. Links to the old address stop working; nothing keeps it to redirect from.
 */
export async function changeCollectionSlug(slug: string, fd: FormData): Promise<void> {
  const collection = await loadEditableCollection(slug);
  const wanted = z.string().trim().min(1).max(80).parse(fd.get("slug"));
  const next = await changeCollectionAddress(collection, wanted);
  revalidatePath("/", "layout");
  redirect(`/collections/${next}/settings?saved=1`);
}

export async function createCollection(_prev: CollectionFormState, fd: FormData): Promise<CollectionFormState> {
  const user = await requireUserOrThrow();
  const parsed = collectionInputFromForm(fd);
  if (!parsed.success) return { status: "error", fieldErrors: fieldErrors(parsed.error) };
  const v = parsed.data;
  const slug = await uniqueSlug(v.title, async (s) => Boolean(await db.collection.findUnique({ where: { slug: s }, select: { id: true } })));
  await db.collection.create({ data: { slug, title: v.title, description: v.description, ...(await handWrittenStored(null, v.description)), themeKey: v.themeKey, createdById: user.id } });
  revalidatePath("/");
  redirect(`/collections/${slug}`);
}

const visibilitySchema = z.enum(["PRIVATE", "LINK", "PUBLIC"]);

/** Save the collection's details and, when the settings form sends one, its visibility, under a single button. */
export async function updateCollection(slug: string, _prev: CollectionFormState, fd: FormData): Promise<CollectionFormState> {
  const collection = await loadEditableCollection(slug);
  const parsed = collectionInputFromForm(fd);
  if (!parsed.success) return { status: "error", fieldErrors: fieldErrors(parsed.error) };
  const v = parsed.data;
  const chosen = fd.has("visibility") ? visibilitySchema.safeParse(fd.get("visibility")) : null;
  if (chosen && !chosen.success) return { status: "error", message: "Pick who can see this collection." };
  await saveCollectionDetails(collection, v, chosen?.data);
  revalidatePath(`/collections/${slug}`, "layout");
  revalidatePath("/");
  redirect(`/collections/${slug}/settings?saved=1`);
}

export async function rotateCollectionShareToken(slug: string): Promise<void> {
  const collection = await loadEditableCollection(slug);
  if (collection.visibility !== "LINK") return;
  await db.collection.update({ where: { id: collection.id }, data: { shareToken: generateToken() } });
  await bumpItemVersions(collection.id);
  revalidatePath(`/collections/${slug}/settings`);
}

/**
 * Choose (or forget) the picture the collection is known by: one of its own finished photographs. The same
 * photograph may front other collections too, as it may sit in them.
 */
export async function setCollectionCover(slug: string, photoId: string | null): Promise<void> {
  await setCollectionCoverPhoto(await loadEditableCollection(slug), photoId);
  revalidatePath(`/collections/${slug}`, "layout");
  revalidatePath("/");
}

/** Admins only. The collection and its membership rows go; the photos stay in the album and on their trips. */
export async function deleteCollection(slug: string): Promise<void> {
  const collection = await loadEditableCollection(slug);
  await deleteCollectionAs(await requireUserOrThrow(), collection);
  revalidatePath("/", "layout");
  redirect("/");
}

const ids = z.array(z.string().min(1)).min(1).max(500);

/**
 * Add photos to a collection (existing members are skipped). Returns how many were added.
 *
 * What this asks of a member is rights over the photographs, not over the collection: filing your own pictures
 * under "Christmas mornings" is the ordinary use of a family collection, and putting somebody else's there —
 * which can widen who sees it — is not yours to do.
 */
export async function addToCollection(collectionId: string, photoIds: string[]): Promise<number> {
  const user = await requireUserOrThrow();
  const { added, slug } = await addPhotosToCollection(user, collectionId, ids.parse(photoIds));
  if (slug === null) return 0;
  revalidatePath(`/collections/${slug}`, "layout");
  revalidatePath("/", "layout");
  return added;
}

export async function removeFromCollection(collectionId: string, photoIds: string[]): Promise<{ removed: number; notYours: number }> {
  const user = await requireUserOrThrow();
  // Taking a photo out is the same decision as putting it in — unless the collection is yours, when tidying it is.
  const { removed, notYours, slug } = await removePhotosFromCollection(user, collectionId, ids.parse(photoIds));
  if (slug === null) return { removed, notYours };
  revalidatePath(`/collections/${slug}`, "layout");
  revalidatePath("/", "layout");
  return { removed, notYours };
}

/** Toggle a single photo's membership from the photo page. */
export async function togglePhotoInCollection(photoId: string, collectionId: string, member: boolean): Promise<void> {
  if (member) await addToCollection(collectionId, [photoId]);
  else await removeFromCollection(collectionId, [photoId]);
  revalidatePath(`/photos/${photoId}`);
}

const orderSchema = z.array(z.string().min(1)).max(5000);

/** Persist an explicit item order (the full list of item ids in the new order). */
export async function reorderCollection(slug: string, itemIds: string[]): Promise<void> {
  const collection = await loadEditableCollection(slug);
  await reorderCollectionItems(collection, orderSchema.parse(itemIds));
  revalidatePath(`/collections/${slug}`, "layout");
}

/** Order the items by the date each photo was taken, undated last. */
export async function sortCollectionByDate(slug: string): Promise<void> {
  await sortCollectionItemsByDate(await loadEditableCollection(slug));
  revalidatePath(`/collections/${slug}`, "layout");
}

/**
 * After lowering a collection's visibility: remove its items from every other collection that is more visible than
 * this one now is. Trips cannot be changed from here; the settings page links to them.
 */
export async function detachExposedFromOtherCollections(slug: string): Promise<void> {
  const collection = await loadEditableCollection(slug);
  const level = levelOf(collection.visibility);
  const items = await db.collectionItem.findMany({ where: { collectionId: collection.id }, select: { photoId: true } });
  const others = await db.collectionItem.findMany({ where: { photoId: { in: items.map((i) => i.photoId) }, collectionId: { not: collection.id } }, select: { id: true, photoId: true, collection: { select: { id: true, visibility: true, coverPhotoId: true } } } });
  const doomed = others.filter((i) => levelOf(i.collection.visibility) > level);
  if (doomed.length) {
    await db.collectionItem.deleteMany({ where: { id: { in: doomed.map((d) => d.id) } } });
    for (const c of doomed.filter((d) => d.collection.coverPhotoId === d.photoId)) await db.collection.update({ where: { id: c.collection.id }, data: { coverPhotoId: null } });
    await db.photo.updateMany({ where: { id: { in: doomed.map((d) => d.photoId) } }, data: { updatedAt: new Date(), imageVersion: { increment: 1 } } });
  }
  revalidatePath(`/collections/${slug}`, "layout");
  revalidatePath("/", "layout");
  redirect(`/collections/${slug}/settings?saved=1`);
}

/**
 * The next page of the "add existing photos" picker, as grid items. The filter arrives as the query string the page
 * itself is showing, so it is read back the same way the page read it and cannot mean something different here.
 */
export async function moreCandidates(slug: string, query: string, cursor: string): Promise<{ photos: GridPhoto[]; nextCursor: string | null }> {
  const me = await requireUserOrThrow();
  const collection = await db.collection.findUnique({ where: { slug }, select: { id: true } });
  if (!collection) throw new Error("Collection not found");
  const filter = parsePickerFilter(searchParamsObject(new URLSearchParams(query)));
  const page = await candidatePhotoPage({ kind: "collection", id: collection.id }, filter, { cursor });
  return { photos: page.photos.map((p) => toGridPhoto(p, null, me)), nextCursor: page.nextCursor };
}

/** Long enough to be either: a description somebody writes out, or a note for the helper to build one around. */
const DESCRIPTION_TEXT = z.string().max(4000);

/** Write the collection's description by hand, from the header where it is read. An empty box clears it. */
export async function setCollectionDescription(slug: string, text: string): Promise<void> {
  const collection = await loadEditableCollection(slug);
  const description = DESCRIPTION_TEXT.parse(text).trim();
  await db.collection.update({ where: { id: collection.id }, data: { description: description || null, ...(await handWrittenStored(collection, description)), descriptionByHelper: descriptionStaysHelpers(collection, description) } });
  revalidatePath(`/collections/${slug}`, "layout");
}

/** Show the collection's description to everyone who may open it, or keep it for the family; see setTripDescriptionShared. */
export async function setCollectionDescriptionShared(slug: string, everyone: boolean): Promise<void> {
  const collection = await loadEditableCollection(slug);
  // Never the helper's description while it names somebody who may not be named there (see namesSomebodyRestricted),
  // checked at the album's level, which is a collection's (name-check.ts); a member's own words are theirs to show.
  if (everyone && collection.descriptionByHelper && (await namesSomebodyRestricted([collection.description], [], await nameCheckForContainer("collection", collection.id)))) throw new Error(NAME_NOT_TO_BE_SHOWN);
  await db.collection.update({ where: { id: collection.id }, data: { descriptionMembersOnly: !everyone, descriptionSharedAt: everyone ? new Date() : null } });
  await noteRelaxedDescription("collection", collection.id);
  revalidatePath(`/collections/${slug}`, "layout");
}

/**
 * Ask the helper what ties this gathering together, from a dozen of its photographs and whatever the person
 * pressing the button typed first. Returned as well as saved, so it can be edited before it is kept.
 */
export async function describeCollectionWithAi(slug: string, note?: string): Promise<string> {
  const collection = await loadEditableCollection(slug);
  const written = await writeContainerDescription("collection", collection.id, DESCRIPTION_TEXT.parse(note ?? ""));
  revalidatePath(`/collections/${slug}`, "layout");
  return written;
}
