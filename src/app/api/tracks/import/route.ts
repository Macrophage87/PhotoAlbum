import { cookieMayAct, getViewer } from "@/lib/auth/viewer";
import { receiveTrackImport } from "@/lib/tracks/receive";

export const dynamic = "force-dynamic";

/** Streams a GPX / FIT / Google JSON file to disk and queues the import job. */
export async function POST(request: Request) {
  const viewer = await getViewer();
  if (viewer.kind !== "user" || !cookieMayAct(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return receiveTrackImport(request, viewer.user);
}
