import { getApiViewer } from "@/lib/auth/viewer";
import { favouritePhotos } from "@/lib/favourites/queries";
import { toAppItem } from "@/lib/app-api/album";

export const dynamic = "force-dynamic";

/**
 * The website's Favorites for the app: this member's own (newest marked first), or with `?who=family` everything
 * anybody in the family has marked (most marked first), as many as the website's page shows.
 */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const who = new URL(request.url).searchParams.get("who") === "family" ? "family" : "mine";
  const photos = await favouritePhotos({}, who, viewer.user.id);
  return Response.json({ who, items: photos.map(toAppItem), total: photos.length, next: null });
}
