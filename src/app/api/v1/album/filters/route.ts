import { getApiViewer } from "@/lib/auth/viewer";
import { searchFacets } from "@/lib/search/query";
import { uploaderLabel } from "@/components/photos/toGrid";

export const dynamic = "force-dynamic";

/** What the app's Timeline and Search can be narrowed by, as the website's pages offer: who is in it, who sent it, and which year. */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const facets = await searchFacets(viewer);
  return Response.json({
    people: facets.people.map((p) => ({ id: p.id, name: p.name, kind: p.kind })),
    uploaders: facets.uploaders.map((u) => ({ id: u.id, name: uploaderLabel(u.name, u.email) })),
    years: facets.years,
  });
}
