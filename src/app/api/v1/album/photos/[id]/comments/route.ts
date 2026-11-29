import { z } from "zod";
import { getApiViewer } from "@/lib/auth/viewer";
import { addComment, CommentError, readComments } from "@/lib/comments/comments";

export const dynamic = "force-dynamic";

const addSchema = z.object({ body: z.string().max(10_000) });

/** A refusal said in plain words; anything else is the album's fault and stays a 500. */
function failed(err: unknown): Response {
  if (err instanceof CommentError) return Response.json({ error: err.message }, { status: err.status });
  throw err;
}

/** Members only, and never cached anywhere: a comment may name somebody, and is the family's alone. */
const PRIVATE = { "Cache-Control": "private, no-store" };

/**
 * A photograph's family comments, oldest first, for the app's Comments dialog and the website's comments section:
 * signed-in members (the browser's session or the phone's token) only. Nobody else is ever answered with them.
 */
export async function GET(request: Request, { params }: RouteContext<"/api/v1/album/photos/[id]/comments">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  try {
    return Response.json(await readComments(viewer, id), { headers: PRIVATE });
  } catch (err) {
    return failed(err);
  }
}

/** Adds this member's comment (`{ body }`), and answers with the photograph's comments as GET does. */
export async function POST(request: Request, { params }: RouteContext<"/api/v1/album/photos/[id]/comments">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const parsed = addSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "That comment could not be read." }, { status: 400 });
  try {
    return Response.json(await addComment(viewer, id, parsed.data.body), { status: 201, headers: PRIVATE });
  } catch (err) {
    return failed(err);
  }
}
