import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { candidatePhotoPage } from "@/lib/photos/page";
import { NO_PICKER_FILTER } from "@/lib/photos/picker-filter";
import { resetTestDb } from "../helpers/reset";

/** The picker's "from" and "to" are days on the photographs' own clocks, as every date in the album is. */
describe("the add-photos picker's dates", () => {
  let fireworks: string, eve: string, collectionId: string;
  beforeAll(async () => {
    await resetTestDb();
    const u = await db.user.create({ data: { email: "p@example.com", role: "MEMBER" } });
    const photo = (takenAt: string, tzOffsetMin: number) =>
      db.photo.create({ data: { uploaderId: u.id, originalName: "x.jpg", mimeType: "image/jpeg", storageKey: "k", originalPath: "k/original.jpg", sizeBytes: 1, status: "READY", takenAt: new Date(takenAt), tzOffsetMin } });
    // 9:30 pm on the Fourth in Ohio, which is already the fifth in UTC.
    fireworks = (await photo("2025-07-05T01:30:00Z", -240)).id;
    // 10 pm on the third there: the fourth in UTC.
    eve = (await photo("2025-07-04T02:00:00Z", -240)).id;
    collectionId = (await db.collection.create({ data: { slug: "summer", title: "Summer", createdById: u.id } })).id;
  });

  it("finds the evening of the Fourth on the Fourth, and not the evening before", async () => {
    const page = await candidatePhotoPage({ kind: "collection", id: collectionId }, { ...NO_PICKER_FILTER, from: "2025-07-04", to: "2025-07-04" });
    expect(page.photos.map((p) => p.id)).toEqual([fireworks]);
    expect(page.total).toBe(1);
    const before = await candidatePhotoPage({ kind: "collection", id: collectionId }, { ...NO_PICKER_FILTER, to: "2025-07-03" });
    expect(before.photos.map((p) => p.id)).toEqual([eve]);
  });
});
