import { z } from "zod";
import { getApiViewer } from "@/lib/auth/viewer";
import { CommentError, deleteComment, editComment } from "@/lib/comments/comments";

export const dynamic = "force-dynamic";

const editSchema = z.union([z.object({ delete: z.literal(true) }), z.object({ body: z.string().max(10_000) })]);
const PRIVATE = { "Cache-Control": "private, no-store" };

function failed(err: unknown): Response {
  if (err instanceof CommentError) return Response.json({ error: err.message }, { status: err.status });
  throw err;
}

/**
 * Changes the words of one comment (`{ body }`), or deletes it (`{ delete: true }`, as DELETE does): whoever wrote it,
 * or an admin. A POST, so the app needs no other kind of request. Answers with the photograph's comments.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/v1/album/photos/[id]/comments/[commentId]">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id, commentId } = await params;
  const parsed = editSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "That comment could not be read." }, { status: 400 });
  try {
    const answer = "delete" in parsed.data ? await deleteComment(viewer, id, commentId) : await editComment(viewer, id, commentId, parsed.data.body);
    return Response.json(answer, { headers: PRIVATE });
  } catch (err) {
    return failed(err);
  }
}

/** Deletes one comment for good: whoever wrote it, or an admin. Answers with the photograph's comments. */
export async function DELETE(request: Request, { params }: RouteContext<"/api/v1/album/photos/[id]/comments/[commentId]">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id, commentId } = await params;
  try {
    return Response.json(await deleteComment(viewer, id, commentId), { headers: PRIVATE });
  } catch (err) {
    return failed(err);
  }
}
