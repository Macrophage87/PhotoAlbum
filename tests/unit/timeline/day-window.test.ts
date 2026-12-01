import { describe, expect, it } from "vitest";
import { dayWindow } from "@/lib/timeline/day-window";
import type { DayGroup } from "@/lib/timeline/build";

const day = (dayKey: string | null, photos: number): DayGroup<number, never> => ({ dayKey, items: [{ kind: "photos", photos: Array.from({ length: photos }, (_, i) => i) }] }) as unknown as DayGroup<number, never>;
const keys = (w: { groups: { dayKey: string | null }[] }) => w.groups.map((g) => g.dayKey);
const limits = { whole: 10, budget: 6 };

describe("a big trip's days a stretch at a time", () => {
  const trip = [day("2025-08-01", 4), day("2025-08-02", 4), day("2025-08-03", 1), day("2025-08-04", 9), day(null, 2)];

  it("shows a trip up to the limit whole", () => {
    const small = [day("2025-08-01", 4), day("2025-08-02", 4)];
    expect(dayWindow(small, "oldest", undefined, limits)).toMatchObject({ next: null, previous: null, first: 1, last: 2, days: 2 });
  });

  it("cuts a big one between days, never inside one, and links each stretch to the next", () => {
    const first = dayWindow(trip, "oldest", undefined, limits);
    expect(keys(first)).toEqual(["2025-08-01"]);
    expect(first).toMatchObject({ next: "2025-08-02", previous: null, first: 1, last: 1, days: 5 });
    const second = dayWindow(trip, "oldest", "2025-08-02", limits);
    expect(keys(second)).toEqual(["2025-08-02", "2025-08-03"]);
    expect(second).toMatchObject({ next: "2025-08-04", previous: "2025-08-01" });
    // A day bigger than the budget is a stretch to itself; the undated come last.
    expect(keys(dayWindow(trip, "oldest", "2025-08-04", limits))).toEqual(["2025-08-04"]);
    expect(dayWindow(trip, "oldest", "undated", limits)).toMatchObject({ next: null, previous: "2025-08-04" });
  });

  it("runs from the latest day when the page does, and shows the stretch a day is in for any other day asked", () => {
    const newest = dayWindow(trip, "newest", undefined, limits);
    expect(keys(newest)).toEqual(["2025-08-04"]);
    expect(keys(dayWindow(trip, "oldest", "2025-08-03", limits))).toEqual(["2025-08-02", "2025-08-03"]);
    expect(keys(dayWindow(trip, "oldest", "nonsense", limits))).toEqual(["2025-08-01"]);
  });
});
