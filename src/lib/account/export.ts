import { db } from "@/lib/db";
import { decodePoints, columnarToPoints } from "@/lib/tracks/encode";
import { NOT_TRASHED } from "@/lib/photos/trash";
import { planEntries, safeFileName, zipItemOrder, zipItemSelect, zipItemWhere, type ZipEntryPlan, type ZipExtra } from "@/lib/download/album-zip";
import type { TrackPoint } from "@/lib/tracks/types";

/**
 * "Download everything I added", from Your account: one zip of a member's own things, so somebody leaving (or just
 * keeping a copy) takes what is theirs.
 *
 * - `photos/`: every photograph and clip they added, as a member downloads a trip (the file as added, or the edited
 *   picture where it was edited), named by when it was taken.
 * - `routes/`: every route they added, as a GPX file any mapping program opens, heart rate and all where it was sent.
 * - `my-album-data.json`: their account, and what the album holds about what they added and wrote: each photo's
 *   date, place, caption and trip, their trips and collections, their routes' summaries, their comments and
 *   favourites. Nothing about anybody else beyond the names of the trips and collections their things are in.
 */
export const DATA_FILE = "my-album-data.json";

const xml = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);

/** A route as GPX 1.1, with heart rate, cadence and power as Garmin's extension writes them where the route has them. */
export function toGpx(name: string, points: TrackPoint[]): string {
  const ext = (p: TrackPoint) => {
    const parts = [p.hr !== undefined ? `<gpxtpx:hr>${Math.round(p.hr)}</gpxtpx:hr>` : "", p.cad !== undefined ? `<gpxtpx:cad>${Math.round(p.cad)}</gpxtpx:cad>` : ""].join("");
    const power = p.pwr !== undefined ? `<power>${Math.round(p.pwr)}</power>` : "";
    return parts || power ? `<extensions>${power}${parts ? `<gpxtpx:TrackPointExtension>${parts}</gpxtpx:TrackPointExtension>` : ""}</extensions>` : "";
  };
  const pts = points
    .map((p) => `<trkpt lat="${p.lat}" lon="${p.lng}">${p.ele !== undefined ? `<ele>${p.ele}</ele>` : ""}<time>${new Date(p.t).toISOString()}</time>${ext(p)}</trkpt>`)
    .join("\n      ");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Family Album" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <trk>
    <name>${xml(name)}</name>
    <trkseg>
      ${pts}
    </trkseg>
  </trk>
</gpx>
`;
}

export type ExportPlan = { files: ZipEntryPlan[]; extras: ZipExtra[] };

/**
 * One route's GPX, read and written only when the zip reaches it: a member with years of rides would otherwise have
 * every one of them in memory at once before the first byte went out.
 */
function routeGpx(trackId: string, name: string, startTime: Date): () => Promise<Buffer> {
  return async () => {
    const t = await db.track.findUnique({ where: { id: trackId }, select: { pointsBlob: true } });
    return Buffer.from(toGpx(name, t ? columnarToPoints(decodePoints(t.pointsBlob), startTime) : []), "utf8");
  };
}

export async function planMemberExport(userId: string): Promise<ExportPlan> {
  const [user, items, details, trips, collections, tracks, comments, favourites] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true, role: true, createdAt: true } }),
    db.photo.findMany({ where: { uploaderId: userId, ...zipItemWhere }, orderBy: [...zipItemOrder], select: zipItemSelect }),
    db.photo.findMany({
      where: { uploaderId: userId, ...NOT_TRASHED },
      orderBy: [...zipItemOrder],
      select: { id: true, kind: true, originalName: true, takenAt: true, lat: true, lng: true, placeName: true, caption: true, title: true, context: true, createdAt: true, externalUrl: true, trip: { select: { title: true } }, collections: { select: { collection: { select: { title: true } } } } },
    }),
    db.trip.findMany({ where: { createdById: userId }, orderBy: { startDate: "asc" }, select: { title: true, description: true, startDate: true, endDate: true, visibility: true } }),
    db.collection.findMany({ where: { createdById: userId }, orderBy: { createdAt: "asc" }, select: { title: true, description: true, visibility: true } }),
    db.track.findMany({ where: { uploaderId: userId }, orderBy: { startTime: "asc" }, select: { id: true, name: true, startTime: true, endTime: true, trip: { select: { title: true } }, activity: { select: { title: true } }, stats: true } }),
    db.photoComment.findMany({ where: { authorId: userId }, orderBy: { createdAt: "asc" }, select: { photoId: true, body: true, createdAt: true, editedAt: true } }),
    db.photoFavorite.findMany({ where: { userId }, select: { photoId: true } }),
  ]);
  const files = planEntries(items).map((e) => ({ ...e, name: `photos/${e.name}` }));
  const taken = new Set<string>();
  const routes = tracks.map((t) => {
    let base = safeFileName(`${t.startTime.toISOString().slice(0, 10)} ${t.activity?.title ?? t.name}`.replace(/\.(gpx|fit|tcx)$/i, ""), "route");
    for (let n = 2; taken.has(base.toLowerCase()); n++) base = `${base} (${n})`;
    taken.add(base.toLowerCase());
    return { name: `routes/${base}.gpx`, data: routeGpx(t.id, t.activity?.title ?? t.name, t.startTime) };
  });
  const data = {
    madeAt: new Date().toISOString(),
    about: "Everything the family album holds that you added or wrote. The photos and routes themselves are in the folders beside this file.",
    account: user,
    photos: details.map((p) => ({ id: p.id, kind: p.kind, fileName: p.originalName, takenAt: p.takenAt, addedAt: p.createdAt, latitude: p.lat, longitude: p.lng, place: p.placeName, title: p.title, caption: p.caption, notes: p.context, youTube: p.externalUrl, trip: p.trip?.title ?? null, collections: p.collections.map((c) => c.collection.title) })),
    trips,
    collections,
    routes: tracks.map((t, i) => ({ file: routes[i].name, name: t.name, outing: t.activity?.title ?? null, trip: t.trip.title, start: t.startTime, end: t.endTime, stats: t.stats ? { ...t.stats, trackId: undefined } : null })),
    comments,
    favouritePhotoIds: favourites.map((f) => f.photoId),
  };
  return { files, extras: [...routes, { name: DATA_FILE, data: Buffer.from(JSON.stringify(data, null, 2), "utf8") }] };
}
