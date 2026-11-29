import { getApiViewer } from "@/lib/auth/viewer";
import { receiveTrackImport } from "@/lib/tracks/receive";

export const dynamic = "force-dynamic";

/**
 * A track file (GPX, FIT or a Google Timeline export) sent from the phone app, taken exactly as the website's
 * importer takes it: the body is the file, its name and trip ride in headers, and the answer names the job to ask
 * after. Only whoever made the trip (or an admin) may import into it.
 */
export async function POST(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  return receiveTrackImport(request, viewer.user);
}
