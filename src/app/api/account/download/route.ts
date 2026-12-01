import { getViewer } from "@/lib/auth/viewer";
import { storage } from "@/lib/storage";
import { signInToDownload, zipResponse } from "@/lib/download/album-zip";
import { planMemberExport } from "@/lib/account/export";

export const dynamic = "force-dynamic";

/** "Download everything I added" on Your account: the signed-in member's own things, as one zip (see `lib/account/export`). */
export async function GET(request: Request) {
  const viewer = await getViewer();
  if (viewer.kind !== "user") return signInToDownload(request, "/account");
  const plan = await planMemberExport(viewer.user.id);
  const who = viewer.user.name?.trim() || viewer.user.email.split("@")[0];
  return zipResponse(`Family album - ${who}`, plan.files, storage(), plan.extras);
}
