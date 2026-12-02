import { describe, expect, it } from "vitest";
import { findMismatches, judgeIncoming, outOfPlace, sayIncoming, sayOnTrip, weightedMedian, type Bunch, type Facts, type TripFacts } from "@/lib/trips/mismatch";

// Made-up trips and places: nothing here is anybody's real album.
const EDINBURGH = { lat: 55.95, lng: -3.19 };
const INVERNESS = { lat: 57.48, lng: -4.22 };
const FORT_WILLIAM = { lat: 56.82, lng: -5.11 };
const ROME = { lat: 41.9, lng: 12.5 };
const FLORENCE = { lat: 43.77, lng: 11.25 };
const BOSTON = { lat: 42.36, lng: -71.06 };

const trip = (id: string, startDay: string, endDay: string, extra: Partial<TripFacts> = {}): TripFacts => ({ id, slug: id, title: id === "scotland" ? "Scotland 2024" : id === "italy" ? "Italy 2025" : id, startDay, endDay, visibility: "PRIVATE", kept: [], ...extra });
const day = (tripId: string, d: string, at: { lat: number; lng: number } | null, items = 20, activityId: string | null = null): Bunch => ({ tripId, day: d, activityId, items, located: at ? items : 0, lat: at?.lat ?? null, lng: at?.lng ?? null });

/** Scotland in August 2024, a week around the Highlands. */
const scotlandDays = [
  day("scotland", "2024-08-10", EDINBURGH),
  day("scotland", "2024-08-11", EDINBURGH),
  day("scotland", "2024-08-12", FORT_WILLIAM),
  day("scotland", "2024-08-13", FORT_WILLIAM),
  day("scotland", "2024-08-14", INVERNESS),
  day("scotland", "2024-08-15", INVERNESS),
];
const italyDays = [day("italy", "2025-08-01", ROME), day("italy", "2025-08-02", ROME), day("italy", "2025-08-04", FLORENCE), day("italy", "2025-08-05", FLORENCE)];

const facts = (trips: TripFacts[], bunches: Bunch[], extra: Partial<Facts> = {}): Facts => ({ trips, bunches, tracks: [], activities: [], ...extra });

