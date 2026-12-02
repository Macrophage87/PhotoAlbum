import { stat, statfs } from "node:fs/promises";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { bossSchema } from "@/lib/jobs/schema";
import { QUEUES } from "@/lib/jobs/queues";
import { mlHealth } from "@/lib/ml/client";
import { storage } from "@/lib/storage";
import { TieredStorage } from "@/lib/storage/tiered";

/**
 * Whether the album is working, for the readiness answer of /api/health and the Admin page's "Is everything working?"
 * panel. The plain /api/health only asks the database: that is the container's liveness check, and must stay cheap.
 *
 * The worker's sign of life is the quarter-hourly `reconcile-photos` job: a worker that is running completes one every
 * 15 minutes, wherever it runs (in the web process or its own container), so the newest completed one says when it
 * was last seen. Its schedule is pg-boss's own, so a worker that never started registers none.
 */

/** A worker unseen for this long is taken for stopped: three of its quarter-hourly runs missed. */
export const WORKER_STALE_MS = 45 * 60_000;
/** How long one answer is reused: the container, the deploy script and a monitor may all ask. */
const CACHE_MS = 15_000;

export type CheckName = "database" | "worker" | "queue" | "disk" | "storage" | "ml";
export type QueueRow = { queue: string; waiting: number; running: number; failedLastDay: number };
export type SystemStatus = {
  ok: boolean;
  checkedAt: Date;
  /** The checks that are not ok, in the order above. */
  problems: CheckName[];
  database: { ok: boolean };
  worker: { ok: boolean; lastBeatAt: Date | null; lastBeatAgeSeconds: number | null; starting: boolean };
  queue: { ok: boolean; waiting: number; running: number; failedLastDay: number; oldestWaitingMinutes: number | null; byQueue: QueueRow[] };
  disk: { ok: boolean; freeBytes: number | null; totalBytes: number | null; floorBytes: number };
  storage: { ok: boolean; driver: "local" | "tiered"; remoteOk: boolean | null };
  ml: { ok: boolean; configured: boolean };
};

/** Problems that make the album not ready (a 503). The queue's backlog and the sidecar are reported, not failed on. */
const BLOCKING: CheckName[] = ["database", "worker", "disk", "storage"];

/** The floor when MIN_FREE_DISK_MB is not set: 2 GB, or this share of the disk when that is more. */
export const DEFAULT_FLOOR_MB = 2048;
export const DEFAULT_FLOOR_SHARE = 0.05;

/**
 * The least free space the album keeps for itself. Unset, 2 GB or 5% of the disk, whichever is more. MIN_FREE_DISK_MB
 * set is taken as it is, with no percentage: on a large disk 5% can be more than the admin can ever free, and every
 * upload would be refused. 0 turns the floor off.
 */
export function freeSpaceFloor(totalBytes: number | null): number {
  const set = env().MIN_FREE_DISK_MB;
  if (set !== undefined) return set * 1024 * 1024;
  return Math.max(DEFAULT_FLOOR_MB * 1024 * 1024, totalBytes ? Math.floor(totalBytes * DEFAULT_FLOOR_SHARE) : 0);
}

/** Free and total bytes on the disk that holds the photos; nulls when it cannot be read. */
export async function diskSpace(): Promise<{ freeBytes: number | null; totalBytes: number | null }> {
  const s = await statfs(env().PHOTO_STORAGE_ROOT).catch(() => null);
  if (!s) return { freeBytes: null, totalBytes: null };
  return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
}

async function checkDatabase(): Promise<boolean> {
  return db.$queryRaw`SELECT 1`.then(() => true, () => false);
}

async function checkWorker(now: Date, uptimeMs: number): Promise<SystemStatus["worker"]> {
  const schema = bossSchema();
  const rows = await db
    .$queryRawUnsafe<{ at: Date | null }[]>(`SELECT max(completed_on) AS at FROM "${schema}".job WHERE name = $1 AND state = 'completed'`, QUEUES.reconcilePhotos)
    .catch(() => null);
  const at = rows?.[0]?.at ?? null;
  const age = at ? now.getTime() - at.getTime() : null;
  // Just started, with no run of its own yet: given the same grace as a worker that missed its runs.
  const starting = at === null && uptimeMs < WORKER_STALE_MS;
  return { ok: (age !== null && age < WORKER_STALE_MS) || starting, lastBeatAt: at, lastBeatAgeSeconds: age === null ? null : Math.round(age / 1000), starting };
}

