import { getApiViewer } from "@/lib/auth/viewer";
import { db } from "@/lib/db";
import { appTooOld, minAppVersion } from "@/lib/app-api/app-version";
import { env } from "@/lib/env";
import { IMAGE_MIMES, VIDEO_MIMES } from "@/lib/media/mime";
import { uploadByteLimits } from "@/lib/media/upload-limits";

export const dynamic = "force-dynamic";

/**
 * Who the app is signed in as, and what the album will take from it. The limits are the server's own, so the app
 * can refuse a file that is too big or a clip that is too long before sending it, in step with what the upload and
 * the transcoder would say afterwards. `admin` is who looks after the album (the longest-standing admin), so the app
 * can say "ask Stephen" rather than "ask an admin".
 */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  // The app asks this first on every start, so a phone whose app is too old is told here to update it.
  const tooOld = appTooOld(request);
  if (tooOld) return tooOld;
  const { id, email, name, role } = viewer.user;
  const bytes = uploadByteLimits();
  const admin = await db.user.findFirst({
    where: { role: "ADMIN", removingAt: null },
    orderBy: { createdAt: "asc" },
    select: { name: true, email: true },
  });
  return Response.json({
    user: { id, email, name, role },
    admin: admin ? { name: admin.name, email: admin.email } : null,
    limits: {
      photoBytes: bytes.photo,
      videoBytes: bytes.video,
      clipSeconds: env().MAX_CLIP_SECONDS,
      imageTypes: [...IMAGE_MIMES],
      videoTypes: [...VIDEO_MIMES],
    },
    // The oldest app version the album answers (null: any), so an app can say an update is coming before it is needed.
    minAppVersion: minAppVersion(),
  });
}