describe("finding a day filed on the wrong trip", () => {
  it("names Italy for a day of Rome photographs put on Scotland", () => {
    const f = facts([trip("scotland", "2024-08-10", "2024-08-16"), trip("italy", "2025-08-01", "2025-08-06")], [...scotlandDays, day("scotland", "2025-08-03", ROME, 34), ...italyDays]);
    const found = findMismatches(f, ["scotland"]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ key: "day:2025-08-03", items: 34, outsideDates: true, likely: { id: "italy", title: "Italy 2025" } });
    expect(found[0].farKm).toBeGreaterThan(1500);
    expect(sayOnTrip(found[0])).toBe("34 photos from August 3, 2025 look like they are from Italy 2025, not this trip.");
    // Italy itself has nothing out of place.
    expect(findMismatches(f, ["italy"])).toEqual([]);
  });

  it("still finds it when the trips' dates overlap, by where the photographs were taken", () => {
    const f = facts([trip("scotland", "2025-07-28", "2025-08-06"), trip("italy", "2025-08-01", "2025-08-06")], [...scotlandDays.map((b, i) => ({ ...b, day: `2025-07-${28 + i}` })), day("scotland", "2025-08-03", ROME, 34), ...italyDays]);
    const found = findMismatches(f, ["scotland"]);
    expect(found.map((s) => [s.key, s.likely?.id, s.outsideDates])).toEqual([["day:2025-08-03", "italy", false]]);
  });

  it("does not light up on a road trip, however far it went", () => {
    // A day's drive apart, about 400 km each, all within the trip's dates.
    const stops = [BOSTON, { lat: 40.71, lng: -74.0 }, { lat: 39.95, lng: -75.16 }, { lat: 38.9, lng: -77.04 }, { lat: 35.23, lng: -80.84 }, { lat: 33.75, lng: -84.39 }, { lat: 30.33, lng: -81.66 }, { lat: 28.54, lng: -81.38 }];
    const road = stops.map((at, i) => day("road", `2025-06-${String(10 + i).padStart(2, "0")}`, at));
    const f = facts([trip("road", "2025-06-10", "2025-06-17"), trip("italy", "2025-08-01", "2025-08-06")], [...road, ...italyDays]);
    expect(findMismatches(f)).toEqual([]);
    expect(outOfPlace(f, "road")).toEqual([]);
  });

  it("does not light up on a trip through several countries, nor on the flight home", () => {
    const paris = { lat: 48.86, lng: 2.35 }, athens = { lat: 37.98, lng: 23.73 };
    const tour = [
      day("tour", "2025-05-01", paris), day("tour", "2025-05-02", paris), day("tour", "2025-05-03", paris),
      day("tour", "2025-05-04", ROME), day("tour", "2025-05-05", ROME), day("tour", "2025-05-06", ROME),
      day("tour", "2025-05-07", athens), day("tour", "2025-05-08", athens),
      // Home again on the last day, an ocean away.
      day("tour", "2025-05-09", BOSTON, 3),
    ];
    const f = facts([trip("tour", "2025-05-01", "2025-05-09"), trip("italy", "2025-08-01", "2025-08-06")], [...tour, ...italyDays]);
    expect(findMismatches(f, ["tour"])).toEqual([]);
  });

  it("goes by the dates where nothing has a position, and only when another trip claims the day", () => {
    const trips = [trip("scotland", "2024-08-10", "2024-08-16"), trip("italy", "2025-08-01", "2025-08-06")];
    const found = findMismatches(facts(trips, [...scotlandDays, day("scotland", "2025-08-03", null, 12), ...italyDays]), ["scotland"]);
    expect(found.map((s) => [s.key, s.likely?.id, s.farKm])).toEqual([["day:2025-08-03", "italy", null]]);
    // Outside the dates with no position and no other trip that day: old photographs put there on purpose, perhaps.
    expect(findMismatches(facts(trips, [...scotlandDays, day("scotland", "2023-01-05", null, 12), ...italyDays]), ["scotland"])).toEqual([]);
    // Inside the dates with no position: nothing to say.
    expect(findMismatches(facts(trips, [...scotlandDays, day("scotland", "2024-08-16", null, 12), ...italyDays]), ["scotland"])).toEqual([]);
  });

  it("asks without naming a trip when a day is both outside the dates and far, and no trip fits", () => {
    const f = facts([trip("scotland", "2024-08-10", "2024-08-16")], [...scotlandDays, day("scotland", "2023-04-02", BOSTON, 9)]);
    const [s] = findMismatches(f);
    expect(s).toMatchObject({ key: "day:2023-04-02", likely: null, outsideDates: true });
    expect(sayOnTrip(s)).toBe("9 photos from April 2, 2023 may not belong on this trip: that day is not one of the trip's days, and they were about 4,800 km from the rest of the trip.");
  });

  it("does not ask again about a day a member said belongs", () => {
    const f = facts([trip("scotland", "2024-08-10", "2024-08-16", { kept: ["day:2025-08-03"] }), trip("italy", "2025-08-01", "2025-08-06")], [...scotlandDays, day("scotland", "2025-08-03", ROME, 34), ...italyDays]);
    expect(findMismatches(f, ["scotland"])).toEqual([]);
    expect(outOfPlace(f, "scotland")).toEqual([]);
  });

  it("asks about an outing somewhere else on a day otherwise spent on the trip", () => {
    const trips = [trip("scotland", "2025-08-01", "2025-08-06"), trip("italy", "2025-08-01", "2025-08-06")];
    const bunches = [
      ...scotlandDays.slice(0, 5).map((b, i) => ({ ...b, day: `2025-08-0${i + 1}` })),
      // The 3rd has 40 Highland photographs, and an "activity" of 10 in Rome.
      day("scotland", "2025-08-03", FORT_WILLIAM, 40),
      day("scotland", "2025-08-03", ROME, 10, "boat"),
      ...italyDays,
    ];
    const found = findMismatches(facts(trips, bunches, { activities: [{ id: "boat", tripId: "scotland", title: "Boat on the Tiber", day: "2025-08-03" }] }), ["scotland"]);
    expect(found.map((s) => [s.key, s.likely?.id])).toEqual([["activity:boat", "italy"]]);
    expect(sayOnTrip(found[0])).toBe("The activity “Boat on the Tiber” (10 photos, August 3, 2025) looks like it is from Italy 2025, not this trip.");
  });

  it("counts a recorded route as a place, and carries it in the count", () => {
    const f = facts(
      [trip("scotland", "2024-08-10", "2024-08-16"), trip("italy", "2025-08-01", "2025-08-06")],
      [...scotlandDays, ...italyDays],
      { tracks: [{ id: "ride", tripId: "scotland", day: "2025-08-03", activityId: null, ...FLORENCE }] },
    );
    const [s] = findMismatches(f, ["scotland"]);
    expect(s).toMatchObject({ key: "day:2025-08-03", items: 0, routes: 1, likely: { id: "italy" } });
  });

  it("is not moved by one stray position", () => {
    expect(weightedMedian([{ v: 1, w: 10 }, { v: 2, w: 10 }, { v: 900, w: 1 }])).toBe(2);
    // A single placed photograph does not place a day.
    const f = facts([trip("scotland", "2024-08-10", "2024-08-16")], [...scotlandDays, { ...day("scotland", "2024-08-16", ROME, 30), located: 1 }]);
    expect(findMismatches(f)).toEqual([]);
  });
});

describe("a batch being put on a trip", () => {
  it("is said to look like another trip's", () => {
    const scotland = trip("scotland", "2024-08-10", "2024-08-16");
    const f = facts([scotland, trip("italy", "2025-08-01", "2025-08-06")], [...scotlandDays, ...italyDays]);
    const found = judgeIncoming(f, scotland, [day("scotland", "2025-08-03", ROME, 34)]);
    expect(found.map((s) => sayIncoming(s, scotland.title))).toEqual(["34 photos from August 3, 2025 look like they are from Italy 2025, not Scotland 2024."]);
    // A day of the trip itself is not.
    expect(judgeIncoming(f, scotland, [day("scotland", "2024-08-13", FORT_WILLIAM, 5)])).toEqual([]);
  });
});
