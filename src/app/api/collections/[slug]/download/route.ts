import { db } from "@/lib/db";
import { getViewer } from "@/lib/auth/viewer";
import { storage } from "@/lib/storage";
import { planEntries, zipItemOrder, zipItemSelect, zipItemWhere, zipResponse, signInToDownload } from "@/lib/download/album-zip";

/**
 * Every finished item of a collection as one zip, for a signed-in member on the website. Not for anybody holding a
 * link or reading a public collection: see `lib/download/album-zip` for why.
 */
export async function GET(request: Request, { params }: RouteContext<"/api/collections/[slug]/download">) {
  const viewer = await getViewer();
  const { slug } = await params;
  if (viewer.kind !== "user") return signInToDownload(request, `/collections/${encodeURIComponent(slug)}`);
  const collection = await db.collection.findUnique({ where: { slug }, select: { id: true, title: true } });
  if (!collection) return new Response("Not found", { status: 404 });
  const items = await db.photo.findMany({ where: { collections: { some: { collectionId: collection.id } }, ...zipItemWhere }, orderBy: [...zipItemOrder], select: zipItemSelect });
  return zipResponse(collection.title, planEntries(items), storage());
}
