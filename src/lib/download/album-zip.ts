import { PassThrough, Readable } from "node:stream";
import { finished } from "node:stream/promises";
import yazl from "yazl";
import type { Prisma } from "@/generated/prisma/client";
import type { Renditions } from "@/lib/images/renditions";
import { NOT_TRASHED } from "@/lib/photos/trash";
import { formatTakenAt } from "@/lib/time/format";
import type { StorageProvider } from "@/lib/storage";

/**
 * A whole trip or collection as one zip, for members only.
 *
 * A member is given each item as "open the full-size photo" gives it to them (see `fullSizeUrl` in
 * `lib/photos/urls`): the file as uploaded, or the edited picture where somebody has edited it. Nobody else is given a
 * zip at all. What a visitor may open full size is a copy the worker makes for them one picture at a time, on
 * request; a zip would either queue a copy of every picture at once or hand over smaller stand-ins without saying so,
 * and on a public trip it would be a whole album's worth of bytes for anybody on the internet with one click.
 */

/** What goes in: finished items still in the album, with a file of their own (a YouTube clip has none). */
export const zipItemWhere = { ...NOT_TRASHED, status: "READY", kind: { not: "EXTERNAL_VIDEO" } } as const satisfies Prisma.PhotoWhereInput;

export const zipItemSelect = {
  id: true,
  originalName: true,
  originalPath: true,
  edits: true,
  renditions: true,
  takenAt: true,
  tzOffsetMin: true,
  createdAt: true,
  trip: { select: { timezone: true } },
} as const satisfies Prisma.PhotoSelect;

export type ZipItem = {
  id: string;
  originalName: string;
  originalPath: string;
  edits: unknown;
  renditions: unknown;
  takenAt: Date | null;
  tzOffsetMin: number | null;
  createdAt: Date;
  trip: { timezone: string } | null;
};

/** Oldest first, as the day happened; undated ones after, in the order they came in. */
export const zipItemOrder = [{ takenAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }] as const satisfies Prisma.PhotoOrderByWithRelationInput[];

/**
 * The stored file a member gets for an item: its edited full size when it has edits and that copy has been made,
 * else the file as uploaded. The same choice the full-size address makes for a member.
 */
export function memberFileKey(item: Pick<ZipItem, "edits" | "renditions" | "originalPath">): string {
  if (!item.edits) return item.originalPath;
  return (item.renditions as Renditions | null)?.full?.key ?? item.originalPath;
}

const extOf = (name: string) => /\.([A-Za-z0-9]{1,8})$/.exec(name)?.[1] ?? null;

/** A name any computer will save: no folders, nothing a file system refuses, and not too long. */
export function safeFileName(name: string, fallback = "item"): string {
  const cleaned = name
    .normalize("NFC")
    // Control characters and the ones Windows refuses, folders' separators among them.
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // A name ending in a dot or a space is one Windows cannot open; one starting with a dot is hidden elsewhere.
    .replace(/^[.\s]+|[.\s]+$/g, "");
  return (cleaned || fallback).slice(0, 150).trim();
}

/** "2025-08-11 14.03.22 IMG_1234.HEIC": when it was taken, on the clock the album reads it by, then its own name. */
export function entryBaseName(item: ZipItem, key: string): string {
  let name = safeFileName(item.originalName);
  // An edited picture is saved in another format than the file as uploaded, and its name says so.
  const keyExt = extOf(key);
  const nameExt = extOf(name);
  if (key !== item.originalPath && keyExt) name = `${nameExt ? name.slice(0, -nameExt.length - 1) : name} (edited).${keyExt}`;
  else if (!nameExt && keyExt) name = `${name}.${keyExt}`;
  if (!item.takenAt) return name;
  return `${formatTakenAt(item.takenAt, item.tzOffsetMin, item.trip?.timezone ?? null, "yyyy-MM-dd HH.mm.ss")} ${name}`;
}

export type ZipEntryPlan = { id: string; key: string; name: string; mtime: Date };

/**
 * Every item's name in the zip, unique however a computer compares names (most ignore case): a second
 * "IMG_0001.JPG" taken in the same second becomes "IMG_0001 (2).JPG".
 */
export function planEntries(items: ZipItem[]): ZipEntryPlan[] {
  const taken = new Set<string>();
  return items.map((item) => {
    const key = memberFileKey(item);
    const base = entryBaseName(item, key);
    const ext = extOf(base);
    const stem = ext ? base.slice(0, -ext.length - 1) : base;
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = ext ? `${stem} (${n}).${ext}` : `${stem} (${n})`;
    taken.add(name.toLowerCase());
    return { id: item.id, key, name, mtime: zipTime(item.takenAt, item.createdAt) };
  });
}

/** A zip's clock starts in 1980 and ends in 2107, read on the server's own clock; a day inside each end is safe everywhere. */
const ZIP_EARLIEST = Date.UTC(1980, 0, 2);
const ZIP_LATEST = Date.UTC(2107, 11, 30);
const zipCanSay = (d: Date | null | undefined): d is Date => !!d && Number.isFinite(d.getTime()) && d.getTime() >= ZIP_EARLIEST && d.getTime() <= ZIP_LATEST;

