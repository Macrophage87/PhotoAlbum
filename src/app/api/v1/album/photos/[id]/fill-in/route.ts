import { Readable } from "node:stream";
import { getApiViewer } from "@/lib/auth/viewer";
import { StorageLimitError } from "@/lib/storage";
import { decodeHeaderName } from "@/lib/media/header-name";
import { ALLOWED_MIMES, EXT_BY_MIME, kindForMime } from "@/lib/media/mime";
import { mimeAsSent } from "@/lib/media/picker";
import { maxUploadBytes } from "@/lib/media/limits";
import { uploadByteLimits } from "@/lib/media/upload-limits";
import { appTooOld } from "@/lib/app-api/app-version";
import { fillInFrom } from "@/lib/media/fill-in";

export const dynamic = "force-dynamic";

/**
 * "Fill in missing dates and places" (the phone app's More tab): the phone sends its copy of the photograph `id`,
 * the raw file as the body and its name in `x-file-name`, as for an upload. It never becomes a photograph: the album
 * takes what the photograph lacks from it only if its pixels are exactly the photograph's, and otherwise throws it
 * away and adds nothing (src/lib/media/fill-in.ts).
 *
 * Answers `{ filled, photoId, outcome?, details?, reason? }`: `filled` with the details added, or not, with why
 * ("not-same-picture", "already-complete", "not-found").
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const tooOld = appTooOld(request);
  if (tooOld) return tooOld;
  const { id } = await params;
  if (!request.body) return Response.json({ error: "No file was sent." }, { status: 422 });
  const name = decodeHeaderName(request.headers.get("x-file-name")) ?? "";
  if (!name || name.length > 255) return Response.json({ error: "Bad upload headers" }, { status: 400 });
  const mime = mimeAsSent({ name, type: request.headers.get("content-type") ?? "" }) ?? "";
  // Photographs only: a clip or a scan has no pixels to compare.
  if (!ALLOWED_MIMES.has(mime) || kindForMime(mime) !== "PHOTO") return Response.json({ error: `Unsupported file type: ${name}` }, { status: 415 });

  const body = Readable.fromWeb(request.body as never, { signal: request.signal });
  body.on("error", () => {});
  try {
    const answer = await fillInFrom(id, body, { name, mime, ext: EXT_BY_MIME[mime], maxBytes: maxUploadBytes(mime, uploadByteLimits()), byId: viewer.user.id });
    return Response.json(answer, { status: answer.reason === "not-found" ? 404 : 200 });
  } catch (err) {
    if (err instanceof StorageLimitError) return Response.json({ error: `File is larger than ${Math.round(err.maxBytes / 1048576)} MB` }, { status: 413 });
    if (request.signal.aborted) return new Response(null, { status: 499 });
    console.error("[fill-in]", err);
    return Response.json({ error: "Could not look at that file" }, { status: 500 });
  }
}
