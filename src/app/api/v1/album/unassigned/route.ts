import { getApiViewer } from "@/lib/auth/viewer";
import { canEditMedia } from "@/lib/auth/ownership";
import { unassignedPhotoPage } from "@/lib/photos/queries";
import { APP_PAGE, toAppItem } from "@/lib/app-api/album";
import { appFilter } from "@/lib/app-api/browse";

export const dynamic = "force-dynamic";

/**
 * The website's "Photos without a trip" for the app, newest upload first, a page at a time (`?cursor=` with the
 * `next` this one gave), narrowed the same way the page is (`q`, `person`, `year`, `kind`, `uploader`).
 */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const page = await unassignedPhotoPage(appFilter(url), { cursor: url.searchParams.get("cursor"), take: APP_PAGE });
  return Response.json({
    // `mine`: whether this member may move it onto a trip, as on the trip route.
    items: page.photos.map((p) => ({ ...toAppItem(p), mine: canEditMedia(viewer.user, p) })),
    total: page.matched,
    next: page.nextCursor,
  });
}
