import { describe, expect, it } from "vitest";
import { appTooOld, appVersionOf, UPDATE_NEEDED_CODE } from "@/lib/app-api/app-version";

const TOKEN = "a".repeat(43);
const call = (headers: Record<string, string>) => new Request("http://album.test/api/v1/me", { headers });

describe("telling a phone its app is too old", () => {
  it("reads the version the app sends, and nothing else", () => {
    expect(appVersionOf(new Headers({ "x-app-version": "42" }))).toBe(42);
    expect(appVersionOf(new Headers({ "x-app-version": " 7 " }))).toBe(7);
    expect(appVersionOf(new Headers({ "x-app-version": "1.2" }))).toBeNull();
    expect(appVersionOf(new Headers({}))).toBeNull();
  });

  it("turns nobody away while no minimum is set", () => {
    expect(appTooOld(call({ authorization: `Bearer ${TOKEN}` }), null)).toBeNull();
  });

  it("answers 426 with the update signal to an app older than the minimum, or one too old to say", async () => {
    const asked: Record<string, string>[] = [{ authorization: `Bearer ${TOKEN}`, "x-app-version": "4" }, { authorization: `Bearer ${TOKEN}` }];
    for (const headers of asked) {
      const r = appTooOld(call(headers), 5)!;
      expect(r.status).toBe(426);
      const body = await r.json();
      expect(body.code).toBe(UPDATE_NEEDED_CODE);
      expect(body.minAppVersion).toBe(5);
      // Older apps show the album's own words, so they must say what to do.
      expect(body.error).toMatch(/Update/);
    }
  });

  it("lets a new enough app through, and never judges the website", () => {
    expect(appTooOld(call({ authorization: `Bearer ${TOKEN}`, "x-app-version": "5" }), 5)).toBeNull();
    expect(appTooOld(call({ authorization: `Bearer ${TOKEN}`, "x-app-version": "9" }), 5)).toBeNull();
    expect(appTooOld(call({ cookie: "session=x" }), 5)).toBeNull();
  });
});