async function checkQueue(now: Date): Promise<SystemStatus["queue"]> {
  const schema = bossSchema();
  const rows = await db
    .$queryRawUnsafe<{ name: string; waiting: bigint; running: bigint; failed: bigint; oldest: Date | null }[]>(
      `SELECT name,
              count(*) FILTER (WHERE state IN ('created', 'retry') AND start_after <= now()) AS waiting,
              count(*) FILTER (WHERE state = 'active') AS running,
              count(*) FILTER (WHERE state = 'failed' AND completed_on > now() - interval '1 day') AS failed,
              min(created_on) FILTER (WHERE state IN ('created', 'retry') AND start_after <= now()) AS oldest
         FROM "${schema}".job
        WHERE state IN ('created', 'retry', 'active') OR (state = 'failed' AND completed_on > now() - interval '1 day')
        GROUP BY name`,
    )
    .catch(() => null);
  if (!rows) return { ok: false, waiting: 0, running: 0, failedLastDay: 0, oldestWaitingMinutes: null, byQueue: [] };
  const byQueue = rows
    .map((r) => ({ queue: r.name, waiting: Number(r.waiting), running: Number(r.running), failedLastDay: Number(r.failed) }))
    .sort((a, b) => b.failedLastDay + b.waiting - (a.failedLastDay + a.waiting));
  const oldest = rows.reduce<Date | null>((m, r) => (r.oldest && (!m || r.oldest < m) ? r.oldest : m), null);
  const oldestWaitingMinutes = oldest ? Math.round((now.getTime() - oldest.getTime()) / 60_000) : null;
  const sum = (k: "waiting" | "running" | "failedLastDay") => byQueue.reduce((n, r) => n + r[k], 0);
  // A backlog is normal after a big import; one where nothing has moved for a day is not.
  return { ok: oldestWaitingMinutes === null || oldestWaitingMinutes < 24 * 60, waiting: sum("waiting"), running: sum("running"), failedLastDay: sum("failedLastDay"), oldestWaitingMinutes, byQueue };
}

async function checkStorage(): Promise<SystemStatus["storage"]> {
  const driver = env().STORAGE_DRIVER;
  const root = await stat(env().PHOTO_STORAGE_ROOT).then((s) => s.isDirectory(), () => false);
  const store = storage();
  let remoteOk: boolean | null = null;
  if (store instanceof TieredStorage) {
    // A key nobody writes: S3 answering "not there" is S3 working.
    remoteOk = await Promise.race([
      store.remoteHead(".album-health-check").then(() => true, () => false),
      new Promise<boolean>((r) => setTimeout(() => r(false), 5000).unref?.()),
    ]);
  }
  // S3 unreachable is reported but does not stop the album: everything but an offloaded original is on the disk.
  return { ok: root, driver, remoteOk };
}

async function checkMl(): Promise<SystemStatus["ml"]> {
  const h = await mlHealth();
  return h === null ? { ok: true, configured: false } : { ok: h.ok, configured: true };
}

let cached: { at: number; status: SystemStatus } | null = null;

/** Every check, at most once per CACHE_MS. */
export async function systemStatus(opts: { fresh?: boolean; now?: Date; uptimeMs?: number } = {}): Promise<SystemStatus> {
  const now = opts.now ?? new Date();
  if (!opts.fresh && cached && now.getTime() - cached.at < CACHE_MS) return cached.status;
  const database = await checkDatabase();
  const [worker, queue, space, storageState, ml] = await Promise.all([
    database ? checkWorker(now, opts.uptimeMs ?? process.uptime() * 1000) : Promise.resolve({ ok: false, lastBeatAt: null, lastBeatAgeSeconds: null, starting: false }),
    database ? checkQueue(now) : Promise.resolve({ ok: false, waiting: 0, running: 0, failedLastDay: 0, oldestWaitingMinutes: null, byQueue: [] }),
    diskSpace(),
    checkStorage(),
    checkMl(),
  ]);
  const floorBytes = freeSpaceFloor(space.totalBytes);
  const disk = { ok: space.freeBytes !== null && space.freeBytes >= floorBytes, ...space, floorBytes };
  const checks = { database: { ok: database }, worker, queue, disk, storage: storageState, ml };
  const problems = (Object.keys(checks) as CheckName[]).filter((k) => !checks[k].ok);
  const status: SystemStatus = { ok: !problems.some((p) => BLOCKING.includes(p)), checkedAt: now, problems, ...checks };
  cached = { at: now.getTime(), status };
  return status;
}

/** What /api/health?ready=1 answers: whether each part works, and the few numbers a monitor graphs. Nothing private. */
export function readinessBody(s: SystemStatus) {
  return {
    ok: s.ok,
    problems: s.problems,
    checks: {
      database: { ok: s.database.ok },
      worker: { ok: s.worker.ok, lastBeatAgeSeconds: s.worker.lastBeatAgeSeconds },
      queue: { ok: s.queue.ok, failedLastDay: s.queue.failedLastDay },
      disk: { ok: s.disk.ok, freeBytes: s.disk.freeBytes },
      storage: { ok: s.storage.ok, driver: s.storage.driver },
      ml: { ok: s.ml.ok, configured: s.ml.configured },
    },
  };
}
