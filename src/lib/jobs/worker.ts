import { db } from "@/lib/db";
import { getBoss, HEAVY_HEARTBEAT_REFRESH_SECONDS, HEAVY_JOB_EXPIRE_SECONDS, JOB_EXPIRE_SECONDS } from "./boss";
import { QUEUES } from "./queues";
import { digestTimeZone } from "@/lib/digest/digest";

/**
 * A photo left in PROCESSING longer than the job expiry plus all retries can no longer have a live job
 * (the process that owned it died). Mark it FAILED so the uploader stops spinning and "Re-process" is offered.
 * PENDING rows are left alone here: they may simply be queued behind a long backlog (requeueStuckPending, run with
 * this every quarter hour, queues the ones no job is waiting for). Runs at startup and every quarter hour, since a
 * worker that keeps crashing on one item restarts too soon for the startup pass to see it.
 */
export async function reconcileStalePhotos(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - JOB_EXPIRE_SECONDS * 4 * 1000);
  // Clips are transcoded on a heavy queue, whose jobs may run (and wait for the lock) for longer.
  const clipCutoff = new Date(now.getTime() - HEAVY_JOB_EXPIRE_SECONDS * 4 * 1000);
  const res = await db.photo.updateMany({
    // Not a Picker download that died holding its row (no file yet): sweepStrandedUploads fails that one with what to
    // do about it, since Re-process has no file to work on.
    where: { status: "PROCESSING", originalPath: { not: "pending" }, OR: [{ kind: { not: "VIDEO" }, updatedAt: { lt: cutoff } }, { kind: "VIDEO", updatedAt: { lt: clipCutoff } }] },
    data: { status: "FAILED", error: "Processing was interrupted by a restart. Use Re-process to try again." },
  });
  if (res.count) console.warn(`[worker] marked ${res.count} stale photo(s) as FAILED`);
  return res.count;
}

/** When the worker last started, or why it could not; the health check and the Admin page read it. */
export const workerState: { startedAt: Date | null; lastError: string | null; attempts: number } = { startedAt: null, lastError: null, attempts: 0 };

/**
 * `startWorker`, tried again with a growing wait (30 s, 1 min, 2 min … up to 10 min) until it succeeds, rather than
 * logging once and leaving every upload at "Processing" until somebody restarts the server. Handlers a failed try
 * had already registered are taken off first, so none ever runs twice.
 */
export async function startWorkerWithRetry(opts: { wait?: (ms: number) => Promise<void> } = {}): Promise<void> {
  const wait = opts.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.()));
  for (let delay = 30_000; ; delay = Math.min(delay * 2, 600_000)) {
    workerState.attempts++;
    try {
      await startWorker();
      workerState.startedAt = new Date();
      workerState.lastError = null;
      return;
    } catch (err) {
      workerState.lastError = err instanceof Error ? err.message : String(err);
      console.error(`[worker] failed to start (try ${workerState.attempts}); trying again in ${delay / 1000} s`, err);
      const boss = await getBoss().catch(() => null);
      if (boss) for (const name of Object.values(QUEUES)) await boss.offWork(name).catch(() => undefined);
      await wait(delay);
    }
  }
}

