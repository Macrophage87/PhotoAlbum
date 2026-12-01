import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import path from "node:path";
import { db } from "@/lib/db";
import { getApiViewer } from "@/lib/auth/viewer";
import { storage } from "@/lib/storage";
import type { Renditions } from "@/lib/images/renditions";
import type { VideoRenditions } from "@/lib/jobs/handlers/transcode-video";
import { mediaAccessInclude, mediaBytesAllowed, mediaCacheControl, toMediaAccess } from "@/lib/photos/access";
import { cachedJpegPreview, jpegPreview, touchServed } from "@/lib/images/preview";
import { MEDIA_CSP } from "@/lib/security/csp";
import { viewerFor } from "@/lib/auth/access";
import { largestRendition } from "@/lib/photos/urls";
import { DERIVED_COPY, visitorFullSize } from "@/lib/images/visitor-copy";
import { tvPicture, TV_SIDE } from "@/lib/images/tv-copy";
import { readyPublicScanCopy } from "@/lib/scans/public-copy";
import { contentDisposition, SCAN_EXT, withExtension } from "@/lib/http/content-disposition";
import { castLinkGood } from "@/lib/cast/link";
import { memberFullSize } from "@/lib/photos/full-size";

const MIME: Record<string, string> = { webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", heic: "image/heic", heif: "image/heif", tif: "image/tiff", avif: "image/avif", gif: "image/gif", mp4: "video/mp4" };

const mimeOf = (key: string) => MIME[key.split(".").pop() ?? ""] ?? "image/webp";

/** Parse a single-range `Range` header against a known size; null when absent, an error response when unsatisfiable. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | null | "invalid" {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return "invalid";
  let start = m[1] ? Number(m[1]) : NaN;
  let end = m[2] ? Number(m[2]) : NaN;
  if (Number.isNaN(start) && Number.isNaN(end)) return "invalid";
  if (Number.isNaN(start)) {
    // suffix range: last N bytes
    start = Math.max(0, size - end);
    end = size - 1;
  } else if (Number.isNaN(end) || end >= size) end = size - 1;
  if (start >= size || start > end) return "invalid";
  return { start, end };
}

/**
 * The single enforcement point for media bytes (photo renditions, video renditions and range requests, posters).
 * Access follows the item's containers: members see everything, anonymous visitors see items in PUBLIC containers,
 * share-link holders see items in the LINK container their cookie (or `?share=&kind=`) names. Every range request
 * repeats the check.
 *
 * The file as uploaded (and the editor's uncropped copy) is the family's: it carries the camera's EXIF, GPS included,
 * and whatever a crop or "remove place" took out. Anybody else — a visitor, a share link, a member reading a share
 * page (`?view=share`) — asking for it, or for the edited full size, gets the same picture at the same size as a
 * copy the worker makes for them: upright, edited, and with no metadata (see `lib/images/visitor-copy`), and the
 * largest rendition until it is made. Only a member on the album's own pages is ever given the file. A 3D scan has
 * no picture to stand in for it: they get its model only, as a copy with its metadata taken out (see
 * `lib/scans/sanitize`), or nothing for a format that cannot be cleaned.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; size: string }> }) {
  const { id, size } = await params;
  if (!["thumb", "medium", "pano", "preview", "original", "edited", "source", "video", "poster", "model"].includes(size)) return new Response("Not found", { status: 404 });

  const url = new URL(request.url);
  // A browser's session, or the phone app's token: the app shows the album's pictures as the website does.
  const viewer = await getApiViewer(request);
  const photo = await db.photo.findUnique({
    where: { id },
    select: { id: true, status: true, originalPath: true, originalName: true, renditions: true, videoRenditions: true, storageKey: true, mimeType: true, kind: true, scanFormat: true, edits: true, imageVersion: true, trashedAt: true },
  });
  if (!photo) return new Response("Not found", { status: 404 });
  // A member may see every item, so where it is filed is read only for anybody else (or a member's share view,
  // whose cache headers depend on it): a member's thumbnail is one query for the row, not four.
  const plainMember = viewer.kind === "user" && !url.searchParams.has("view") && !url.searchParams.has("share") && !url.searchParams.has("cast");
  const filed = plainMember ? null : await db.photo.findUnique({ where: { id }, select: mediaAccessInclude });
  const media = filed ? toMediaAccess(filed) : { trashedAt: photo.trashedAt, trip: null, activity: null, collections: [] };
  // A television shown a slideshow from the app: it cannot sign in, so the address itself was signed for this one
  // picture, for a few hours, and only at the size a link's preview gets (a JPEG without the file's metadata).
  const cast = url.searchParams.get("cast");
  // A clip is played from the copy the album made for playing, which is what a visitor is given too.
  const byCast = (size === "preview" || size === "video") && cast !== null && !media.trashedAt && (await castLinkGood(photo.id, cast));
  if (!byCast && !mediaBytesAllowed(viewer, media, { token: url.searchParams.get("share"), kind: url.searchParams.get("kind") })) {
    return new Response("Forbidden", { status: viewer.kind === "user" ? 403 : 401 });
  }

  const video = photo.videoRenditions as VideoRenditions | null;
  const outsider = viewerFor(viewer, url.searchParams.get("view")).kind !== "user" || url.searchParams.has("share");
  if (outsider && photo.kind === "SCAN" && size !== "thumb" && size !== "medium" && size !== "pano" && size !== "preview") {
    // Never the uploaded file, nor its name: the cleaned model, where there is one, and that is all. It is made by the
    // worker, never inside a visitor's request; until it is there the answer is "not yet".
    const ready = size === "model" ? await readyPublicScanCopy(photo).catch(() => "none" as const) : "none";
    if (ready === "queued") return new Response("Not ready yet. Try again in a few minutes.", { status: 404, headers: { "Retry-After": "120", "Cache-Control": "no-store" } });
    if (ready === "none") return new Response("Not available", { status: 404 });
    const ext = SCAN_EXT[photo.mimeType] ?? ready.split(".").pop() ?? "bin";
    return serve(request, ready, photo.mimeType, { ...byViewer(url), "Content-Disposition": contentDisposition("attachment", `scan.${ext}`) });
  }
  const withheld = outsider && (size === "original" || size === "edited" || size === "source");
  if (withheld) {
    if (photo.kind === "PHOTO" && size !== "source") {
      // Storage trouble finding the copy (S3 unreachable, say) is no reason to fail: the largest rendition is on disk.
      const fallback = largestRendition(photo.renditions as Renditions | null)?.rendition.key ?? null;
      const answer = await visitorFullSize(photo).catch((err) => {
        console.error(`[photos] could not look for the visitor copy of ${photo.id}:`, err instanceof Error ? err.message : err);
        return fallback ? { key: fallback, standIn: true, otherwise: null } : null;
      });
      if (!answer) return new Response("Not ready", { status: 404 });
      // What stands in until the copy is made is kept by nobody, so the next look asks for the copy again.
      const noStore = { "Cache-Control": "private, no-store", Vary: "Cookie, Authorization" };
      const res = await serve(request, answer.key, mimeOf(answer.key), answer.standIn ? noStore : byViewer(url));
      // A newer copy took its place between finding it and reading it.
      if (res.status !== 404 || !answer.otherwise) return res;
      return serve(request, answer.otherwise, mimeOf(answer.otherwise), noStore);
    }
    let key: string | undefined;
    if (photo.kind === "VIDEO") key = video?.mp4?.key;
    // The editor's copy is the picture before its crop, so the medium, which has it, answers instead.
    else if (size === "source") key = (photo.renditions as Renditions | null)?.medium?.key;
    else key = largestRendition(photo.renditions as Renditions | null)?.rendition.key;
    if (!key) return new Response("Not ready", { status: 404 });
    return serve(request, key, MIME[key.split(".").pop() ?? ""] ?? "image/webp", byViewer(url));
  }

  if (size === "preview") {
    // The picture on a link's card, as JPEG. Nothing on the site asks for this: it exists because the things that
    // draw link previews will not draw WebP, and a card with no picture is the thing nobody clicks.
    const medium = (photo.renditions as Renditions | null)?.medium;
    const poster = video?.poster;
    if (!medium && !poster) return new Response("Not ready", { status: 404 });
    // A 4K television asks for more than the medium copy (`w`). It gets a copy made for it once the worker has made
    // one, and the medium meanwhile, which is then kept by nobody so that the next ask finds the better one.
    const forTv = byCast && photo.kind === "PHOTO" && url.searchParams.get("w") === String(TV_SIDE);
    const tv = forTv ? await tvPicture(photo).catch(() => null) : null;
    if (tv) {
      const res = await serve(request, tv, "image/jpeg", { "Cache-Control": "private, max-age=86400" });
      if (res.status !== 404) return res;
    }
    const previewCache = { "Cache-Control": forTv ? "private, no-store" : mediaCacheControl(media, url.searchParams.has("v")) };
    // Made once and kept (see `cachedJpegPreview`), so a slideshow, an email or a crawler walking a trip reads a file.
    const kept = await cachedJpegPreview(photo, (medium ?? poster!).key).catch((err) => {
      console.error(`[photos] could not keep a preview of ${photo.id}:`, err instanceof Error ? err.message : err);
      return null;
    });
    if (kept) {
      const res = await serve(request, kept, "image/jpeg", previewCache);
      if (res.status !== 404) return res;
    }
    const jpeg = await jpegPreview((medium ?? poster!).key).catch(() => null);
    if (!jpeg) return new Response("Not found", { status: 404 });
    return new Response(new Uint8Array(jpeg), { headers: { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.byteLength), ...previewCache } });
  }

  let key: string;
  let contentType: string;
  if (size === "original") {
    key = photo.originalPath;
    contentType = photo.mimeType;
  } else if (size === "video") {
    if (!video?.mp4) return new Response("Not ready", { status: 404 });
    key = video.mp4.key;
    contentType = "video/mp4";
  } else if (size === "poster") {
    if (!video?.poster) return new Response("Not ready", { status: 404 });
    key = video.poster.key;
    contentType = "image/jpeg";
  } else if (size === "source") {
    // The picture without any darkroom edits, at medium size, for the editor. An unedited item has no such file
    // because its medium copy already is one.
    const r = (photo.renditions as Renditions | null);
    const chosen = r?.source ?? r?.medium;
    if (!chosen) return new Response("Not ready", { status: 404 });
    key = chosen.key;
    contentType = MIME[key.split(".").pop() ?? ""] ?? "image/webp";
  } else if (size === "model") {
    // The scan itself, as it was uploaded. A viewer asks for it in ranges, which the response below already does.
    if (photo.kind !== "SCAN") return new Response("Not a scan", { status: 404 });
    key = photo.originalPath;
    contentType = photo.mimeType;
  } else if (size === "pano") {
    // The long copy a panorama is panned across. Anything that is not a panorama, or is not long enough to have
    // earned one, answers with its medium copy rather than nothing.
    const r = photo.renditions as Renditions | null;
    const chosen = r?.pano ?? r?.medium;
    if (!chosen) return new Response("Not ready", { status: 404 });
    key = chosen.key;
    contentType = MIME[key.split(".").pop() ?? ""] ?? "image/webp";
  } else if (size === "edited") {
    // The whole picture as it is now. An item with no edits has no such file, so the original is the right answer.
    const full = (photo.renditions as Renditions | null)?.full;
    key = full?.key ?? photo.originalPath;
    contentType = full ? MIME[full.key.split(".").pop() ?? ""] ?? "image/webp" : photo.mimeType;
  } else {
    const r = (photo.renditions as Renditions | null)?.[size as "thumb" | "medium"];
    if (!r) return new Response("Not ready", { status: 404 });
    key = r.key;
    contentType = MIME[key.split(".").pop() ?? ""] ?? "application/octet-stream";
  }

  // A member's full size and downloads of a photograph: something a browser can draw, and a file to save on request
  // (see `lib/photos/full-size`).
  if (photo.kind === "PHOTO" && (size === "original" || size === "edited")) {
    const answer = await memberFullSize(photo, key, contentType, { download: url.searchParams.has("download"), file: url.searchParams.has("file") }, byViewer(url), (k, type, headers) => serve(request, k, type, headers));
    if (answer) return answer;
  }
  const extra: Record<string, string> = size === "original" || size === "edited" || size === "source" || size === "model" ? byViewer(url) : { "Cache-Control": mediaCacheControl(media, url.searchParams.has("v")) };
  // The name it was uploaded with, as it was typed, in every browser.
  if (size === "original") extra["Content-Disposition"] = contentDisposition("inline", photo.originalName);
  // A scan is saved rather than shown, under its own name and an extension a 3D app knows ("model" opens in nothing).
  if (size === "model") extra["Content-Disposition"] = contentDisposition("attachment", withExtension(photo.originalName, SCAN_EXT[photo.mimeType] ?? photo.originalPath.split(".").pop() ?? "bin"));
  return serve(request, key, contentType, extra);
}

/**
 * Cache headers for an address whose answer depends on who asks (the original for a member, a rendition for anybody
 * else): never a shared cache, and a browser keeps it only for the cookie it was fetched with.
 */
function byViewer(url: URL): Record<string, string> {
  return { "Cache-Control": url.searchParams.has("v") ? VERSIONED_PRIVATE : "private, max-age=0, must-revalidate", Vary: "Cookie, Authorization" };
}

/**
 * A versioned address (`?v=imageVersion`) names one picture as it is: the version moves whenever the picture, its trip
 * or who may see it changes, and access is checked again each time a page hands out an address. So the browser may
 * keep it for good, rather than fetch a whole timeline of thumbnails again every day.
 */
const VERSIONED_PRIVATE = "private, max-age=31536000, immutable";

/**
 * A validator for one stored file as one asker gets it: which file (a visitor and a member are given different ones
 * at the same address), its size and when it last changed. Opaque, so nothing about the key shows.
 */
function etagOf(key: string, size: number, mtimeMs: number): string {
  return `"${createHash("sha256").update(`${key}\0${size}\0${Math.round(mtimeMs)}`).digest("base64url").slice(0, 27)}"`;
}

/** Whether an If-None-Match header names this ETag (or "*"); weak and strong forms alike. */
export function matchesEtag(header: string | null, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((t) => {
    const tag = t.trim().replace(/^W\//, "");
    return tag === "*" || tag === etag;
  });
}

/** Stream one stored file, whole or by the single range asked for. */
async function serve(request: Request, key: string, contentType: string, extra: Record<string, string>): Promise<Response> {
  const store = storage();
  // The size and change time first, without opening the file (or, for an original kept in S3, starting a download).
  const info = store.stat ? await store.stat(key).catch(() => null) : null;
  if (store.stat && !info) return new Response("Not found", { status: 404 });
  const etag = info ? etagOf(key, info.size, info.mtimeMs) : null;
  // A copy kept only for convenience is marked as used, so the sweep does not age it out while it is being shown.
  const local = store.localPath?.(key);
  if (local && DERIVED_COPY.test(path.basename(key))) void touchServed(local);
  if (etag && matchesEtag(request.headers.get("if-none-match"), etag)) {
    const keep: Record<string, string> = { ETag: etag };
    for (const h of ["Cache-Control", "Vary", "Content-Disposition"]) if (extra[h]) keep[h] = extra[h];
    return new Response(null, { status: 304, headers: keep });
  }
  const size = info?.size ?? null;
  const range = size === null ? null : parseRange(request.headers.get("range"), size);
  if (range === "invalid") return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  const opened = await store.getStream(key, range ?? undefined).catch(() => null);
  if (!opened) return new Response("Not found", { status: 404 });
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    // The real guard is next.config.ts's entry for /api/photos/*: when it has set this header, Next keeps it and
    // this copy is dropped. It only takes effect should that entry ever stop matching; a unit test keeps them equal.
    "Content-Security-Policy": MEDIA_CSP,
    ...extra,
  };
  if (etag) headers.ETag = etag;
  if (range) {
    headers["Content-Length"] = String(range.end - range.start + 1);
    headers["Content-Range"] = `bytes ${range.start}-${range.end}/${opened.size}`;
    return new Response(Readable.toWeb(opened.stream) as ReadableStream, { status: 206, headers });
  }
  // A store with no stat: a range is not offered, the whole file is.
  if (size === null && request.headers.get("range")) delete headers["Accept-Ranges"];
  headers["Content-Length"] = String(opened.size);
  return new Response(Readable.toWeb(opened.stream) as ReadableStream, { headers });
}
