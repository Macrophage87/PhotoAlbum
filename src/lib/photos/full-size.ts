import path from "node:path";
import sharp from "sharp";
import { localFileOf, storage } from "@/lib/storage";
import { isHeic } from "@/lib/images/heic";
import { visitorFullSize, type VisitorCopyItem } from "@/lib/images/visitor-copy";

/**
 * A member's "Full size", "Download" and "Download original" for a photograph.
 *
 * The file as uploaded is often one a browser cannot draw: an iPhone's HEIC opens as a blank tab in Chrome, Edge and
 * Firefox, and downloads as a file an older computer cannot open either. So the full-size address answers a
 * browser with a picture it can show (the JPEG made from a HEIC at upload, else the copy of the picture the album
 * makes for visitors), and the file itself only when it is asked for by name (`?file=1`, "Download original").
 * `?download=1` sends what is asked for as a file to save rather than to show; a download that is not already a
 * JPEG or PNG is turned into a JPEG on the way out, which every computer, phone and printing shop can open.
 */

/** What every browser the family uses can draw. HEIC, HEIF and TIFF are not: Safari alone draws them. */
const BROWSER_SHOWS = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);

export function browserShows(mimeType: string): boolean {
  return BROWSER_SHOWS.has(mimeType.toLowerCase());
}

/** Formats every computer opens without anything extra installed; anything else is downloaded as JPEG. */
const OPENS_ANYWHERE = new Set(["image/jpeg", "image/png"]);

/** "IMG_1234.HEIC" downloaded as JPEG is "IMG_1234.jpg". */
export function downloadName(originalName: string, contentType: string): string {
  const base = path.basename(originalName).replace(/\.[^.]+$/, "") || "photo";
  const ext = contentType === "image/jpeg" ? "jpg" : contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : null;
  return ext ? `${base}.${ext}` : path.basename(originalName) || "photo";
}

/**
 * A Content-Disposition header that survives any file name: an ASCII stand-in for old browsers, and the real name
 * (RFC 5987) for every other.
 */
export function contentDisposition(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export type FullSizePhoto = VisitorCopyItem & { id: string; renditions: unknown; originalName: string; mimeType: string };

export type FullSizeAsk = { download: boolean; file: boolean };

export type Serve = (key: string, contentType: string, extra: Record<string, string>) => Promise<Response>;

/**
 * The answer to a member's request for a photograph's `original` or `edited` size, given the key and type the route
 * would otherwise serve; null to let the route serve those unchanged (a picture a browser draws, shown in place).
 */
export async function memberFullSize(photo: FullSizePhoto, key: string, contentType: string, ask: FullSizeAsk, headers: Record<string, string>, serve: Serve): Promise<Response | null> {
  let chosen = { key, contentType };
  // Shown to a browser that cannot draw the file: what it can draw instead, unless the file itself was asked for.
  if (!ask.file && !browserShows(contentType)) chosen = (await viewable(photo)) ?? chosen;
  if (!ask.download) return chosen.key === key ? null : serve(chosen.key, chosen.contentType, headers);
  const save = { ...headers };
  if (ask.file || OPENS_ANYWHERE.has(chosen.contentType)) {
    save["Content-Disposition"] = contentDisposition("attachment", ask.file ? path.basename(photo.originalName) || "photo" : downloadName(photo.originalName, chosen.contentType));
    return serve(chosen.key, ask.file ? contentType : chosen.contentType, save);
  }
  const jpeg = await asJpeg(chosen.key).catch(() => null);
  if (!jpeg) {
    // Too big, or unreadable here: the picture as it is, still as a file to save.
    save["Content-Disposition"] = contentDisposition("attachment", downloadName(photo.originalName, chosen.contentType));
    return serve(chosen.key, chosen.contentType, save);
  }
  return new Response(new Uint8Array(jpeg), {
    headers: { ...save, "Content-Type": "image/jpeg", "Content-Length": String(jpeg.byteLength), "Content-Disposition": contentDisposition("attachment", downloadName(photo.originalName, "image/jpeg")) },
  });
}

/** A picture of the same photograph that a browser can draw, at full size where the album has one. */
async function viewable(photo: FullSizePhoto): Promise<{ key: string; contentType: string } | null> {
  const store = storage();
  if (isHeic(photo.mimeType, photo.originalName)) {
    const converted = `${photo.storageKey}/original-converted.jpg`;
    if (await store.exists(converted)) return { key: converted, contentType: "image/jpeg" };
  }
  // The same copy a visitor is given: upright, full size, no metadata (and the largest rendition until it is made).
  const answer = await visitorFullSize(photo).catch(() => null);
  if (!answer) return null;
  const ext = answer.key.split(".").pop()?.toLowerCase();
  return { key: answer.key, contentType: ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/webp" };
}

/** Past this a download is given as it is rather than turned into JPEG here, which holds the whole picture. */
const JPEG_MAX_PIXELS = 50_000_000;

/** The picture as a JPEG, upright, for saving and printing. */
async function asJpeg(key: string): Promise<Buffer | null> {
  const store = storage();
  const file = await localFileOf(store, key);
  let input: string | Buffer;
  if (file) input = file;
  else {
    const got = await store.getStream(key);
    const parts: Buffer[] = [];
    for await (const chunk of got.stream) parts.push(Buffer.from(chunk as Buffer));
    input = Buffer.concat(parts);
  }
  return sharp(input, { failOn: "none", limitInputPixels: JPEG_MAX_PIXELS }).rotate().flatten({ background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer();
}
