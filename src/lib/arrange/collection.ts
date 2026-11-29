import { db } from "@/lib/db";
import { generateToken } from "@/lib/auth/tokens";
import { canEditContainer, editableMediaIds, isAdmin, NOT_YOUR_CONTAINER, type Editor } from "@/lib/auth/ownership";
import { descriptionStaysHelpers } from "@/lib/annotation/helper-text";
import { rejudgeFromAction } from "@/lib/annotation/rejudge-notice";
import { isCoverable } from "@/lib/photos/cover";
import { uniqueSlug } from "@/lib/trips/slug";
import type { CollectionInput } from "@/lib/collections/validation";
import { ArrangeError, handWrittenStored, type Visibility } from "./common";

/** The collection, where this member may change it: whoever gathered it, and admins. */
export async function editableCollection(user: Editor, slug: string) {
  const collection = await db.collection.findUnique({ where: { slug } });
  if (!collection) throw new ArrangeError("Collection not found", 404);
  if (!canEditContainer(user, collection)) throw new ArrangeError(NOT_YOUR_CONTAINER, 403);
  return collection;
}

export type EditableCollection = Awaited<ReturnType<typeof editableCollection>>;

/** Bump the versioned URLs of a collection's items so shared caches stop matching after a change in exposure. */
export async function bumpItemVersions(collectionId: string) {
  await db.photo.updateMany({ where: { collections: { some: { collectionId } } }, data: { updatedAt: new Date(), imageVersion: { increment: 1 } } });
}

/** Save the collection's details and, when one is given, its visibility. Answers whether its visibility changed. */
export async function saveCollectionDetails(collection: EditableCollection, v: CollectionInput, visibility: Visibility | undefined): Promise<{ changed: boolean }> {
  const changed = visibility !== undefined && visibility !== collection.visibility;
  await db.collection.update({
    where: { id: collection.id },
    data: {
      title: v.title,
      description: v.description,
      ...(await handWrittenStored(collection, v.description)),
      descriptionByHelper: descriptionStaysHelpers(collection, v.description),
      themeKey: v.themeKey,
      // A link is minted the first time this collection is shared that way, and dropped whenever it stops being.
      ...(changed ? { visibility, shareToken: visibility === "LINK" ? (collection.shareToken ?? generateToken()) : null } : {}),
    },
  });
  if (changed) await bumpItemVersions(collection.id);
  // Whether a word of its title gives anything away depends on who may open it: judged again in the background.
  if (changed || v.title !== collection.title) await rejudgeFromAction({ collectionId: collection.id });
  return { changed };
}

/**
 * A new web address for the collection: made from what was typed, and never following a rename. Links to the old
 * address stop working; nothing keeps it to redirect from. Answers the address as saved.
 */
export async function changeCollectionAddress(collection: EditableCollection, wanted: string): Promise<string> {
  const next = await uniqueSlug(wanted, async (s) => Boolean(await db.collection.findFirst({ where: { slug: s, id: { not: collection.id } }, select: { id: true } })));
  if (next !== collection.slug) await db.collection.update({ where: { id: collection.id }, data: { slug: next } });
  return next;
}

/** Choose (or forget) the picture the collection is known by: one of its own finished photographs. */
export async function setCollectionCoverPhoto(collection: EditableCollection, photoId: string | null): Promise<void> {
  if (photoId) {
    const item = await db.collectionItem.findFirst({ where: { collectionId: collection.id, photoId }, select: { photo: { select: { status: true, trashedAt: true, width: true } } } });
    if (!item) throw new ArrangeError("Photo is not in this collection", 404);
    // Still processing, failed, or in the trash: there is no picture to lead with.
    if (!isCoverable(item.photo)) throw new ArrangeError("Only a finished photo can be the cover", 400);
  }
  await db.collection.update({ where: { id: collection.id }, data: { coverPhotoId: photoId } });
}

/** Admins only. The collection and its membership rows go; the photos stay in the album and on their trips. */
export async function deleteCollectionAs(user: Editor, collection: EditableCollection): Promise<void> {
  if (!isAdmin(user)) throw new ArrangeError("Only an admin can delete a collection", 403);
  // Who may fetch its photographs changes with it (a share link or public collection gone): their addresses move,
  // in the same transaction, so a cached copy under the old address is not served past it.
  await db.$transaction([
    db.photo.updateMany({ where: { collections: { some: { collectionId: collection.id } } }, data: { updatedAt: new Date(), imageVersion: { increment: 1 } } }),
    db.collection.delete({ where: { id: collection.id } }),
  ]);
}

