import { z } from "zod";
import { getApiViewer } from "@/lib/auth/viewer";
import { heart, PhotoActionError } from "@/lib/app-api/photo-details";

export const dynamic = "force-dynamic";

const schema = z.object({ on: z.boolean() });

/** Marks (`{ on: true }`) or unmarks this member's heart on it, and answers with the heart as it is now. */
export async function POST(request: Request, { params }: RouteContext<"/api/v1/album/photos/[id]/favourite">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Say whether to mark it or not." }, { status: 400 });
  try {
    return Response.json({ favourite: await heart(viewer.user, id, parsed.data.on) });
  } catch (err) {
    if (err instanceof PhotoActionError) return Response.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
