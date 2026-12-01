import { db } from "@/lib/db";
import { getApiViewer } from "@/lib/auth/viewer";
import { photoUrl } from "@/lib/photos/urls";
import { processAgainIfStuck } from "@/lib/media/requeue";
import { appTooOld } from "@/lib/app-api/app-version";
import { failureMessage } from "@/lib/photos/failure";
import { mergeOutcomeWord } from "@/lib/media/same-photo";

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * Poll endpoint for the uploader: ?ids=a,b,c
 *
 * With ?sha256=<hex> it answers one question instead: does the album already hold this exact file? The phone app
 * asks before sending, so a photo the album has is not sent over the mobile network again just to be recognised
 * once it has all arrived. `have` is null when it does not. A copy the album has that never became a picture (its
 * processing FAILED, or it was left PENDING with no job) is queued again here, as sending the file again would have
 * done: the app then reports it as on its way, not as finished, and `status` says which.
 *
 * An upload that turned out to be a picture the album already had (the same pixels in another file, see
 * src/lib/media/same-photo.ts) no longer exists under its own id: it is answered for by the photograph it was folded
 * into, under the id that was asked about, with `merged` saying so and which details it added. To an app that does
 * not know `merged`, it is simply a photo in the album.
 *
 * Both answers only ever gain fields, so the apps already on phones keep reading them.
 */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const tooOld = appTooOld(request);
  if (tooOld) return tooOld;
  const sha256 = new URL(request.url).searchParams.get("sha256");
  if (sha256 !== null) {
    if (!SHA256.test(sha256)) return Response.json({ error: "Bad hash" }, { status: 400 });
    // The same rule as an upload's own check: the oldest live copy is the one the album kept.
    const have = await db.photo.findFirst({
      where: { contentHash: sha256, trashedAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true, status: true, uploaderId: true, kind: true, tripId: true, originalPath: true, updatedAt: true },
    });
    if (!have) return Response.json({ have: null });
    const status = (await processAgainIfStuck(have)) ? "PENDING" : have.status;
    return Response.json({ have: { id: have.id, status, mine: have.uploaderId === viewer.user.id } });
  }
  const ids = (new URL(request.url).searchParams.get("ids") ?? "").split(",").filter(Boolean).slice(0, 200);
  const select = { id: true, status: true, error: true, width: true, height: true, updatedAt: true, imageVersion: true, tripId: true, lat: true, lng: true, gpsSource: true, takenAt: true, trashedAt: true, trip: { select: { slug: true, title: true } } } as const;
  const photos = await db.photo.findMany({ where: { id: { in: ids } }, select });
  const missing = ids.filter((id) => !photos.some((p) => p.id === id));
  const merges = missing.length ? await db.photoMerge.findMany({ where: { fromId: { in: missing } }, select: { fromId: true, details: true, into: { select } } }) : [];
  const answers = [
    ...photos.map((p) => ({ asked: p.id, p, merged: null as null | { into: string; outcome: "details-added" | "already-complete"; details: string[] } })),
    ...merges.map((m) => ({ asked: m.fromId, p: m.into, merged: { into: m.into.id, outcome: mergeOutcomeWord(m.details), details: m.details } })),
  ];
  return Response.json({
    photos: answers.map(({ asked, p, merged }) => ({
      id: asked,
      status: p.status,
      // Plain words for whoever sent it; the tools' own words only for an admin (see `failureMessage`).
      error: p.status === "FAILED" ? failureMessage(p.error, viewer.user.role === "ADMIN") : p.error,
      width: p.width,
      height: p.height,
      thumbUrl: p.status === "READY" ? photoUrl(p, "thumb") : null,
      // Where and when the album has put it, so whoever sent it can see its place was read from the file itself.
      lat: p.lat,
      lng: p.lng,
      gpsSource: p.gpsSource,
      takenAt: p.takenAt,
      trip: p.trip ? { id: p.tripId, slug: p.trip.slug, title: p.trip.title } : null,
      // Taken out of the album (in its trash): the app stops calling it "in the album" and lets it be added again. One
      // deleted for good is simply not in this list.
      trashed: p.trashedAt !== null,
      // Folded into a photograph the album already had; absent for any other.
      ...(merged ? { merged } : {}),
    })),
  });
}
