import { getApiViewer } from "@/lib/auth/viewer";
import { pageOffset } from "@/lib/app-api/album";
import { appPersonPage } from "@/lib/app-api/people";

export const dynamic = "force-dynamic";

/** One person's or pet's items for the app, oldest first, a page at a time (`?from=100` for the next). */
export async function GET(request: Request, { params }: RouteContext<"/api/v1/album/people/[id]">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const page = await appPersonPage(viewer, id, pageOffset(new URL(request.url).searchParams.get("from")));
  if (!page) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(page);
}
