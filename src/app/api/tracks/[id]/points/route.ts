import { getViewer } from "@/lib/auth/viewer";
import { viewerFor } from "@/lib/auth/access";
import { decodePoints } from "@/lib/tracks/encode";
import { loadViewableTrack } from "@/lib/map/access";
import { loadPrivatePlaces } from "@/lib/privacy/places";
import { pointsForVisitors } from "@/lib/privacy/visitors";

/**
 * Full-resolution columnar points for charts and the hover marker. A member is sent every column of every point.
 * Anybody else (a public trip's visitor, a link's holder, a member reading a share page as its visitors do) is sent
 * no heart rate, cadence or power, and none of the points near either end of the track or inside a private place:
 * see `lib/privacy/visitors`.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const viewer = await getViewer();
  const track = await loadViewableTrack(viewer, id);
  if (!track) return Response.json({ error: "Not found" }, { status: 404 });
  const member = viewerFor(viewer, new URL(req.url).searchParams.get("view")).kind === "user";
  const all = decodePoints(track.pointsBlob);
  const col = member ? all : pointsForVisitors(all, await loadPrivatePlaces());
  // Opened by a link (the trip's or an activity's): a link can be withdrawn, so nothing is kept that would outlive
  // it. Otherwise never cacheable by a shared cache, even for a public trip: a trip made private again must stop
  // being served at once, not an hour later from a proxy.
  const cache = track.viaLink ? "private, no-store" : "private, max-age=3600";
  return Response.json(
    { id: track.id, startTime: track.startTime.toISOString(), timezone: track.trip.timezone, points: col },
    { headers: { "Cache-Control": cache, Vary: "Cookie" } },
  );
}
