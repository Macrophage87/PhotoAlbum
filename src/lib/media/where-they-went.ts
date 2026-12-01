/**
 * Where a finished batch of uploads ended up, in a sentence a member can act on: "14 are on Maine 2024; 6 matched no
 * trip and are waiting in Photos without a trip". Without it the only sign was a tiny label on each tile, and a
 * photo that matched no trip looked, to whoever sent it, as if it had vanished.
 */
export type Landed = { status: string; duplicate?: boolean; trip?: { slug: string; title: string } | null };
export type Destination = { trip: { slug: string; title: string } | null; count: number };

export function whereTheyWent(items: Landed[]): Destination[] {
  const byTrip = new Map<string, Destination>();
  for (const i of items) {
    // Only new ones that finished: a duplicate is reported on its own, and a failure is in the list of failures.
    if (i.status !== "ready" || i.duplicate) continue;
    const key = i.trip?.slug ?? "";
    const d = byTrip.get(key) ?? { trip: i.trip ?? null, count: 0 };
    d.count++;
    byTrip.set(key, d);
  }
  // The trips, busiest first, then the ones that matched none.
  return [...byTrip.values()].sort((a, b) => Number(a.trip === null) - Number(b.trip === null) || b.count - a.count || (a.trip?.title ?? "").localeCompare(b.trip?.title ?? ""));
}

export function destinationLine(d: Destination, total: number): string {
  const n = d.count === total && total > 1 ? `All ${d.count}` : String(d.count);
  const are = d.count === 1 ? "is" : "are";
  if (d.trip) return `${n} ${are} on ${d.trip.title}`;
  return `${n} matched no trip by date and ${d.count === 1 ? "is" : "are"} waiting in Photos without a trip`;
}
