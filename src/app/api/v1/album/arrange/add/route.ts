import { db } from "@/lib/db";
import { canEditMedia } from "@/lib/auth/ownership";
import { apiMember, kindSchema, slugSchema } from "@/lib/arrange/app";
import { APP_PAGE, toAppItem } from "@/lib/app-api/album";
import { candidatePhotoPage } from "@/lib/photos/page";
import { parsePickerFilter } from "@/lib/photos/picker-filter";
import { searchParamsObject } from "@/lib/search-params";

export const dynamic = "force-dynamic";

/**
 * Photographs already in the album that could be put on a trip or in a collection, for the app's "Add from the
 * album": what the website's "add" page offers any member, with the same filter in the query string (`q`, `loose`,
 * `trip=none`, `from`, `to`, …) and `cursor` for the next page. Nothing already there is offered. `mine` says which
 * this member may put there — their own, or anything for an admin — since, as on the website, only those are added;
 * they are put there through /api/v1/file.
 */
export async function GET(request: Request) {
  const user = await apiMember(request);
  if (user instanceof Response) return user;
  const q = new URL(request.url).searchParams;
  const kind = kindSchema.safeParse(q.get("kind"));
  const slug = slugSchema.safeParse(q.get("slug"));
  if (!kind.success || !slug.success) return Response.json({ error: "Say which trip or collection." }, { status: 400 });
  const target = kind.data === "trip"
    ? await db.trip.findUnique({ where: { slug: slug.data, deletingAt: null }, select: { id: true } })
    : await db.collection.findUnique({ where: { slug: slug.data }, select: { id: true } });
  if (!target) return Response.json({ error: kind.data === "trip" ? "Trip not found" : "Collection not found" }, { status: 404 });
  const filter = parsePickerFilter(searchParamsObject(q));
  const page = await candidatePhotoPage({ kind: kind.data, id: target.id }, filter, { cursor: q.get("cursor"), take: APP_PAGE });
  return Response.json({
    items: page.photos.map((p) => ({ ...toAppItem(p), mine: canEditMedia(user, p) })),
    total: page.total,
    next: page.nextCursor,
  });
}
