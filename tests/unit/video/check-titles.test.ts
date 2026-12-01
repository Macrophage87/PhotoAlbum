import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { resetTestDb } from "../helpers/reset";

const yt = vi.hoisted(() => ({ title: "VID_20250812_1403" }));
vi.mock("@/lib/video/youtube", async (orig) => ({ ...((await orig()) as object), oembed: async () => ({ title: yt.title, authorName: "Nana" }) }));
vi.mock("@/lib/jobs/handlers/embed-photo", () => ({ refreshTextEmbedding: async () => undefined }));

import { checkExternalVideos } from "@/lib/jobs/handlers/check-external-videos";

/** The weekly check of embedded videos: YouTube's word on whether a video is still there, never on its title. */
describe("the weekly YouTube check", () => {
  let uploaderId: string;
  const video = (title: string, exif: object) =>
    db.photo.create({ data: { uploaderId, kind: "EXTERNAL_VIDEO", provider: "YOUTUBE", externalId: "dQw4w9WgXcQ", title, exif, originalName: "v.jpg", mimeType: "image/jpeg", storageKey: "k", originalPath: "k/original.jpg", sizeBytes: 1, status: "READY" } });
  beforeEach(async () => {
    await resetTestDb();
    uploaderId = (await db.user.create({ data: { email: "y@example.com", role: "MEMBER" } })).id;
    yt.title = "VID_20250812_1403 (remastered)";
  });

  it("keeps a title a member typed", async () => {
    const v = await video("Grandpa's 80th birthday", { youtubeTitle: "VID_20250812_1403" });
    await checkExternalVideos();
    expect((await db.photo.findUniqueOrThrow({ where: { id: v.id } })).title).toBe("Grandpa's 80th birthday");
  });

  it("keeps the title of a video added before YouTube's own was recorded", async () => {
    const v = await video("Grandpa's 80th birthday", { youtubeAuthor: "Nana" });
    await checkExternalVideos();
    const row = await db.photo.findUniqueOrThrow({ where: { id: v.id } });
    expect(row.title).toBe("Grandpa's 80th birthday");
    expect(row.exif).toEqual({ youtubeAuthor: "Nana", youtubeTitle: "VID_20250812_1403 (remastered)" });
  });

  it("follows YouTube's renaming of a title nobody changed", async () => {
    const v = await video("VID_20250812_1403", { youtubeTitle: "VID_20250812_1403" });
    await checkExternalVideos();
    expect((await db.photo.findUniqueOrThrow({ where: { id: v.id } })).title).toBe("VID_20250812_1403 (remastered)");
  });
});
