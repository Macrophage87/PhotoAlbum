import { db } from "@/lib/db";
import { NOT_TRASHED } from "@/lib/photos/trash";

export { RELATION_LABEL, orderPair } from "./relations";

/** What `altFor` reads, so a linked photo is heard by what it shows rather than by its file's name. */
const ALT_SELECT = { kind: true, title: true, membersTitle: true, context: true, annotation: true, annotationMembersOnly: true, takenAt: true, tzOffsetMin: true, placeName: true, trip: { select: { timezone: true } } } as const;

export async function linkedPhotos(photoId: string) {
  const links = await db.photoLink.findMany({
    // A link to something in the trash is not shown: the strip of related photographs is a gallery like any other.
    where: { OR: [{ photoAId: photoId, photoB: NOT_TRASHED }, { photoBId: photoId, photoA: NOT_TRASHED }] },
    include: {
      photoA: { select: { id: true, caption: true, originalName: true, updatedAt: true, imageVersion: true, status: true, width: true, height: true, ...ALT_SELECT } },
      photoB: { select: { id: true, caption: true, originalName: true, updatedAt: true, imageVersion: true, status: true, width: true, height: true, ...ALT_SELECT } },
    },
    orderBy: { createdAt: "asc" },
  });
  return links.map((l) => ({ linkId: l.id, relation: l.relation, note: l.note, other: l.photoAId === photoId ? l.photoB : l.photoA }));
}
