import { getViewer } from "@/lib/auth/viewer";
import { importJobStatus } from "@/lib/tracks/receive";

/** Poll endpoint for the importer. An import's summary is its importer's (and admins'): anyone else finds nothing. */
export async function GET(_req: Request, { params }: { params: Promise<{ jobId: string }> }) {
  const viewer = await getViewer();
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  return importJobStatus(viewer.user, (await params).jobId);
}