/**
 * Add photos to a collection (those already in it are skipped), answering how many were added. What this asks of a
 * member is rights over the photographs, not over the collection: their own, or anything for an admin.
 */
export async function addPhotosToCollection(user: Editor, collectionId: string, photoIds: string[]): Promise<{ added: number; slug: string | null }> {
  const list = await editableMediaIds(user, photoIds);
  if (!list.length) return { added: 0, slug: null };
  const collection = await db.collection.findUnique({ where: { id: collectionId }, select: { id: true, slug: true } });
  if (!collection) throw new ArrangeError("Collection not found", 404);
  const [existing, photos, last] = await Promise.all([
    db.collectionItem.findMany({ where: { collectionId, photoId: { in: list } }, select: { photoId: true } }),
    db.photo.findMany({ where: { id: { in: list } }, select: { id: true } }),
    db.collectionItem.findFirst({ where: { collectionId }, orderBy: { position: "desc" }, select: { position: true } }),
  ]);
  const held = new Set(existing.map((e) => e.photoId));
  const fresh = photos.map((p) => p.id).filter((id) => !held.has(id));
  let position = (last?.position ?? -1) + 1;
  if (fresh.length) {
    await db.collectionItem.createMany({ data: fresh.map((photoId) => ({ collectionId, photoId, addedById: user.id, position: position++ })) });
    await db.collection.update({ where: { id: collectionId }, data: { updatedAt: new Date() } });
    await bumpItemVersions(collectionId);
    await rejudgeFromAction({ collectionId });
  }
  return { added: fresh.length, slug: collection.slug };
}

/**
 * Take photos out of a collection; they stay in the album. Taking one out is the same decision as putting it in —
 * unless the collection is yours, when tidying it is.
 */
export async function removePhotosFromCollection(user: Editor, collectionId: string, asked: string[]): Promise<{ removed: number; notYours: number; slug: string | null }> {
  const collectionOwner = await db.collection.findUnique({ where: { id: collectionId }, select: { createdById: true } });
  const list = collectionOwner && canEditContainer(user, collectionOwner) ? asked : await editableMediaIds(user, asked);
  const notYours = asked.length - list.length;
  if (!list.length) return { removed: 0, notYours, slug: null };
  const collection = await db.collection.findUnique({ where: { id: collectionId }, select: { slug: true, coverPhotoId: true } });
  if (!collection) return { removed: 0, notYours, slug: null };
  // Only what is really in this collection is taken out, counted, and given a new address for its pictures; an id
  // that was never in it is left exactly as it was.
  const inIt = (await db.collectionItem.findMany({ where: { collectionId, photoId: { in: list } }, select: { photoId: true } })).map((i) => i.photoId);
  if (!inIt.length) return { removed: 0, notYours, slug: collection.slug };
  const gone = await db.collectionItem.deleteMany({ where: { collectionId, photoId: { in: inIt } } });
  if (collection.coverPhotoId && inIt.includes(collection.coverPhotoId)) await db.collection.update({ where: { id: collectionId }, data: { coverPhotoId: null } });
  await db.photo.updateMany({ where: { id: { in: inIt } }, data: { updatedAt: new Date(), imageVersion: { increment: 1 } } });
  return { removed: gone.count, notYours, slug: collection.slug };
}

/** Persist an explicit item order (item ids, in the new order); from now on the collection opens in it. */
export async function reorderCollectionItems(collection: EditableCollection, order: string[]): Promise<void> {
  await db.$transaction([
    ...order.map((id, position) => db.collectionItem.updateMany({ where: { id, collectionId: collection.id }, data: { position } })),
    // From now on the collection opens in this order rather than favourites first.
    db.collection.update({ where: { id: collection.id }, data: { arrangedAt: new Date() } }),
  ]);
}

/** Order the items by the date each photo was taken, undated last, and keep that order. */
export async function sortCollectionItemsByDate(collection: EditableCollection): Promise<void> {
  const items = await db.collectionItem.findMany({ where: { collectionId: collection.id }, select: { id: true, photo: { select: { takenAt: true, createdAt: true } } } });
  items.sort((a, b) => (a.photo.takenAt?.getTime() ?? Infinity) - (b.photo.takenAt?.getTime() ?? Infinity) || a.photo.createdAt.getTime() - b.photo.createdAt.getTime());
  await db.$transaction([
    ...items.map((it, position) => db.collectionItem.update({ where: { id: it.id }, data: { position } })),
    db.collection.update({ where: { id: collection.id }, data: { arrangedAt: new Date() } }),
  ]);
}
