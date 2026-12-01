"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { requireUserOrThrow } from "@/lib/auth/viewer";
import { canEditMedia, NOT_YOURS } from "@/lib/auth/ownership";
import { storage } from "@/lib/storage";
import { enqueue } from "@/lib/jobs/boss";
import { QUEUES } from "@/lib/jobs/queues";
import { canonicalUrl, fetchDuration, fetchThumbnail, oembed, parseYouTubeUrl } from "@/lib/video/youtube";
import { addYouTube, instantFor } from "@/lib/video/add-youtube";
import { addToCollection } from "@/app/collections/actions";
import { refreshTextEmbedding } from "@/lib/jobs/handlers/embed-photo";

export type VideoFormState = { status: "idle" } | { status: "error"; message: string } | { status: "done"; photoId: string; title: string };

const addSchema = z.object({
  url: z.string().trim().min(1, "Paste a YouTube link"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  tripId: z.string().optional().transform((v) => v || null),
  collectionId: z.string().optional().transform((v) => v || null),
});

/**
 * Embed an unlisted (or public) YouTube video as a media item: fetch its title and poster through oEmbed, store
 * the poster locally so grids never call YouTube, and reuse the photo pipeline for renditions.
 */
export async function addYouTubeVideo(_prev: VideoFormState, fd: FormData): Promise<VideoFormState> {
  const user = await requireUserOrThrow();
  const parsed = addSchema.safeParse({ url: fd.get("url"), date: fd.get("date"), tripId: fd.get("tripId") ?? undefined, collectionId: fd.get("collectionId") ?? undefined });
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message ?? "Check the form" };
  const { url, date, tripId, collectionId } = parsed.data;
  const added = await addYouTube(user.id, { url, date, tripId });
  if (added.status === "error") return added;
  if (collectionId) await addToCollection(collectionId, [added.photoId]);

  revalidatePath("/", "layout");
  return added;
}

const updateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  url: z.string().trim().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export type VideoEditState =
  | { status: "idle" }
  | { status: "saved" }
  // What was typed comes back with the message, so the form is not emptied.
  | { status: "error"; message: string; typed: { title: string; url: string; date: string } };

/**
 * Retitle, change the date, or point the item at a different YouTube video (which refreshes the poster). A mistake
 * is answered as state for the form to show: a thrown message never reaches the member in a production build.
 */
export async function updateExternalVideo(photoId: string, _prev: VideoEditState, fd: FormData): Promise<VideoEditState> {
  const user = await requireUserOrThrow();
  const photo = await db.photo.findUnique({ where: { id: photoId }, include: { trip: { select: { timezone: true } } } });
  if (!photo || photo.kind !== "EXTERNAL_VIDEO") throw new Error("Not an embedded video");
  if (!canEditMedia(user, photo)) throw new Error(NOT_YOURS);
  const typed = { title: String(fd.get("title") ?? ""), url: String(fd.get("url") ?? ""), date: String(fd.get("date") ?? "") };
  const parsed = updateSchema.safeParse(typed);
  if (!parsed.success) return { status: "error", message: "Fill in the title, the link and the date.", typed };
  const v = parsed.data;
  const id = parseYouTubeUrl(v.url);
  if (!id) return { status: "error", message: "That does not look like a YouTube link. Copy the link from YouTube's Share button and paste it here.", typed };
  const { takenAt, tzOffsetMin } = instantFor(v.date, photo.trip?.timezone ?? null);
  const data: Parameters<typeof db.photo.update>[0]["data"] = { title: v.title, titleByHelper: false, takenAt, tzOffsetMin, takenAtSource: "MANUAL" };
  if (id !== photo.externalId) {
    const meta = await oembed(id);
    const poster = await fetchThumbnail(id);
    await storage().putBuffer(photo.originalPath, poster);
    Object.assign(data, { externalId: id, externalUrl: canonicalUrl(id), externalStatus: "AVAILABLE", externalCheckedAt: new Date(), durationS: await fetchDuration(id), status: "PENDING", exif: { youtubeAuthor: meta.authorName, youtubeTitle: meta.title } });
    await db.photo.update({ where: { id: photoId }, data });
    await enqueue(QUEUES.processPhoto, { photoId, tripId: photo.tripId, mode: "renditions" });
  } else {
    await db.photo.update({ where: { id: photoId }, data });
  }
  if (v.title !== photo.title) await refreshTextEmbedding(photoId);
  revalidatePath(`/photos/${photoId}`);
  revalidatePath("/", "layout");
  return { status: "saved" };
}
