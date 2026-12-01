import { describe, expect, it } from "vitest";
import { destinationLine, whereTheyWent } from "@/lib/media/where-they-went";

const maine = { slug: "maine", title: "Maine 2024" };
const lake = { slug: "lake", title: "Lake House" };

describe("where an upload batch went", () => {
  it("counts the new, finished ones by trip, busiest first, with those on no trip last", () => {
    const items = [
      { status: "ready", trip: null },
      { status: "ready", trip: maine },
      { status: "ready", trip: lake },
      { status: "ready", trip: maine },
      { status: "ready", trip: maine, duplicate: true },
      { status: "failed", trip: null },
      { status: "processing" },
    ];
    const went = whereTheyWent(items);
    expect(went.map((d) => [d.trip?.title ?? null, d.count])).toEqual([["Maine 2024", 2], ["Lake House", 1], [null, 1]]);
    const total = went.reduce((n, d) => n + d.count, 0);
    expect(went.map((d) => destinationLine(d, total))).toEqual([
      "2 are on Maine 2024",
      "1 is on Lake House",
      "1 matched no trip by date and is waiting in Photos without a trip",
    ]);
  });

  it("says All when every one went to the same place", () => {
    const went = whereTheyWent([{ status: "ready", trip: null }, { status: "ready", trip: null }]);
    expect(destinationLine(went[0], 2)).toBe("All 2 matched no trip by date and are waiting in Photos without a trip");
  });
});
