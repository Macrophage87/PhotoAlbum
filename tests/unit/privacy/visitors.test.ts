import { describe, expect, it } from "vitest";
import { haversine } from "@/lib/geo/haversine";
import { insidePrivatePlace, lineForVisitors, placeForVisitors, pointsForVisitors, statsForVisitors, trackForViewer, TRACK_END_TRIM_M, visitorKeeps } from "@/lib/privacy/visitors";
import { parseRadius, parseWhere } from "@/lib/privacy/manage";

/** A straight walk north from the front door: one point every 50 metres or so for `n` points. */
const walk = (n: number, lat0 = 44.3, lng0 = -68.2): [number, number][] => Array.from({ length: n }, (_, i) => [lat0 + i * 0.00045, lng0]);
const home = { lat: 44.3, lng: -68.2 };

describe("what a visitor is sent of a track", () => {
  it("drops the first and last stretch of every track, with no private place set", () => {
    const line = walk(41); // about two kilometres
    const sent = lineForVisitors(line, []);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.length).toBeLessThan(line.length);
    for (const [lat, lng] of sent) {
      expect(haversine(lat, lng, line[0][0], line[0][1])).toBeGreaterThanOrEqual(TRACK_END_TRIM_M);
      expect(haversine(lat, lng, line[40][0], line[40][1])).toBeGreaterThanOrEqual(TRACK_END_TRIM_M);
    }
  });

  it("drops a loop's return past the door, not just its two ends", () => {
    // Out a kilometre and back the same way: every point near home is gone, however far along the way it is.
    const out = walk(21);
    const loop = [...out, ...out.slice(0, -1).reverse()];
    for (const [lat, lng] of lineForVisitors(loop, [])) expect(haversine(lat, lng, home.lat, home.lng)).toBeGreaterThanOrEqual(TRACK_END_TRIM_M);
  });

  it("sends nothing of a short stroll that never left the end zones", () => {
    expect(lineForVisitors(walk(6), [])).toEqual([]);
    expect(visitorKeeps([], [], [])).toEqual([]);
  });

  it("cuts out everything inside a private place, wherever on the track it is", () => {
    const line = walk(81); // four kilometres north
    const place = { lat: line[40][0], lng: line[40][1], radiusM: 500 };
    const sent = lineForVisitors(line, [place]);
    expect(sent.some(([lat, lng]) => insidePrivatePlace(lat, lng, [place]))).toBe(false);
    // Either side of it is still there.
    expect(sent.some(([lat]) => lat < place.lat)).toBe(true);
    expect(sent.some(([lat]) => lat > place.lat)).toBe(true);
  });

  it("sends a visitor no heart rate, cadence or power, and keeps the other columns lined up", () => {
    const line = walk(41);
    const col = { t: line.map((_, i) => i * 10), lat: line.map((p) => p[0]), lng: line.map((p) => p[1]), ele: line.map((_, i) => 10 + i), hr: line.map(() => 173), cad: line.map(() => 80), pwr: line.map(() => 200), dist: line.map((_, i) => i * 50) };
    const sent = pointsForVisitors(col, []);
    expect(sent).not.toHaveProperty("hr");
    expect(sent).not.toHaveProperty("cad");
    expect(sent).not.toHaveProperty("pwr");
    expect(JSON.stringify(sent)).not.toContain("173");
    expect(sent.t.length).toBe(sent.lat.length);
    expect(sent.ele!.length).toBe(sent.lat.length);
    expect(sent.dist!.length).toBe(sent.lat.length);
    expect(sent.lat.length).toBe(lineForVisitors(line, []).length);
  });

  it("blanks the health figures of a summary and keeps the outing's", () => {
    const stats = { distanceM: 5000, movingTimeS: 3600, avgHr: 140, maxHr: 170, avgCadence: 80, maxCadence: 95, avgPower: 180, maxPower: 400, normalizedPower: 200, calories: 600, avgSpeedMs: 1.4 };
    expect(statsForVisitors(stats)).toEqual({ distanceM: 5000, movingTimeS: 3600, avgSpeedMs: 1.4, avgHr: null, maxHr: null, avgCadence: null, maxCadence: null, avgPower: null, maxPower: null, normalizedPower: null, calories: null });
  });

  it("hands a member's track back untouched", () => {
    const track = { id: "t", simplified: walk(5), stats: { distanceM: 1, avgHr: 150 } };
    expect(trackForViewer(track, true, [])).toBe(track);
    const visitor = trackForViewer(track, false, [])!;
    expect(visitor.stats).toMatchObject({ avgHr: null });
    expect(visitor.simplified).toEqual([]);
  });
});

describe("what a visitor is told of a photograph's place", () => {
  const place = { lat: 44.3, lng: -68.2, radiusM: 500 };
  it("withholds the spot and the place name inside a private place", () => {
    expect(placeForVisitors({ id: "p", lat: 44.301, lng: -68.2, placeName: "12 Elm Street" }, [place])).toEqual({ id: "p", lat: null, lng: null, placeName: null });
  });
  it("leaves everywhere else alone", () => {
    const far = { id: "p", lat: 44.4, lng: -68.2, placeName: "Bar Harbor" };
    expect(placeForVisitors(far, [place])).toBe(far);
  });
});

describe("the Admin page's private place form", () => {
  it("reads the two numbers from a pin or a map link", () => {
    expect(parseWhere("44.30123, -68.20456")).toEqual({ lat: 44.30123, lng: -68.20456 });
    expect(parseWhere("44.3 -68.2")).toEqual({ lat: 44.3, lng: -68.2 });
    expect(parseWhere("https://www.google.com/maps/@44.3,-68.2,15z")).toEqual({ lat: 44.3, lng: -68.2 });
    expect(parseWhere("https://www.openstreetmap.org/#map=15/44.3/-68.2")).toEqual({ lat: 44.3, lng: -68.2 });
    expect(parseWhere("12 Elm Street, Springfield")).toBeNull();
    expect(parseWhere("95, 10")).toBeNull();
  });
  it("keeps the radius to what the form offers", () => {
    expect(parseRadius("500")).toBe(500);
    expect(parseRadius("")).toBe(500);
    expect(parseRadius("5")).toBe(100);
    expect(parseRadius("999999")).toBe(5000);
  });
});
