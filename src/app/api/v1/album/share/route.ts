import { z } from "zod";
import { getApiViewer } from "@/lib/auth/viewer";
import { changeSharing, readSharing, ShareError } from "@/lib/share/manage";

export const dynamic = "force-dynamic";

const kindSchema = z.enum(["trip", "collection", "activity"]);
const changeSchema = z.object({
  kind: kindSchema,
  slug: z.string().min(1).max(200),
  activityId: z.string().min(1).max(100).nullish(),
  visibility: z.enum(["PRIVATE", "LINK", "PUBLIC"]).optional(),
  newLink: z.boolean().optional(),
});

function failed(err: unknown): Response {
  if (err instanceof ShareError) return Response.json({ error: err.message }, { status: err.status });
  throw err;
}

/**
 * Who can see a trip, a collection or one of a trip's activities, and its link when it has one, for the app's Share
 * screen: `?kind=trip&slug=coast`, or `?kind=activity&slug=coast&activity=<id>`.
 */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const q = new URL(request.url).searchParams;
  const kind = kindSchema.safeParse(q.get("kind"));
  const slug = q.get("slug");
  if (!kind.success || !slug) return Response.json({ error: "Say what to share." }, { status: 400 });
  try {
    return Response.json(await readSharing(viewer.user, kind.data, slug, q.get("activity")));
  } catch (err) {
    return failed(err);
  }
}

/** Changes who can see it (`visibility`), or swaps its link for a new one (`newLink`), and answers as GET does. */
export async function POST(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = changeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "That change could not be read." }, { status: 400 });
  const { kind, slug, activityId, ...change } = parsed.data;
  try {
    return Response.json(await changeSharing(viewer.user, kind, slug, activityId, change));
  } catch (err) {
    return failed(err);
  }
}
