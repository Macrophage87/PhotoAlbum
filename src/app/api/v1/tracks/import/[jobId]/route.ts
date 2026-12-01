import { getApiViewer } from "@/lib/auth/viewer";
import { importJobStatus } from "@/lib/tracks/receive";

export const dynamic = "force-dynamic";

/** How an import sent from the app is going. It is its importer's (and admins') to ask after: anyone else finds nothing. */
export async function GET(request: Request, { params }: RouteContext<"/api/v1/tracks/import/[jobId]">) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  return importJobStatus(viewer.user, (await params).jobId);
}
