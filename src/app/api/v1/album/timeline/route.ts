import { getApiViewer } from "@/lib/auth/viewer";
import { parseTimelineOrder } from "@/lib/timeline/order";
import { toAppItem } from "@/lib/app-api/album";
import { albumTimelinePage, appFilter } from "@/lib/app-api/browse";

export const dynamic = "force-dynamic";

/**
 * The whole album's timeline for the app, a page at a time (`?from=<next>`, as the page before gave it; a plain
 * number is still read as an offset), newest first unless
 * `?order=oldest`. It is narrowed as the website's Timeline is: `q` for words, `person` (more than once for the
 * photos they are all on), `year`, `kind` and `uploader`.
 */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const order = parseTimelineOrder(url.searchParams.get("order")) ?? "newest";
  const page = await albumTimelinePage(viewer, appFilter(url), order, url.searchParams.get("from"));
  return Response.json({ items: page.photos.map(toAppItem), total: page.total, next: page.next });
}
