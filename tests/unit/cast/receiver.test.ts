import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { receiverScript } from "@/lib/cast/receiver-page";

/**
 * The television's page, run against a pretend television: what it says back to the phones, and what it fetches.
 * Nothing here has run on a real Chromecast, so these hold the page to the promises the phone app relies on.
 */
type Fake = {
  style: Record<string, unknown>;
  textContent: string;
  attrs: Record<string, string>;
  src: string;
  paused: boolean;
  ended: boolean;
  parentNode: { replaceChild: (a: Fake, b: Fake) => void } | null;
  on: Record<string, Array<() => void>>;
  onload?: () => void;
  onerror?: () => void;
  getAttribute: (name: string) => string | null;
  [k: string]: unknown;
};

function fake(): Fake {
  const el: Fake = {
    style: {},
    textContent: "",
    attrs: {},
    paused: true,
    ended: false,
    parentNode: { replaceChild() {} },
    on: {},
    get src() { return this.attrs.src ?? ""; },
    set src(v: string) { this.attrs.src = v; },
    getAttribute(name: string) { return this.attrs[name] ?? null; },
    removeAttribute(name: string) { delete this.attrs[name]; },
    addEventListener(type: string, f: () => void) { (this.on[type] ??= []).push(f); },
    appendChild() {},
    removeChild() {},
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; this.on.pause?.forEach((f) => f()); },
    load() {},
    offsetWidth: 0,
  };
  return el;
}

function tv(now = Date.now()) {
  const els: Record<string, Fake> = {};
  const images: Fake[] = [];
  const said: Array<Record<string, unknown>> = [];
  const events: Record<string, (e: unknown) => void> = {};
  let listener: (e: unknown) => void = () => undefined;
  let senders = 1;
  let stopped = 0;
  const ctx = {
    sendCustomMessage: (_ns: string, _to: unknown, m: Record<string, unknown>) => void said.push(m),
    addCustomMessageListener: (_: string, f: typeof listener) => (listener = f),
    addEventListener: (type: string, f: (e: unknown) => void) => (events[type] = f),
    getSenders: () => Array.from({ length: senders }),
    start() {},
    stop() { stopped++; },
  };
  const EventType = { SENDER_CONNECTED: "connected", SENDER_DISCONNECTED: "disconnected", STANDBY_CHANGED: "standby", VISIBILITY_CHANGED: "visibility" };
  const cast = { framework: { CastReceiverContext: { getInstance: () => ctx }, CastReceiverOptions: function () {}, system: { EventType, MessageType: { JSON: "json" } } } };
  const g = globalThis as Record<string, unknown>;
  g.window = { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1 };
  g.Image = function () { const el = fake(); images.push(el); return el; };
  vi.setSystemTime(now);
  new Function("cast", "document", receiverScript())(cast, { getElementById: (id: string) => (els[id] ??= fake()), createElement: () => fake() });
  return {
    els,
    images,
    said,
    get stopped() { return stopped; },
    send: (data: Record<string, unknown>, senderId = "phone-1") => listener({ senderId, data }),
    event: (type: string, e: Record<string, unknown>) => events[type]?.(e),
    setSenders: (n: number) => (senders = n),
    last: (type: string) => [...said].reverse().find((m) => m.type === type)!,
  };
}

const link = (id: string, until: number) => `/api/photos/${id}/preview?v=1&cast=${until}.${"A".repeat(43)}`;
const song = (id: string, until: number) => `/api/music/${id}?cast=${until}.${"A".repeat(43)}`;

