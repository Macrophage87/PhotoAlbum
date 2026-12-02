import { db } from "@/lib/db";
import { readinessBody, systemStatus } from "@/lib/health/status";

/**
 * GET /api/health: the container's liveness check, the database only, and cheap enough to ask every few seconds.
 * GET /api/health?ready=1: whether the album is working as a whole (the worker seen lately, room on the disk, the
 * storage there, and the queue and the ML sidecar reported), 503 when it is not. Reused for 15 seconds.
 */
export async function GET(request: Request) {
  if (new URL(request.url).searchParams.has("ready")) {
    const status = await systemStatus().catch((err) => {
      console.error("[health] readiness check failed:", err instanceof Error ? err.message : err);
      return null;
    });
    if (!status) return Response.json({ ok: false, problems: ["database"] }, { status: 503, headers: { "Cache-Control": "no-store" } });
    return Response.json(readinessBody(status), { status: status.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  }
  try {
    await db.$queryRaw`SELECT 1`;
    return Response.json({ ok: true });
  } catch (err) {
    console.error("[health] database check failed:", err instanceof Error ? err.message : err);
    return Response.json({ ok: false }, { status: 503 });
  }
}
