import { mkdir } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { readinessBody, systemStatus, WORKER_STALE_MS, type SystemStatus } from "@/lib/health/status";
import { statusLines } from "@/components/admin/SystemStatusPanel";
import { GET } from "@/app/api/health/route";

/**
 * The test database has no pg-boss schema of its own (see requeue.test.ts), which is exactly what a worker that never
 * started looks like: no sign of life anywhere.
 */
describe("whether the album is working", () => {
  beforeAll(async () => {
    await mkdir(env().PHOTO_STORAGE_ROOT, { recursive: true });
    await db.$queryRaw`SELECT 1`;
  });

  it("gives a worker that has just started time to show itself", async () => {
    const s = await systemStatus({ fresh: true, uptimeMs: 60_000 });
    expect(s.database.ok).toBe(true);
    expect(s.worker).toMatchObject({ ok: true, starting: true, lastBeatAt: null });
  });

  it("says a worker unseen past its grace is stopped, and the album is not ready", async () => {
    const s = await systemStatus({ fresh: true, uptimeMs: WORKER_STALE_MS + 1 });
    expect(s.worker.ok).toBe(false);
    expect(s.ok).toBe(false);
    expect(s.problems).toContain("worker");
    const body = readinessBody(s);
    expect(body.checks.worker).toEqual({ ok: false, lastBeatAgeSeconds: null });
    expect(typeof body.checks.disk.freeBytes).toBe("number");
  });

  it("keeps the plain liveness answer to the database alone", async () => {
    const res = await GET(new Request("http://album.test/api/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("answers readiness with each part's state", async () => {
    const res = await GET(new Request("http://album.test/api/health?ready=1"));
    const body = await res.json();
    expect(Object.keys(body.checks).sort()).toEqual(["database", "disk", "ml", "queue", "storage", "worker"]);
    expect(res.status).toBe(body.ok ? 200 : 503);
  });

  it("tells an admin in plain words what is wrong and what to do", () => {
    const s: SystemStatus = {
      ok: false,
      checkedAt: new Date(),
      problems: ["worker", "disk"],
      database: { ok: true },
      worker: { ok: false, lastBeatAt: new Date(), lastBeatAgeSeconds: 3 * 3600, starting: false },
      queue: { ok: true, waiting: 0, running: 0, failedLastDay: 0, oldestWaitingMinutes: null, byQueue: [] },
      disk: { ok: false, freeBytes: 500 * 1024 ** 2, totalBytes: 40 * 1024 ** 3, floorBytes: 2 * 1024 ** 3 },
      storage: { ok: true, driver: "local", remoteOk: null },
      ml: { ok: true, configured: false },
    };
    const lines = statusLines(s);
    const worker = lines.find((l) => l.label === "Processing new photos")!;
    expect(worker.ok).toBe(false);
    expect(worker.text).toMatch(/3 hours ago/);
    expect(worker.fix).toMatch(/Restart/);
    const disk = lines.find((l) => l.label === "Disk space")!;
    expect(disk.text).toBe("Only 500 MB free of 40.0 GB. New uploads are refused until there is more than 2.0 GB.");
    // No sidecar configured: nothing said about it.
    expect(lines.some((l) => l.label === "Faces and smart search")).toBe(false);
  });
});
