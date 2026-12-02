import { db } from "@/lib/db";
import { cookieMayAct, requireUserOrThrow } from "@/lib/auth/viewer";
import { canEditMedia } from "@/lib/auth/ownership";
import { storage } from "@/lib/storage";
import { makeRenditions } from "@/lib/images/renditions";
import { stillIsBlank } from "@/lib/images/poster";
import sharp from "sharp";

export const dynamic = "force-dynamic";

/**
 * A still arrives as a PNG, which keeps its transparency but is far bigger than the same picture as a JPEG — a wide
 * screen at twice the pixel density can send several megabytes. Nothing of it is kept: the renditions are made and
 * the upload is dropped, so the limit is only there to stop something absurd.
 */
const MAX_POSTER_BYTES = 16 * 1024 * 1024;
/** An 8K screen is 33 million pixels; a still is never more than that. */
const MAX_POSTER_PIXELS = 40_000_000;

/** The request's body, or null as soon as it passes `max` bytes (the rest is never read). */
async function readCapped(request: Request, max: number): Promise<Buffer | null> {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

/**
 * The picture a 3D scan shows in the grids.
 *
 * A scan has no pixels of its own: the file is geometry, and nothing on the server can draw it without a graphics
 * card. The first member to open one has already drawn it, though — their browser has the scan on screen — so it
 * sends back a still of what it drew, and from then on the album has a tile for it like anything else. Only
 * somebody who may change the item may do this, and only once: a poster already taken is left alone.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!cookieMayAct(request)) return Response.json({ error: "Forbidden" }, { status: 403 });
  const user = await requireUserOrThrow();
  const photo = await db.photo.findUnique({ where: { id }, select: { id: true, uploaderId: true, kind: true, storageKey: true, renditions: true } });
  if (!photo || photo.kind !== "SCAN") return Response.json({ error: "Not a scan" }, { status: 404 });
  if (!canEditMedia(user, photo)) return Response.json({ error: "Not yours" }, { status: 403 });
  if (photo.renditions) return Response.json({ ok: true, already: true });

  // Refused on its declared length first, and otherwise read only up to the limit: a 2 GB body is never held.
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_POSTER_BYTES) return Response.json({ error: "Bad poster" }, { status: 413 });
  const still = await readCapped(request, MAX_POSTER_BYTES);
  if (!still || still.byteLength === 0) return Response.json({ error: "Bad poster" }, { status: still ? 400 : 413 });

  // A still of nothing is worse than none: it would be kept for good and the album would never ask again. The
  // browser checks before sending, but only the server can be trusted to decide what is stored. A screen capture is
  // never more than a few tens of millions of pixels; a file claiming more is refused before it is decoded.
  const meta = await sharp(still, { limitInputPixels: MAX_POSTER_PIXELS }).metadata().catch(() => null);
  if (!meta?.width || !meta.height || meta.width * meta.height > MAX_POSTER_PIXELS) return Response.json({ error: "Bad poster" }, { status: 400 });
  const { channels } = await sharp(still, { limitInputPixels: MAX_POSTER_PIXELS }).stats().catch(() => ({ channels: [] }));
  if (stillIsBlank(channels)) return Response.json({ error: "The scan had not been drawn yet" }, { status: 422 });

  const store = storage();
  const { width, height, renditions } = await makeRenditions(still, photo.storageKey, (key, buf) => store.putBuffer(key, buf));
  await db.photo.update({ where: { id: photo.id }, data: { width, height, renditions, imageVersion: { increment: 1 } } });
  return Response.json({ ok: true });
}