/**
 * The date written on a file in the zip. A zip cannot write a date before 1980 (an old scan dated 1962 made the
 * whole download fail), so such a file takes the day it was added to the album; its name still says when it was taken.
 */
export function zipTime(takenAt: Date | null, createdAt: Date): Date {
  if (zipCanSay(takenAt)) return takenAt;
  if (zipCanSay(createdAt)) return createdAt;
  return new Date(ZIP_EARLIEST);
}

/** The note put in the zip when some files could not be read, so nobody wonders where a picture went. */
export const MISSING_NOTE = "Not included.txt";

/**
 * Write the zip as the files are read: one file open at a time, each copied in as it is (photographs and clips are
 * compressed already, so squeezing them again would cost time and save nothing), never the whole zip in memory or
 * on disk. A file the store cannot give is left out and named in a note at the end. Stops reading as soon as
 * whoever is downloading goes away.
 */
/**
 * A file made for a zip rather than read from storage (a member's data file, their routes). `data` may be a function
 * that makes it, called only when its turn comes, so only one such file is held in memory at a time.
 */
export type ZipExtra = { name: string; data: Buffer | (() => Promise<Buffer>) };

export function streamZip(entries: ZipEntryPlan[], store: StorageProvider, /** Files made for this zip, written after the stored ones. */ extras: ZipExtra[] = []): Readable {
  const zip = new yazl.ZipFile();
  const out = new PassThrough();
  let gone = false;
  let current: Readable | null = null;
  out.on("close", () => {
    gone = true;
    current?.destroy();
  });
  zip.outputStream.on("error", (err) => out.destroy(err));
  // The zip writer reports its own trouble (a file shorter or longer than the store said) here, not on its output.
  (zip as unknown as NodeJS.EventEmitter).on("error", (err: Error) => {
    current?.destroy();
    out.destroy(err);
  });
  zip.outputStream.pipe(out);

  void (async () => {
    const missing: string[] = [];
    for (const entry of entries) {
      if (gone) return;
      const opened = await store.getStream(entry.key).catch(() => null);
      if (!opened) {
        missing.push(entry.name);
        continue;
      }
      if (gone) {
        opened.stream.destroy();
        return;
      }
      current = opened.stream;
      // A size is given only when the store knows it: a wrong one (0 for "unknown") would fail the whole zip.
      const size = Number.isInteger(opened.size) && opened.size > 0 ? opened.size : undefined;
      zip.addReadStream(opened.stream, entry.name, { compress: false, mtime: zipTime(entry.mtime, new Date()), ...(size ? { size } : {}) });
      try {
        await finished(opened.stream);
      } catch (err) {
        // The store failing half way through a file leaves a zip that cannot be finished honestly.
        if (!gone) out.destroy(err as Error);
        return;
      }
      current = null;
    }
    for (const extra of extras) {
      if (gone) return;
      if (Buffer.isBuffer(extra.data)) {
        zip.addBuffer(extra.data, extra.name, { compress: false, mtime: new Date() });
        continue;
      }
      // Made now, and written before the next is made.
      const made = Readable.from([await extra.data()]);
      if (gone) return;
      current = made;
      zip.addReadStream(made, extra.name, { compress: false, mtime: new Date() });
      try {
        await finished(made);
      } catch (err) {
        if (!gone) out.destroy(err as Error);
        return;
      }
      current = null;
    }
    if (missing.length) {
      const note = `These could not be read from the album's storage when this zip was made, so they are not in it:\r\n\r\n${missing.join("\r\n")}\r\n`;
      zip.addBuffer(Buffer.from(note, "utf8"), MISSING_NOTE, { compress: false, mtime: new Date() });
    }
    zip.end();
  })().catch((err) => out.destroy(err as Error));

  return out;
}

/**
 * The answer for somebody who is not signed in. A person who followed the download link in a browser (their sign-in
 * ran out, or the link was passed on) is taken to the sign-in page and brought back to the trip or collection
 * afterwards (`backTo`, a path on this site), rather than left on a blank page that says "401". Anything else that
 * asks, a script or the app, is told plainly. The address is a path, so it holds whatever host the album is on.
 */
export function signInToDownload(request: Request, backTo: string): Response {
  const browser = request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
  if (!browser) return new Response("Sign in to download", { status: 401 });
  return new Response(null, { status: 303, headers: { Location: `/auth/signin?next=${encodeURIComponent(backTo)}`, "Cache-Control": "private, no-store" } });
}

/** A download response for `title`.zip, streamed as it is made. */
export function zipResponse(title: string, entries: ZipEntryPlan[], store: StorageProvider, extras: ZipExtra[] = []): Response {
  const name = `${safeFileName(title, "album")}.zip`;
  // The plain name for old browsers, with anything outside ASCII made safe, and the real one beside it.
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(Readable.toWeb(streamZip(entries, store, extras)) as ReadableStream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
