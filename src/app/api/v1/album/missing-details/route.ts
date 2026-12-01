import { db } from "@/lib/db";
import { getApiViewer } from "@/lib/auth/viewer";
import { appTooOld } from "@/lib/app-api/app-version";
import { LACKS_DETAILS, lacksDetails } from "@/lib/media/fill-in";
import { NO_PIXEL_HASH } from "@/lib/jobs/handlers/pixel-hash-sweep";

export const dynamic = "force-dynamic";

const PAGE = 500;

/**
 * Photographs in the album with no date the camera gave them or no place, for the phone app's "Fill in missing
 * dates and places", a page at a time (`?cursor=` with the `next` this one gave), newest first. Each comes with
 * what a phone can compare against its own pictures without sending anything: the picture's size in pixels, the
 * file name it arrived with, its size in bytes, and when it was added (a picture taken after that cannot be it). The pixel fingerprint the album checks with stays here.
 */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const tooOld = appTooOld(request);
  if (tooOld) return tooOld;
  const cursor = new URL(request.url).searchParams.get("cursor");
  const where = {
    kind: "PHOTO" as const,
    status: "READY" as const,
    trashedAt: null,
    width: { not: null },
    AND: [
      LACKS_DETAILS,
      // One whose pixels the album could not read can never be matched, so it is not offered.
      { OR: [{ pixelHash: null }, { pixelHash: { not: NO_PIXEL_HASH } }] },
    ],
  };
  const rows = await db.photo.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PAGE + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    select: { id: true, width: true, height: true, originalName: true, sizeBytes: true, takenAt: true, takenAtSource: true, lat: true, lng: true, placeSetById: true, uploaderId: true, createdAt: true },
  });
  const page = rows.slice(0, PAGE);
  return Response.json({
    items: page.map((p) => {
      const lacks = lacksDetails(p);
      return { id: p.id, width: p.width, height: p.height, originalName: p.originalName, sizeBytes: p.sizeBytes, missingDate: lacks.date, missingPlace: lacks.place, mine: p.uploaderId === viewer.user.id, addedAt: p.createdAt.toISOString() };
    }),
    total: cursor ? null : await db.photo.count({ where }),
    next: rows.length > PAGE ? page[page.length - 1].id : null,
  });
}
