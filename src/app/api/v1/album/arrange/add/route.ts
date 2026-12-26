import { db } from "@/lib/db";
import { canEditMedia } from "@/lib/auth/ownership";
import { othersMayGoTo } from "@/lib/visibility/narrow";
import { apiMember, findAddTarget } from "@/lib/arrange/app";
import { APP_PAGE, toAppItem } from "@/lib/app-api/album";
import { candidatePhotoPage } from "@/lib/photos/page";
import { parsePickerFilter } from "@/lib/photos/picker-filter";
import { searchParamsObject } from "@/lib/search-params";

export const dynamic = "force-dynamic";

/**
 * Photographs already in the album that could be put on a trip, on one of its activities, or in a collection, for
 * the app's "Add from the album": what the website's "add" pages offer any member, with the same filter in the query
 * string (`q`, `loose`, `trip=<id>` or `trip=none`, `from`, `to`, …) and `cursor` for the next page. The place is
 * `kind` with its `slug`, or with its `id` (an activity has only an id). Nothing already there is offered. `mine`
 * says which this member may put there — their own, or for an admin somebody else's only where no more people would
 * see it than see it now (lib/visibility/narrow) — since only those are added; they are put there through
 * /api/v1/file, which holds to the same rule.
 */
export async function GET(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const q = new URL(request.url).searchParams;
  const target = await findAddTarget(q.get("kind"), q.get("slug"), q.get("id"));
  if (target instanceof Response) return target;
  const filter = parsePickerFilter(searchParamsObject(q));
  const page = await candidatePhotoPage({ kind: target.kind, id: target.id }, filter, { cursor: q.get("cursor"), take: APP_PAGE });
  // Where each of somebody else's is seen now, to tell which an admin may put here without showing it more widely.
  const others = page.photos.filter((p) => p.uploaderId !== user.id && canEditMedia(user, p)).map((p) => p.id);
  const now = others.length ? await db.photo.findMany({ where: { id: { in: others } }, select: { id: true, tripId: true, trip: { select: { visibility: true } } } }) : [];
  const narrowEnough = new Set(now.filter((p) => p.tripId === target.tripId || othersMayGoTo({ id: p.tripId ?? "", visibility: p.trip?.visibility ?? "PRIVATE" }, { id: target.placeId, visibility: target.visibility })).map((p) => p.id));
  const mayPut = (p: (typeof page.photos)[number]) => p.uploaderId === user.id ? true : canEditMedia(user, p) && narrowEnough.has(p.id);
  return Response.json({
    items: page.photos.map((p) => ({ ...toAppItem(p), mine: mayPut(p) })),
    total: page.total,
    next: page.nextCursor,
  });
}
