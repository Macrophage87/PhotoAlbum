import { db } from "@/lib/db";
import { oembed, YouTubeError } from "@/lib/video/youtube";
import { NOT_TRASHED } from "@/lib/photos/trash";
import { refreshTextEmbedding } from "./embed-photo";

/**
 * Re-check every embedded video against oEmbed. A definite 401/403/404 marks it unavailable (deleted or made
 * private); network trouble leaves the row untouched so a YouTube outage never flags the whole library.
 *
 * A title a member typed ("Grandpa's 80th birthday") is theirs and is never replaced. Only a title that is still
 * exactly what YouTube called the video when it was last seen follows YouTube's renaming of it; a video added before
 * that was recorded keeps whatever title it has.
 */
export async function checkExternalVideos(): Promise<{ checked: number; unavailable: number }> {
  const videos = await db.photo.findMany({ where: { ...NOT_TRASHED, kind: "EXTERNAL_VIDEO", provider: "YOUTUBE", externalId: { not: null } }, select: { id: true, externalId: true, title: true, exif: true } });
  let unavailable = 0;
  for (const v of videos) {
    try {
      const meta = await oembed(v.externalId!);
      const exif = v.exif && typeof v.exif === "object" && !Array.isArray(v.exif) ? (v.exif as Record<string, unknown>) : {};
      const youtubes = typeof exif.youtubeTitle === "string" && exif.youtubeTitle === v.title;
      const title = youtubes && meta.title ? meta.title : v.title;
      await db.photo.update({ where: { id: v.id }, data: { externalStatus: "AVAILABLE", externalCheckedAt: new Date(), title, exif: { ...exif, youtubeTitle: meta.title } } });
      if (title !== v.title) await refreshTextEmbedding(v.id);
    } catch (err) {
      if (err instanceof YouTubeError && err.code === "unavailable") {
        unavailable++;
        await db.photo.update({ where: { id: v.id }, data: { externalStatus: "UNAVAILABLE", externalCheckedAt: new Date() } });
      } else {
        console.warn(`[check-external-videos] ${v.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return { checked: videos.length, unavailable };
}
