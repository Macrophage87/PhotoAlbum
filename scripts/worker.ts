/** Standalone worker entry: `pnpm worker` (or the `worker` compose profile with RUN_WORKER=false on the web). */
import "dotenv/config";
import { startWorkerWithRetry } from "../src/lib/jobs/worker";
import { installShutdownHandlers } from "../src/lib/jobs/boss";

installShutdownHandlers({ exit: true });
// Tried again until it starts (see startWorkerWithRetry); the health check reports it meanwhile.
void startWorkerWithRetry();
