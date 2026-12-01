import type { SystemStatus } from "@/lib/health/status";

/** Whole gigabytes, or megabytes under one. */
function size(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

function ago(seconds: number): string {
  if (seconds < 90) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hours ago` : `${Math.round(hours / 24)} days ago`;
}

type Line = { ok: boolean; label: string; text: string; fix?: string };

/** Each part of the album in a sentence: what is happening, and, when something is wrong, what to do about it. */
export function statusLines(s: SystemStatus): Line[] {
  const lines: Line[] = [];
  lines.push(s.database.ok ? { ok: true, label: "Database", text: "Working." } : { ok: false, label: "Database", text: "The album cannot reach its database.", fix: "Restart the album's database (docker compose up -d db), then this page." });
  if (s.worker.ok) {
    lines.push({ ok: true, label: "Processing new photos", text: s.worker.lastBeatAgeSeconds !== null ? `Working. Last checked in ${ago(s.worker.lastBeatAgeSeconds)}.` : "Starting up." });
  } else {
    lines.push({
      ok: false,
      label: "Processing new photos",
      text: s.worker.lastBeatAgeSeconds !== null ? `Stopped. It last checked in ${ago(s.worker.lastBeatAgeSeconds)}. New uploads will stay at "Processing".` : `Not running. New uploads will stay at "Processing".`,
      fix: "Restart the album (docker compose restart app, and the worker if it runs on its own), then look at its log for the error.",
    });
  }
  const q = s.queue;
  const backlog = q.waiting > 0 ? `${q.waiting} job${q.waiting === 1 ? "" : "s"} waiting${q.oldestWaitingMinutes !== null && q.oldestWaitingMinutes >= 60 ? `, the oldest for ${Math.round(q.oldestWaitingMinutes / 60)} hours` : ""}` : "Nothing waiting";
  const failed = q.failedLastDay > 0 ? ` ${q.failedLastDay} job${q.failedLastDay === 1 ? "" : "s"} failed in the last day.` : "";
  lines.push(
    q.ok
      ? { ok: q.failedLastDay === 0, label: "Background work", text: `${backlog}.${failed}`, fix: q.failedLastDay ? "A few failures after a big import are normal. Many, day after day, are worth a look in the log." : undefined }
      : { ok: false, label: "Background work", text: `${backlog}, and nothing has moved for a day.${failed}`, fix: "Restart the album, then look at its log." },
  );
  if (s.disk.freeBytes === null) {
    lines.push({ ok: false, label: "Disk space", text: "The album cannot read how much room is left on its disk.", fix: "Check that the photo folder (PHOTO_STORAGE_ROOT) is mounted." });
  } else {
    const of = s.disk.totalBytes ? ` of ${size(s.disk.totalBytes)}` : "";
    lines.push(
      s.disk.ok
        ? { ok: true, label: "Disk space", text: `${size(s.disk.freeBytes)} free${of}.` }
        : { ok: false, label: "Disk space", text: `Only ${size(s.disk.freeBytes)} free${of}. New uploads are refused until there is more than ${size(s.disk.floorBytes)}.`, fix: "Empty the trash, delete old Takeout archives, or give the server a bigger disk." },
    );
  }
  lines.push(
    !s.storage.ok
      ? { ok: false, label: "Photo storage", text: "The photo folder is missing.", fix: "Check that the photos volume is mounted (PHOTO_STORAGE_ROOT)." }
      : s.storage.remoteOk === false
        ? { ok: false, label: "Photo storage", text: "Photos on this server are fine, but Amazon S3 is not answering, so originals moved there cannot be opened or downloaded.", fix: "Check the server's AWS access and the bucket (ORIGINALS_S3_BUCKET)." }
        : { ok: true, label: "Photo storage", text: s.storage.driver === "tiered" ? "Working, on this server and in Amazon S3." : "Working." },
  );
  if (s.ml.configured) {
    lines.push(s.ml.ok ? { ok: true, label: "Faces and smart search", text: "Working." } : { ok: false, label: "Faces and smart search", text: "The ML helper is not answering. Search still finds words; faces and pets wait until it is back.", fix: "Restart it (docker compose restart ml)." });
  }
  return lines;
}

/** The Admin page's "Is everything working?" panel. */
export function SystemStatusPanel({ status }: { status: SystemStatus }) {
  const lines = statusLines(status);
  const bad = lines.filter((l) => !l.ok).length;
  return (
    <section aria-labelledby="system-status" className="space-y-3" data-testid="system-status">
      <h2 id="system-status" className="font-display text-xl font-semibold">Is everything working?</h2>
      <p className={bad ? "font-medium text-red-800" : "font-medium"}>{bad ? `${bad === 1 ? "One thing needs" : `${bad} things need`} attention.` : "Yes, everything is working."}</p>
      <ul className="space-y-2">
        {lines.map((l) => (
          <li key={l.label} className={`rounded-theme border p-3 ${l.ok ? "border-border" : "border-red-300 bg-red-50 text-red-900"}`}>
            <p>
              <span className="font-medium">{l.ok ? "OK" : "Needs attention"}: {l.label}.</span> {l.text}
            </p>
            {!l.ok && l.fix && <p className="mt-1">What to do: {l.fix}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