describe("the television's page", () => {
  const g = globalThis as Record<string, unknown>;
  const before = [g.window, g.Image];
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    [g.window, g.Image] = before;
  });

  it("never gives the same answer twice, and echoes the number the phone put on its question", () => {
    const t = tv();
    t.send({ type: "hello", seq: 7 });
    const first = t.last("state");
    t.send({ type: "hello", seq: 8 });
    const second = t.last("state");
    expect(first.seq).toBe(7);
    expect(second.seq).toBe(8);
    expect(second.n).toBeGreaterThan(first.n as number);
    // An older app sends no number: the answer is still told apart from the last.
    t.send({ type: "hello" });
    expect(t.last("state").n).toBeGreaterThan(second.n as number);
  });

  it("answers a photo asked for again at once, without fetching it or fading it in again", () => {
    const t = tv();
    const url = link("p1", Date.now() + 3_600_000);
    t.send({ type: "photo", id: "p1", url, seq: 1 });
    expect(t.images).toHaveLength(1);
    t.images[0]!.onload!();
    vi.runOnlyPendingTimers();
    expect(t.last("state")).toMatchObject({ id: "p1", shown: "p1", failed: null });
    t.send({ type: "photo", id: "p1", url, lat: 41.9, lng: -70.0, seq: 2 });
    expect(t.images).toHaveLength(1);
    expect(t.last("state")).toMatchObject({ id: "p1", shown: "p1", seq: 2 });
  });

  it("still shows a picture that came after a newer one was asked for, while the newer one is on its way", () => {
    const t = tv();
    const until = Date.now() + 3_600_000;
    t.send({ type: "photo", id: "p1", url: link("p1", until) });
    t.send({ type: "photo", id: "p2", url: link("p2", until) });
    t.images[0]!.onload!();
    vi.runOnlyPendingTimers();
    expect(t.last("state")).toMatchObject({ id: "p2", shown: "p1" });
    t.images[1]!.onload!();
    vi.runOnlyPendingTimers();
    expect(t.last("state")).toMatchObject({ id: "p2", shown: "p2" });
  });

  it("asks the phone for a fresh address when a photo's has run out", () => {
    const t = tv();
    t.send({ type: "photo", id: "p1", url: link("p1", Date.now() - 1000) });
    t.images[0]!.onerror!();
    expect(t.last("stale")).toMatchObject({ what: "photo", id: "p1" });
    expect(t.last("state")).toMatchObject({ failed: "p1" });
  });

  it("stops the music after one round of songs that will not come, and asks for fresh addresses", () => {
    const t = tv();
    const audio = t.els.music!;
    t.send({ type: "music", songs: [song("s1", Date.now() + 3_600_000), song("s2", Date.now() + 3_600_000)] });
    audio.on.error!.forEach((f) => f());
    vi.advanceTimersByTime(1600);
    audio.on.error!.forEach((f) => f());
    expect(t.last("stale")).toMatchObject({ what: "music" });
    expect(audio.getAttribute("src")).toBeNull();
    // Nothing more is fetched, however long it is left.
    const src = audio.attrs.src;
    vi.advanceTimersByTime(60_000);
    expect(audio.attrs.src).toBe(src);
  });

  it("asks at once when a song's address has run out, and starts a fresh list where it is told", () => {
    const t = tv();
    const audio = t.els.music!;
    t.send({ type: "music", songs: [song("s1", Date.now() - 1), song("s2", Date.now() - 1), song("s3", Date.now() - 1)] });
    audio.on.error!.forEach((f) => f());
    expect(t.last("stale")).toMatchObject({ what: "music", index: 0 });
    const fresh = [song("s1", Date.now() + 3_600_000), song("s2", Date.now() + 3_600_000), song("s3", Date.now() + 3_600_000)];
    t.send({ type: "music", songs: fresh, start: 2 });
    expect(audio.attrs.src).toBe(fresh[2]);
  });

  it("carries on with the song that is playing when the same songs come with fresh addresses", () => {
    const t = tv();
    const audio = t.els.music!;
    const old = [song("s1", Date.now() + 600_000), song("s2", Date.now() + 600_000)];
    t.send({ type: "music", songs: old });
    t.send({ type: "musicNext" });
    expect(audio.attrs.src).toBe(old[1]);
    const fresh = [song("s1", Date.now() + 3_600_000), song("s2", Date.now() + 3_600_000)];
    t.send({ type: "music", songs: fresh, start: 1, keep: true });
    expect(audio.attrs.src).toBe(old[1]);
    audio.on.ended!.forEach((f) => f());
    expect(audio.attrs.src).toBe(fresh[0]);
  });

  it("keeps the slideshow playing for a minute after the phone moving it on drops out", () => {
    const t = tv();
    t.send({ type: "playing", on: true, seconds: 10, from: "me" }, "phone-1");
    t.setSenders(0);
    t.event("disconnected", { type: "disconnected", senderId: "phone-1" });
    expect(t.last("state")).toMatchObject({ playing: true, driver: "me" });
    // Back within the minute, and saying it is playing: it carries on.
    t.setSenders(1);
    t.send({ type: "playing", on: true, seconds: 10, from: "me" }, "phone-2");
    vi.advanceTimersByTime(61_000);
    expect(t.last("state")).toMatchObject({ playing: true, driver: "me" });
    // Gone for good: after the minute, nobody is moving it on.
    t.setSenders(0);
    t.event("disconnected", { type: "disconnected", senderId: "phone-2" });
    vi.advanceTimersByTime(61_000);
    expect(t.last("state")).toMatchObject({ playing: false, driver: null });
  });

  it("brings the music back when a clip will not play", () => {
    const t = tv();
    const audio = t.els.music!;
    const clip = t.els.clip!;
    t.send({ type: "music", songs: [song("s1", Date.now() + 3_600_000)] });
    expect(audio.paused).toBe(false);
    t.send({ type: "photo", id: "v1", url: link("v1", Date.now() + 3_600_000), video: `/api/photos/v1/video?v=1&cast=${Date.now() + 3_600_000}.${"A".repeat(43)}` });
    t.images[0]!.onload!();
    vi.runOnlyPendingTimers();
    expect(audio.paused).toBe(true);
    clip.on.error!.forEach((f) => f());
    expect(clip.getAttribute("src")).toBeNull();
    expect(audio.paused).toBe(false);
    expect(t.last("clipEnded")).toMatchObject({ id: "v1" });
  });

  it("pauses the music and closes itself when the television is switched off", () => {
    const t = tv();
    const audio = t.els.music!;
    t.send({ type: "music", songs: [song("s1", Date.now() + 3_600_000)] });
    t.event("standby", { isStandby: true });
    expect(audio.paused).toBe(true);
    expect(t.last("state")).toMatchObject({ away: true });
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    expect(t.stopped).toBeGreaterThan(0);
  });

  it("does not close when the television comes back in time", () => {
    const t = tv();
    t.event("visibility", { isVisible: false });
    t.event("visibility", { isVisible: true });
    expect(t.last("state")).toMatchObject({ away: false });
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(t.stopped).toBe(0);
  });

  describe("a map on the whole screen", () => {
    const mapLink = (until: number) => `/api/cast/map?u=user1&of=trip&slug=maine&cast=${until}.${"A".repeat(43)}`;
    const answer = { lines: [{ colour: "#ff0000", points: [[-70, 44], [-69.9, 44.1]] }], pins: [[-70, 44]], groups: [{ at: [-69, 45], n: 12 }], bounds: [-70, 44, -69, 45] };
    const before = (globalThis as Record<string, unknown>).fetch;
    afterEach(() => void ((globalThis as Record<string, unknown>).fetch = before));
    const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

    it("tells every phone it can show a map, so an older page is never asked to", () => {
      const t = tv();
      t.send({ type: "hello" });
      expect(t.last("state")).toMatchObject({ can: ["map"], map: "off" });
    });

    it("fetches the map from its signed address only, says when it is up, and goes back to the photos when asked", async () => {
      const fetch = vi.fn(async () => ({ ok: true, json: async () => answer }));
      (globalThis as Record<string, unknown>).fetch = fetch;
      const t = tv();
      const data = mapLink(Date.now() + 3_600_000);
      t.send({ type: "map", data, title: "Maine", lat: 44, lng: -70, zoom: 9, seq: 4 });
      expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/cast\/map\?/), { credentials: "omit" });
      expect(t.last("state")).toMatchObject({ map: "loading", seq: 4 });
      await flush();
      expect(t.last("state")).toMatchObject({ map: "on", seq: 4 });
      expect(t.els.bigmap!.style.display).toBe("block");
      expect(t.els["bigmap-title"]!.textContent).toBe("Maine");
      // Following the phone is not answered, and draws without fetching the map again.
      const told = t.said.length;
      t.send({ type: "mapView", lat: 44.2, lng: -70.1, zoom: 10.5 });
      vi.advanceTimersByTime(50);
      expect(t.said.length).toBe(told);
      expect(fetch).toHaveBeenCalledTimes(1);
      // The same map again (the phone came back to it) is not fetched again.
      t.send({ type: "map", data, seq: 5 });
      expect(t.last("state")).toMatchObject({ map: "on", seq: 5 });
      t.send({ type: "mapOff", seq: 6 });
      expect(t.last("state")).toMatchObject({ map: "off", seq: 6 });
      expect(t.els.bigmap!.style.display).toBe("none");
    });

    it("puts the map away when a photo is asked for, as when a pin is tapped", async () => {
      (globalThis as Record<string, unknown>).fetch = vi.fn(async () => ({ ok: true, json: async () => answer }));
      const t = tv();
      t.send({ type: "map", data: mapLink(Date.now() + 3_600_000) });
      await flush();
      t.send({ type: "photo", id: "p1", url: link("p1", Date.now() + 3_600_000) });
      expect(t.last("state")).toMatchObject({ map: "off", id: "p1" });
    });

    it("stops a slideshow another phone is playing, so its next photo does not take the map off", () => {
      (globalThis as Record<string, unknown>).fetch = vi.fn(async () => ({ ok: true, json: async () => answer }));
      const t = tv();
      t.send({ type: "playing", on: true, seconds: 10, from: "Ann" }, "phone-a");
      expect(t.last("state")).toMatchObject({ playing: true, driver: "Ann" });
      t.send({ type: "map", data: mapLink(Date.now() + 3_600_000), seq: 1 }, "phone-b");
      expect(t.last("state")).toMatchObject({ playing: false, driver: null, map: "loading" });
    });

    it("says back the number the phone that asked for the map put on it, whatever another phone asks meanwhile", async () => {
      (globalThis as Record<string, unknown>).fetch = vi.fn(async () => ({ ok: true, json: async () => answer }));
      const t = tv();
      t.send({ type: "map", data: mapLink(Date.now() + 3_600_000), seq: 9 }, "phone-b");
      // Another phone, counting from 0, asks something while the map is on its way.
      t.send({ type: "hello", seq: 2 }, "phone-a");
      await flush();
      expect(t.last("state")).toMatchObject({ map: "on", mapSeq: 9, seq: 2 });
    });

    it("does not start a clip under the map when its photo lands after the map went up", () => {
      (globalThis as Record<string, unknown>).fetch = vi.fn(async () => ({ ok: true, json: async () => answer }));
      const t = tv();
      const audio = t.els.music!;
      const clip = t.els.clip!;
      t.send({ type: "music", songs: [song("s1", Date.now() + 3_600_000)] });
      t.send({ type: "photo", id: "v1", url: link("v1", Date.now() + 3_600_000), video: `/api/photos/v1/video?v=1&cast=${Date.now() + 3_600_000}.${"A".repeat(43)}` });
      t.send({ type: "map", data: mapLink(Date.now() + 3_600_000) });
      t.images[0]!.onload!();
      vi.runOnlyPendingTimers();
      expect(clip.getAttribute("src")).toBeNull();
      expect(audio.paused).toBe(false);
    });

    it("will not fetch anything but a map address, whoever asks", () => {
      const fetch = vi.fn();
      (globalThis as Record<string, unknown>).fetch = fetch;
      const t = tv();
      t.send({ type: "map", data: "https://elsewhere.example/steal" });
      t.send({ type: "map", data: "/api/admin/users" });
      expect(fetch).not.toHaveBeenCalled();
      expect(t.last("state")).toMatchObject({ map: "failed" });
    });

    it("asks the phone for a fresh address when the map's has run out", async () => {
      (globalThis as Record<string, unknown>).fetch = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }));
      const t = tv();
      t.send({ type: "map", data: mapLink(Date.now() - 1000) });
      await flush();
      expect(t.last("stale")).toMatchObject({ what: "map" });
      expect(t.last("state")).toMatchObject({ map: "failed" });
    });
  });

  it("closes after two hours with nothing asked of it and nothing playing", () => {
    const t = tv();
    t.send({ type: "hello" });
    vi.advanceTimersByTime(2 * 60 * 60 * 1000 + 1);
    expect(t.stopped).toBeGreaterThan(0);
  });
});
