import { z } from "zod";
import { db } from "@/lib/db";
import { annotationSchema, toStored, type StoredAnnotation } from "@/lib/annotation/schema";
import { helperText, judgeHelperText, knownNamesLook } from "@/lib/annotation/members-only";
import { refreshTextEmbedding } from "@/lib/jobs/handlers/embed-photo";
import { nameCheckForPhoto } from "@/lib/people/name-check";
import { noteRelaxedRelease } from "@/lib/annotation/relaxed-release";

/** The fields a member may change in the helper's text; any left out keep what the helper (or the family) wrote. */
export const helperEditSchema = annotationSchema.omit({ estimatedYear: true }).partial();
export type HelperEdit = z.infer<typeof helperEditSchema>;

/**
 * A member's edit of the helper's text for one item, saved as the item page's Description card saves it: from then
 * on re-annotation never overwrites it, a name typed in keeps it for the family, and it is searched by afresh.
 * `place`, `activity`, `visibleText` and `mood` are taken as given (null clears them), as that form always sends
 * them; the rest keep what was there when left out. Whoever may change the item is checked by the caller. Answers
 * false when there is no such item.
 */
export async function saveHelperEdit(photoId: string, next: HelperEdit): Promise<boolean> {
  const photo = await db.photo.findUnique({ where: { id: photoId }, select: { annotation: true, annotationMembersOnly: true, annotationTitleOnly: true, annotationTitleWords: true, annotationTitleFrom: true, annotationSharedAt: true, context: true } });
  if (!photo) return false;
  const current = (photo.annotation ?? {}) as Partial<StoredAnnotation>;
  const merged = toStored({
    title: current.title ?? "",
    caption: next.caption ?? current.caption ?? "",
    description: next.description ?? current.description ?? "",
    tags: next.tags ?? current.tags ?? [],
    place: next.place ?? null,
    activity: next.activity ?? null,
    objects: next.objects ?? current.objects ?? [],
    visibleText: next.visibleText ?? null,
    season: current.season ?? "unknown",
    mood: next.mood ?? null,
    searchSummary: current.searchSummary ?? "",
    estimatedYear: null,
    estimatedPlace: null,
  });
  // An edit can add a name as easily as take one out, and never makes members-only text public again; that takes
  // "show it to everyone". Text somebody has shown to everyone is theirs, and is held again only if it now names
  // somebody.
  const judged = photo.annotationSharedAt
    ? { membersOnly: (await knownNamesLook(await nameCheckForPhoto(photoId)))({ texts: [merged.title, merged.caption, merged.description, merged.place], lists: [merged.searchSummary, ...merged.tags], said: helperText(merged) }), titleOnly: false }
    : await judgeHelperText(photoId, merged, photo.context);
  const membersOnly = photo.annotationMembersOnly || judged.membersOnly;
  // Held only for a private title's word before, and nothing stronger now: publishing that trip still lifts it.
  const hard = judged.membersOnly && !judged.titleOnly;
  const titleOnly = photo.annotationMembersOnly ? photo.annotationTitleOnly && !hard : judged.titleOnly;
  await db.photo.update({ where: { id: photoId }, data: { annotation: merged, annotationSource: "EDITED", annotationMembersOnly: membersOnly, annotationTitleOnly: membersOnly && titleOnly,
      // A title-word flag remembers every word and container that ever caused it, so lifting it asks about all of them.
      annotationTitleWords: membersOnly && titleOnly ? [...new Set([...photo.annotationTitleWords, ...(judged.titleWords ?? [])])] : [],
      annotationTitleFrom: membersOnly && titleOnly ? [...new Set([...photo.annotationTitleFrom, ...(judged.titleFrom ?? [])])] : [],
      ...(membersOnly ? { annotationSharedAt: null } : {}) } });
  // Shown only because a relaxed excuse lets it be, or edited so it needs none: marked or cleared (relaxed-release.ts).
  await noteRelaxedRelease(photoId);
  // The caption and description are part of what the item is searched by.
  await refreshTextEmbedding(photoId);
  return true;
}
