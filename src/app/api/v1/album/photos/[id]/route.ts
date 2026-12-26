import { getApiViewer } from "@/lib/auth/viewer";
import { PhotoActionError, photoDetails, saveWords, trashReasons, wordsSchema } from "@/lib/app-api/photo-details";

export const dynamic = "force-dynamic";

/** One item as the app's photo viewer describes it, with the trash's reasons for its picker. Members only. */
export async function GET(request: Request, { params }: RouteContext<"/api/v1/album/photos/[id]">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const photo = await photoDetails(viewer.user, id);
  if (!photo) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ photo, trashReasons: trashReasons() }, { headers: { "Cache-Control": "private, no-store" } });
}

/** Saves its caption, and its title where one is sent and allowed, then answers as GET does. */
export async function POST(request: Request, { params }: RouteContext<"/api/v1/album/photos/[id]">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const parsed = wordsSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Those words could not be read. A caption is at most 1000 letters, a title 120, notes 4000 and a description 2000." }, { status: 400 });
  try {
    await saveWords(viewer.user, id, parsed.data);
  } catch (err) {
    // A refusal is said in the album's own words; anything else is a real fault and is left to fail.
    if (err instanceof PhotoActionError) return Response.json({ error: err.message }, { status: err.status });
    throw err;
  }
  return Response.json({ photo: await photoDetails(viewer.user, id), trashReasons: trashReasons() });
}
