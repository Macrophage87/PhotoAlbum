import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { canViewCollection, canViewTrip } from "@/lib/auth/access";
import { buildCollectionMapPayload, buildCollectionMapView, buildMapPayload, buildMapView } from "@/lib/map/geojson";
import { describeMapPhotos } from "@/lib/map/details";
import { MAX_DESCRIBED, parseViewport } from "@/lib/map/view";
import { parseGalleryFilter } from "@/lib/photos/filters";
import { searchParamsObject } from "@/lib/search-params";
import { getTheme } from "@/themes";
import { basemapStyle } from "@/components/map/style";

/**
 * The website's maps for the phone app: the whole album's, one trip's and one collection's, answered exactly as the
 * website's own map routes answer a signed-in member, from the same libraries. Where photographs were taken is the
 * family's, so only a member reaches these (the routes check the phone's token first); the website's map routes
 * stay as they are, answering browsers by their session and share links.
 *
 * Without `bbox` and `zoom` the answer is the whole map (tracks, bounds, legends, and the photographs when there are
 * few enough to send at once); with them, only the photographs in that view, one by one or grouped into cells.
 *
 * The whole map's answer also says what to draw it on and in which colours, so the phone uses the very basemap the
 * website does (a style address, or the raster style the website builds from its tile address) and the trip's or
 * collection's own theme. Those settings are already in every browser's copy of the website, so they say nothing new.
 */
export type AppMapScope = { kind: "album" } | { kind: "trip"; slug: string } | { kind: "collection"; slug: string };

const headers = { "Cache-Control": "private, no-store" };

/** The basemap and the theme's colours, for the app to draw the map as the website draws it. */
function drawing(themeKey: string) {
  const style = basemapStyle();
  const { trackColor, photoMarkerColor, clusterColor } = getTheme(themeKey).map;
  return { basemap: typeof style === "string" ? { styleUrl: style, style: null } : { styleUrl: null, style }, colours: { track: trackColor, marker: photoMarkerColor, cluster: clusterColor } };
}

export async function appMap(viewer: Viewer, scope: AppMapScope, sp: URLSearchParams): Promise<Response> {
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const view = parseViewport(sp);
  if (view === "bad") return Response.json({ error: "Bad request" }, { status: 400 });
  const filter = parseGalleryFilter(searchParamsObject(sp), { member: true, inTrip: scope.kind === "trip" });
  if (scope.kind === "collection") {
    const collection = await db.collection.findUnique({ where: { slug: scope.slug }, select: { id: true, visibility: true, shareToken: true, themeKey: true } });
    if (!collection || !canViewCollection(viewer, collection)) return Response.json({ error: "Not found" }, { status: 404 });
    const body = view ? await buildCollectionMapView(viewer, collection.id, filter, view) : { ...(await buildCollectionMapPayload(viewer, collection.id, filter)), ...drawing(collection.themeKey) };
    return Response.json(body, { headers });
  }
  let tripId: string | undefined;
  let themeKey = "default";
  if (scope.kind === "trip") {
    const trip = await db.trip.findUnique({ where: { slug: scope.slug, deletingAt: null }, select: { id: true, visibility: true, shareToken: true, themeKey: true } });
    if (!trip || !canViewTrip(viewer, trip)) return Response.json({ error: "Not found" }, { status: 404 });
    tripId = trip.id;
    themeKey = trip.themeKey;
  }
  const body = view ? await buildMapView(viewer, tripId, filter, view) : { ...(await buildMapPayload(viewer, tripId, filter)), ...drawing(themeKey) };
  return Response.json(body, { headers });
}

/** What a tapped pin shows (`?ids=a,b,c`): its pictures, caption, trip and activity, as the website's map describes them to a member. */
export async function appMapPhotos(viewer: Viewer, sp: URLSearchParams): Promise<Response> {
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const ids = [...new Set((sp.get("ids") ?? "").split(",").filter(Boolean))];
  if (!ids.length || ids.length > MAX_DESCRIBED || ids.some((id) => id.length > 64)) return Response.json({ error: "Bad request" }, { status: 400 });
  return Response.json({ photos: await describeMapPhotos(viewer, ids, null) }, { headers });
}
