import { photosOnDay, type DayGroup } from "./build";
import { orderTimeline, type TimelineOrder } from "./order";

/** A trip with more photographs than this is shown some days at a time rather than all at once. */
export const TRIP_WHOLE_UP_TO = 800;
/** …and each stretch of days stops taking more once it has about this many (a day is never split). */
export const TRIP_DAYS_PHOTOS = 600;

export type DayWindow<P, A> = {
  /** The days to show, as built (oldest first): the timeline orders them itself. */
  groups: DayGroup<P, A>[];
  /** Where the stretch after this one starts (a day key, or "undated"); null at the end. */
  next: string | null;
  /** Where the stretch before this one starts; null at the beginning. */
  previous: string | null;
  /** Which days these are, counted the way the page runs, and how many there are, for "Days 1 to 9 of 21". */
  first: number;
  last: number;
  days: number;
};

const keyOf = (g: { dayKey: string | null }) => g.dayKey ?? "undated";

/**
 * The stretch of a big trip's days to put on the page, starting at `from` (the first day the way it runs, unless the
 * address names one). A trip that several people and a Takeout import have fed can run to thousands of photographs,
 * which as one page is megabytes of HTML and thousands of pictures on an old tablet; it is kept whole in the sense
 * that matters, days never cut, and the rest is a link away. A trip up to TRIP_WHOLE_UP_TO is shown whole as before.
 */
export function dayWindow<P, A>(groups: DayGroup<P, A>[], order: TimelineOrder, from: unknown, limits = { whole: TRIP_WHOLE_UP_TO, budget: TRIP_DAYS_PHOTOS }): DayWindow<P, A> {
  const total = groups.reduce((n, g) => n + photosOnDay(g), 0);
  if (total <= limits.whole) return { groups, next: null, previous: null, first: 1, last: groups.length, days: groups.length };
  const ordered = orderTimeline(groups, order).map(keyOf);
  const counts = new Map(groups.map((g) => [keyOf(g), photosOnDay(g)]));
  // The stretches are cut from the start, so the same trip always gives the same ones and a link keeps its meaning.
  const starts: number[] = [];
  let photos = 0;
  ordered.forEach((key, i) => {
    if (i === 0 || photos + (counts.get(key) ?? 0) > limits.budget) {
      starts.push(i);
      photos = 0;
    }
    photos += counts.get(key) ?? 0;
  });
  const asked = typeof from === "string" ? ordered.indexOf(from) : -1;
  // A day that is not a stretch's start (an old link, a hand-typed one) shows the stretch it is in.
  const s = Math.max(0, starts.findLastIndex((i) => i <= Math.max(0, asked)));
  const start = starts[s];
  const end = s + 1 < starts.length ? starts[s + 1] : ordered.length;
  const shown = new Set(ordered.slice(start, end));
  return {
    groups: groups.filter((g) => shown.has(keyOf(g))),
    next: end < ordered.length ? ordered[end] : null,
    previous: s > 0 ? ordered[starts[s - 1]] : null,
    first: start + 1,
    last: end,
    days: ordered.length,
  };
}
