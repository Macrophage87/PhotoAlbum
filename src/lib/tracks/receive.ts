import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { z } from "zod";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import type { ViewerUser } from "@/lib/auth/viewer";
import { canEditContainer, isAdmin } from "@/lib/auth/ownership";
import { decodeHeaderName } from "@/lib/media/header-name";
import { storage, StorageLimitError } from "@/lib/storage";
import { enqueue, getBoss } from "@/lib/jobs/boss";
import { QUEUES, type ImportTrackJob } from "@/lib/jobs/queues";
import { refuseWhenFull } from "@/lib/storage/free-space";
import { MAX_PARSED_TRACK_BYTES } from "./limits";

const headerSchema = z.object({
  fileName: z.string().min(1).max(255),
  tripId: z.string().min(1),
  sourceHint: z.enum(["auto", "gpx", "fit", "google"]).default("auto"),
});

const EMPTY_IMPORT = "This file is empty (0 bytes), so there is nothing to import.";

/** A ride or walk is a few megabytes; this is for a file far past that. */
const tooBigTrack = (max: number) => `This GPX or FIT file is larger than ${Math.round(max / 1048576)} MB, which is more than any one route needs. Export just the ride or walk you want, and import that.`;

/**
 * Streams a GPX / FIT / Google JSON file to disk and queues the import job, for the member `user`: the website's
 * importer (api/tracks/import) and the phone app (api/v1/tracks/import) both send it here.
 */
export async function receiveTrackImport(request: Request, user: ViewerUser): Promise<Response> {
  if (!request.body) return Response.json({ error: EMPTY_IMPORT }, { status: 422 });
  const parsed = headerSchema.safeParse({
    // A name that will not decode fails the schema, and so is a bad request rather than a crash.
    fileName: decodeHeaderName(request.headers.get("x-file-name")) ?? "",
    tripId: request.headers.get("x-trip-id") ?? "",
    sourceHint: request.headers.get("x-source-hint") ?? "auto",
  });
  if (!parsed.success) return Response.json({ error: "Bad import headers" }, { status: 400 });
  const { tripId, sourceHint } = parsed.data;
  const trip = await db.trip.findUnique({ where: { id: tripId, deletingAt: null }, select: { id: true, createdById: true } });
  if (!trip) return Response.json({ error: "Trip not found" }, { status: 404 });
  // Each file becomes an activity and re-places the trip's photographs, so this is arranging the trip: its maker's
  // (and admins') to do, as the import page already says.
  if (!canEditContainer(user, trip)) return Response.json({ error: "Only the family member who made this trip, or an admin, can add a route to it." }, { status: 403 });

  const ext = (parsed.data.fileName.toLowerCase().split(".").pop() ?? "bin").replace(/[^a-z0-9]/g, "") || "bin";
  // A GPX or FIT file is read whole to be parsed, so it is held to what fits in memory, here, before any of it is
  // stored. Only a Google Timeline export, which is streamed, may be as big as MAX_IMPORT_BYTES.
  const parsedWhole = sourceHint === "gpx" || sourceHint === "fit" || (sourceHint === "auto" && (ext === "gpx" || ext === "fit"));
  const maxBytes = parsedWhole ? Math.min(MAX_PARSED_TRACK_BYTES, env().MAX_IMPORT_BYTES) : env().MAX_IMPORT_BYTES;
  const declared = Number(request.headers.get("content-length"));
  if (parsedWhole && Number.isFinite(declared) && declared > maxBytes) return Response.json({ error: tooBigTrack(maxBytes) }, { status: 413 });
  const full = await refuseWhenFull(request);
  if (full) return full;
  const importKey = `imports/${randomUUID()}.${ext}`;
  try {
    // With the request's signal, so a client that goes away mid-file ends this instead of leaving it waiting.
    const body = Readable.fromWeb(request.body as never, { signal: request.signal });
    // An abort before storage starts reading would otherwise error the stream with no listener and crash the process.
    body.on("error", () => {});
    const { bytes } = await storage().putStream(importKey, body, { maxBytes });
    if (!bytes) {
      await storage().delete(importKey).catch(() => {});
      return Response.json({ error: EMPTY_IMPORT }, { status: 422 });
    }
  } catch (err) {
    await storage().delete(importKey).catch(() => {});
    if (err instanceof StorageLimitError) return Response.json({ error: parsedWhole ? tooBigTrack(err.maxBytes) : `File is larger than ${Math.round(err.maxBytes / 1048576)} MB` }, { status: 413 });
    console.error("[import]", err);
    return Response.json({ error: "Upload failed" }, { status: 500 });
  }
  const replaceGoogle = request.headers.get("x-replace-google") === "1";
  let jobId: string | null;
  try {
    jobId = await enqueue(QUEUES.importTrack, { importKey, tripId, userId: user.id, sourceHint, originalName: parsed.data.fileName, replaceGoogle }, { retryLimit: 0, expireInSeconds: 3600 });
  } catch (err) {
    // No job will ever read it, so it is not kept (it may be somebody's whole location history).
    await storage().delete(importKey).catch(() => {});
    console.error("[import] could not queue the import", err);
    return Response.json({ error: "The import could not be started" }, { status: 500 });
  }
  return Response.json({ jobId, importKey });
}

/** pg-boss ids are UUIDs, and it throws on anything else rather than finding nothing. */
const jobIdSchema = z.uuid();

/** How an import is going, for its poll endpoints. An import's summary is its importer's (and admins'): anyone else finds nothing. */
export async function importJobStatus(user: ViewerUser, jobId: string): Promise<Response> {
  const parsed = jobIdSchema.safeParse(jobId);
  if (!parsed.success) return Response.json({ error: "Not found" }, { status: 404 });
  const boss = await getBoss();
  const job = await boss.getJobById(QUEUES.importTrack, parsed.data);
  if (!job) return Response.json({ error: "Not found" }, { status: 404 });
  const data = job.data as Partial<ImportTrackJob> | null;
  if (!isAdmin(user) && data?.userId !== user.id) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({
    state: job.state,
    summary: job.state === "completed" ? job.output : null,
    error: job.state === "failed" ? failureMessage(job.output) : null,
  });
}

/**
 * Why a failed import failed, from where pg-boss put it: an Error is stored as its own fields, anything else thrown
 * (a parser that rejects with a bare string) under `value`, as is pg-boss's own note on a job it expired. A job
 * stopped for running too long, or lost with its worker, says so in pg-boss's words, which are put in the album's.
 */
function failureMessage(output: unknown): string {
  const o = output as { message?: unknown; value?: unknown } | null;
  const value = o?.value as { message?: unknown } | string | null | undefined;
  const message = typeof o?.message === "string" ? o.message : typeof value === "string" ? value : typeof value?.message === "string" ? value.message : null;
  if (!message?.trim()) return "Import failed";
  // A handler pg-boss stopped itself, or a job whose worker died and that pg-boss expired afterwards.
  if (/^handler execution exceeded|^job timed out$/.test(message)) return "The import took too long and was stopped.";
  return message;
}