/** Registers every handler. Handlers are imported lazily so the web bundle stays light. */
export async function startWorker(): Promise<void> {
  const boss = await getBoss();

  // First, before anything else starts: the members-only sweep. After a deploy that changed the matcher, text naming
  // somebody that is not tagged stays public until it has run; after that it judges only names the album has learned
  // since, and again every night, so a change whose job could not be queued is judged within a day.
  const { rejudgeText, enqueueRejudge, dropLegacyRejudgeJobs } = await import("@/lib/annotation/rejudge");
  // Jobs from before judging was asked for by id carry names; they go before anything could run one.
  await dropLegacyRejudgeJobs();
  // A sweep over a big album runs long: its heartbeat, not a short expiry, tells pg-boss the worker is still alive,
  // and the signal stops it should pg-boss give up on it all the same (see LONG_QUEUES).
  await boss.work(QUEUES.rejudgeText, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 5, heartbeatRefreshSeconds: HEAVY_HEARTBEAT_REFRESH_SECONDS }, async ([job]) => {
    const r = await rejudgeText(job.data as never, job.signal);
    console.log(`[rejudge] ${r.photos} photo(s), ${r.titles} title(s) and ${r.descriptions} description(s) kept for members, ${r.unflagged} shown again, ${r.places} place guess(es)`);
  });

  await boss.schedule(QUEUES.rejudgeText, "20 3 * * *", { sweep: true }, { retryLimit: 1 });
  await enqueueRejudge({ sweep: true }).catch((err) => console.error("[worker] could not queue the members-only sweep", err));

  const { processPhoto } = await import("./handlers/process-photo");
  const { importTrack } = await import("./handlers/import-track");
  const { geotagPhotos } = await import("./handlers/geotag-photos");
  const { deletePhoto } = await import("./handlers/delete-photo");
  const { checkExternalVideos } = await import("./handlers/check-external-videos");
  const { transcodeVideo } = await import("./handlers/transcode-video");
  const { makeVisitorCopy } = await import("./handlers/visitor-copy");
  const { annotatePhoto } = await import("./handlers/annotate-photo");
  const { annotationSweep, purgeAnnotationRaw } = await import("./handlers/annotation-sweep");
  const { annotationBackfill, annotationBatchPoll } = await import("./handlers/annotation-batch");
  const { embedPhoto, embedSweep } = await import("./handlers/embed-photo");
  const { detectFacesJob, faceSweep, purgeUnnamedFaces, flagNewAdults } = await import("./handlers/detect-faces");
  const { matchPhoto } = await import("./handlers/match-photo");
  const { importTakeoutArchive } = await import("@/lib/takeout/import");
  const { googlePickerImport } = await import("./handlers/google-picker-import");
  const { detectAnimalsJob, animalSweep } = await import("./handlers/detect-animals");
  const { proposeAnimalsForPhoto } = await import("@/lib/pets/proposals");
  const { purgeVisits } = await import("@/lib/visits/record");
  const { purgeVisitorNotes } = await import("@/lib/notes/notes");
  const { mailVisitorNote } = await import("@/lib/notes/mail");
  const { purgeExpiredMagicLinks } = await import("@/lib/auth/magic-link");
  const { purgeOldCodeFailures } = await import("@/lib/auth/sign-in-code-check");
  const { sweepStrandedUploads } = await import("@/lib/media/stranded");
  const { sweepOrphanFiles } = await import("@/lib/storage/sweep");

  // Two at a time; a picture past LARGE_PICTURE_PIXELS takes the heavy lock while it is rendered, so only one of those
  // is ever in memory. One that died with the worker twice is not given a third go (see processPhoto).
  await boss.work(QUEUES.processPhoto, { batchSize: 1, localConcurrency: 2, pollingIntervalSeconds: 2, includeMetadata: true }, async ([job]) =>
    processPhoto(job.data as never, job.signal, { finalAttempt: job.retryCount >= job.retryLimit && job.retryCount > 0 }),
  );
  await boss.work(QUEUES.importTrack, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 2 }, async ([job]) =>
    importTrack(job.data as never, job.signal),
  );
  await boss.work(QUEUES.geotagPhotos, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 5 }, async ([job]) =>
    geotagPhotos(job.data as never),
  );
  await boss.work(QUEUES.deletePhoto, { batchSize: 1, localConcurrency: 2, pollingIntervalSeconds: 5 }, async ([job]) =>
    deletePhoto(job.data as never),
  );
  // One clip at a time; the handler also takes the heavy-work lock so it never overlaps other heavy jobs.
  await boss.work(QUEUES.transcodeVideo, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 2, heartbeatRefreshSeconds: HEAVY_HEARTBEAT_REFRESH_SECONDS }, async ([job]) => transcodeVideo(job.data as never, job.signal));
  // A visitor's full-size copy: one picture at a time, and under the same lock, so the largest is all that is in memory.
  await boss.work(QUEUES.visitorCopy, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 2, heartbeatRefreshSeconds: HEAVY_HEARTBEAT_REFRESH_SECONDS }, async ([job]) => makeVisitorCopy(job.data as never, job.signal));
  await boss.work(QUEUES.checkExternalVideos, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 30 }, async () => checkExternalVideos());
  await boss.work(QUEUES.annotatePhoto, { batchSize: 1, localConcurrency: 2, pollingIntervalSeconds: 3 }, async ([job]) => annotatePhoto(job.data as never));
  await boss.work(QUEUES.annotationSweep, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 30 }, async () => void (await annotationSweep()));
  await boss.work(QUEUES.annotationBackfill, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 5 }, async ([job]) => annotationBackfill(job.data as never));
  await boss.work(QUEUES.annotationBatchPoll, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 30 }, async () => annotationBatchPoll());
  // Sidecar calls: one at a time and under the heavy lock, so they never overlap a transcode. The heavy handlers take
  // the job's signal, which pg-boss fires when it times a job out, so a late run stops instead of racing its retry.
  await boss.work(QUEUES.embedPhoto, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 3, heartbeatRefreshSeconds: HEAVY_HEARTBEAT_REFRESH_SECONDS }, async ([job]) => embedPhoto(job.data as never, job.signal));
  await boss.work(QUEUES.embedSweep, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 30 }, async () => void (await embedSweep()));
  await boss.work(QUEUES.detectFaces, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 3, heartbeatRefreshSeconds: HEAVY_HEARTBEAT_REFRESH_SECONDS }, async ([job]) => detectFacesJob(job.data as never, job.signal));
  await boss.work(QUEUES.takeoutImport, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 5 }, async ([job]) => importTakeoutArchive((job.data as { importId: string }).importId));
  await boss.work(QUEUES.detectAnimals, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 3, heartbeatRefreshSeconds: HEAVY_HEARTBEAT_REFRESH_SECONDS }, async ([job]) => detectAnimalsJob(job.data as never, job.signal));
  await boss.work(QUEUES.animalSweep, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 30 }, async () => void (await animalSweep()));
  await boss.work(QUEUES.matchAnimals, { batchSize: 1, localConcurrency: 2, pollingIntervalSeconds: 2 }, async ([job]) => void (await proposeAnimalsForPhoto((job.data as { photoId: string }).photoId)));
  await boss.work(QUEUES.googlePickerImport, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 2, includeMetadata: true }, async ([job]) =>
    googlePickerImport(job.data as never, job.signal, { finalAttempt: job.retryCount >= job.retryLimit }),
  );
  await boss.work(QUEUES.matchPhoto, { batchSize: 1, localConcurrency: 2, pollingIntervalSeconds: 2 }, async ([job]) => matchPhoto(job.data as never));
  await boss.work(QUEUES.faceSweep, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 30 }, async () => void (await faceSweep()));
  // The nightly people job also takes out of the helper's text the names of people whose naming the album switched
  // off by itself, once admins have had their fortnight to keep them (see Person.namingWithdrawnAt).
  const { scrubWithdrawnNames } = await import("@/lib/people/forget");
  // And forgets asked for while FORGET_KEY was missing, once it is set.
  const { completePendingForgets } = await import("@/lib/people/forget-person");
  const { withNamePassesLock } = await import("@/lib/people/names-changed");
  // One run of the two at a time, whoever starts it: the start-up run below and the nightly job may overlap.
  const namePasses = (errors: "throw" | "log") =>
    withNamePassesLock(async () => {
      for (const [what, pass] of [["withdrawn-name scrub", scrubWithdrawnNames], ["pending forgets", completePendingForgets]] as const) {
        if (errors === "throw") await pass();
        else await pass().catch((err) => console.error(`[worker] ${what} failed`, err));
      }
    }).then((ran) => void (ran || console.warn("[worker] the name passes are already running; this run is skipped")));
  await boss.work(QUEUES.flagNewAdults, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async () => {
    await flagNewAdults();
    await namePasses("throw");
  });
  await boss.work(QUEUES.purgeUnnamedFaces, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async () => void (await purgeUnnamedFaces()));
  await boss.work(QUEUES.purgeAnnotationRaw, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async () => void (await purgeAnnotationRaw()));
  // The nightly pass over what visitors leave behind: counted visits past their window, and notes past their year.
  await boss.work(QUEUES.purgeVisits, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async () => {
    await purgeVisits();
    await purgeVisitorNotes();
  });
  await boss.work(QUEUES.mailVisitorNote, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 5 }, async ([job]) => {
    const data = job.data as { noteId: string; member?: boolean };
    return mailVisitorNote(data.noteId, { member: data.member === true });
  });
  // The weekly "what's new" email to the members who asked for it (src/lib/digest).
  const { sendWeeklyDigests } = await import("@/lib/digest/digest");
  await boss.work(QUEUES.weeklyDigest, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async () => {
    const r = await sendWeeklyDigests();
    console.log(`[digest] ${r.sent} weekly email(s) sent, ${r.nothingNew} with nothing new, ${r.failed} failed`);
  });
  await boss.work(QUEUES.purgeMagicLinks, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async () => {
    await purgeExpiredMagicLinks({ db });
    await purgeOldCodeFailures({ db });
  });
  await boss.work(QUEUES.sweepStrandedUploads, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async () => void (await sweepStrandedUploads()));
  const { revokeQueuedConnection } = await import("@/lib/google/account");
  await boss.work(QUEUES.revokeGoogle, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async ([job]) => revokeQueuedConnection(job.data as never));
  const { requeueStuckPending } = await import("@/lib/media/requeue");
  await boss.work(QUEUES.reconcilePhotos, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async () => {
    await reconcileStalePhotos();
    await requeueStuckPending();
  });
  // Removals of members and deletions of trips too big to finish in the admin's request, or that a restart or a crash
  // interrupted half-way, finished from their mark; one still running elsewhere is left to that run.
  const { finishPendingRemovals } = await import("@/lib/auth/remove-member");
  const { finishPendingTripDeletions } = await import("@/lib/trips/delete");
  const { revokePendingConnections } = await import("@/lib/google/pending-revoke");
  const finishRemovals = async () => {
    await finishPendingRemovals();
    await finishPendingTripDeletions();
    // And the Google grants of members removed since, which Google could not be told about (or a crash interrupted).
    await revokePendingConnections();
  };
  await boss.work(QUEUES.finishRemovals, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60, heartbeatRefreshSeconds: HEAVY_HEARTBEAT_REFRESH_SECONDS }, async () => finishRemovals());
  await boss.work(QUEUES.sweepOrphanFiles, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async () => sweepOrphanFiles());
  // Option 2 storage (STORAGE_DRIVER=tiered): originals to S3, and the disk's copies freed. Does nothing otherwise.
  const { offloadOriginals } = await import("@/lib/storage/offload");
  await boss.work(QUEUES.offloadOriginals, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60, heartbeatRefreshSeconds: HEAVY_HEARTBEAT_REFRESH_SECONDS }, async () => void (await offloadOriginals()));
  // The pixel fingerprint for photographs from before the album kept one (src/lib/media/pixel-hash.ts), a few at a time.
  const { pixelHashSweep } = await import("./handlers/pixel-hash-sweep");
  await boss.work(QUEUES.pixelHashSweep, { batchSize: 1, localConcurrency: 1, pollingIntervalSeconds: 60 }, async ([job]) => void (await pixelHashSweep(job.signal)));
  // Schedules (idempotent): weekly video re-check, the annotation quiet-period sweep, batch polling, raw-response purge,
  // and the stale-photo reconciliation.
  await boss.schedule(QUEUES.checkExternalVideos, "0 4 * * 1", {}, { retryLimit: 1 });
  await boss.schedule(QUEUES.annotationSweep, "*/5 * * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.annotationBatchPoll, "*/5 * * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.purgeAnnotationRaw, "30 3 * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.embedSweep, "*/5 * * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.faceSweep, "*/5 * * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.animalSweep, "*/5 * * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.purgeUnnamedFaces, "45 3 * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.flagNewAdults, "50 3 * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.purgeVisits, "15 3 * * *", {}, { retryLimit: 0 });
  // Expired sign-in links, including placeholders for addresses that may not sign in. Its own minute: the members-only
  // sweep has 3:20.
  await boss.schedule(QUEUES.purgeMagicLinks, "25 3 * * *", {}, { retryLimit: 0 });
  // Sunday at nine in the morning where the family is (DIGEST_TZ, an IANA zone; the US east coast unless set), not
  // nine by the server's clock, which is the middle of the night there. Retries are safe: whoever was sent theirs
  // is skipped (see DIGEST_MIN_GAP_MS).
  await boss.schedule(QUEUES.weeklyDigest, "0 9 * * 0", {}, { retryLimit: 2, tz: digestTimeZone() });
  await boss.schedule(QUEUES.sweepStrandedUploads, "40 * * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.reconcilePhotos, "*/15 * * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.finishRemovals, "7-59/15 * * * *", {}, { retryLimit: 0 });
  // Files left behind by work that died part-way: uploaded track files no import will read again are deleted; photo
  // folders with no row are only counted, for an admin to move to the quarantine.
  await boss.schedule(QUEUES.sweepOrphanFiles, "25 * * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.offloadOriginals, "35 * * * *", {}, { retryLimit: 0 });
  await boss.schedule(QUEUES.pixelHashSweep, "3-59/10 * * * *", {}, { retryLimit: 0 });
  console.log("[worker] pg-boss handlers registered");
  // Before anything sweeps the storage root: which album it belongs to (see src/lib/storage/identity.ts).
  await (await import("@/lib/storage/identity")).ensureInstallIdentity().catch((err) => console.error("[worker] could not check the storage's install marker", err));
  // A naming the album withdrew by itself: what strangers can read loses the name at once, not at the next night.
  // Both can take a while over a big album, so they run beside the rest of start-up rather than ahead of it.
  void namePasses("log").catch((err) => console.error("[worker] the name passes could not start", err));
  // Before the reconciliation below, so a Picker download lost in the restart is told to be picked again rather
  // than re-processed (it has no file to process).
  await (await import("@/lib/media/stranded")).sweepStrandedUploads().catch((err) => console.error("[worker] stranded-upload sweep failed", err));
  await reconcileStalePhotos().catch((err) => console.error("[worker] stale-photo reconciliation failed", err));
  void finishRemovals().catch((err) => console.error("[worker] could not finish interrupted removals", err));
  await (await import("@/lib/tracks/files")).forgetGoogleExports().catch((err) => console.error("[worker] could not delete old Google exports", err));
}
