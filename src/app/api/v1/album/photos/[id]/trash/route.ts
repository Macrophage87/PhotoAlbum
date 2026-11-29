import { getApiViewer } from "@/lib/auth/viewer";
import { PhotoActionError, photoDetails, trashOne, trashReasons } from "@/lib/app-api/photo-details";

export const dynamic = "force-dynamic";

/** Moves it to the trash with a reason (`{ reason, note }`), as the website does, and answers as the item's GET does. */
export async function POST(request: Request, { params }: RouteContext<"/api/v1/album/photos/[id]/trash">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  try {
    await trashOne(viewer.user, id, await request.json().catch(() => null));
  } catch (err) {
    if (err instanceof PhotoActionError) return Response.json({ error: err.message }, { status: err.status });
    throw err;
  }
  return Response.json({ photo: await photoDetails(viewer.user, id), trashReasons: trashReasons() });
}
