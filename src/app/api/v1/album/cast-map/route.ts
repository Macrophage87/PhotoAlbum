import { getApiViewer } from "@/lib/auth/viewer";
import { askedCastMapScope, castMapUrl, mayCastMap } from "@/lib/cast/map";
import { CAST_LINK_MS } from "@/lib/cast/link";

export const dynamic = "force-dynamic";

/**
 * The address a television fetches a map from, for the app to hand it (`?trip=<slug>`, with `&activity=<id>` for one
 * outing's route, or `?collection=<slug>`, or nothing for the whole album's). Members only, and only for a map the
 * member may see; the address shows the television what this member would see, for an hour (`expiresAt`).
 */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const scope = askedCastMapScope(new URL(request.url).searchParams);
  if (scope === "bad") return Response.json({ error: "Say which map." }, { status: 400 });
  if (!(await mayCastMap(viewer, scope))) return Response.json({ error: "That map is not in the album." }, { status: 404 });
  const now = Date.now();
  return Response.json({ data: await castMapUrl(viewer.user.id, scope, now), expiresAt: new Date(now + CAST_LINK_MS).toISOString() }, { headers: { "Cache-Control": "private, no-store" } });
}
