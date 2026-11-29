import type { MediaKind } from "@/generated/prisma/enums";
import { getApiViewer } from "@/lib/auth/viewer";
import { normalizeQuery, searchMedia } from "@/lib/search/query";
import { isPhotoYear } from "@/lib/photos/filters";
import { toAppItem } from "@/lib/app-api/album";
import { cardsInOrder } from "@/lib/app-api/browse";

export const dynamic = "force-dynamic";

const KINDS: MediaKind[] = ["PHOTO", "VIDEO", "EXTERNAL_VIDEO"];

/**
 * The website's Search for the app: the best matches for `q`, best first, as many as the search page shows, narrowed
 * by `person` (more than once for the photos they are all on), `year`, `kind`, `uploader`, `trip` and `collection`
 * (ids). Each match comes with the words it matched on, marked with [[ ]].
 */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const sp = new URL(request.url).searchParams;
  const q = normalizeQuery(sp.get("q") ?? "");
  if (!q) return Response.json({ items: [], total: 0, next: null });
  const kind = sp.get("kind");
  const year = Number(sp.get("year"));
  const hits = await searchMedia(viewer, {
    q,
    tripId: sp.get("trip") || undefined,
    collectionId: sp.get("collection") || undefined,
    uploaderId: sp.get("uploader") || undefined,
    personIds: [...new Set(sp.getAll("person").filter(Boolean))].slice(0, 10),
    year: isPhotoYear(year) ? year : undefined,
    kind: kind && (KINDS as string[]).includes(kind) ? (kind as MediaKind) : undefined,
  });
  const snippets = new Map(hits.map((h) => [h.id, h.snippet]));
  const cards = await cardsInOrder(hits.map((h) => h.id));
  return Response.json({ items: cards.map((c) => ({ ...toAppItem(c), snippet: snippets.get(c.id) ?? null })), total: cards.length, next: null });
}
