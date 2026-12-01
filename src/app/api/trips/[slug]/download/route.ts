import { db } from "@/lib/db";
import { getViewer } from "@/lib/auth/viewer";
import { storage } from "@/lib/storage";
import { planEntries, zipItemOrder, zipItemSelect, zipItemWhere, zipResponse, signInToDownload } from "@/lib/download/album-zip";

/**
 * Every finished item of a trip as one zip, for a signed-in member on the website. Not for anybody holding a link or
 * reading a public trip: see `lib/download/album-zip` for why.
 */
export async function GET(request: Request, { params }: RouteContext<"/api/trips/[slug]/download">) {
  const viewer = await getViewer();
  const { slug } = await params;
  if (viewer.kind !== "user") return signInToDownload(request, `/trips/${encodeURIComponent(slug)}`);
  const trip = await db.trip.findUnique({ where: { slug, deletingAt: null }, select: { id: true, title: true } });
  if (!trip) return new Response("Not found", { status: 404 });
  const items = await db.photo.findMany({ where: { tripId: trip.id, ...zipItemWhere }, orderBy: [...zipItemOrder], select: zipItemSelect });
  return zipResponse(trip.title, planEntries(items), storage());
}
