import { afterEach, describe, expect, it, vi } from "vitest";

/** MIN_APP_VERSION as the album reads it, after a fresh start with this setting. */
async function minimumWith(setting: string) {
  vi.resetModules();
  process.env.MIN_APP_VERSION = setting;
  return (await import("@/lib/app-api/app-version")).minAppVersion();
}

describe("the oldest app the album answers", () => {
  const saved = process.env.MIN_APP_VERSION;
  afterEach(() => {
    vi.restoreAllMocks();
    if (saved === undefined) delete process.env.MIN_APP_VERSION;
    else process.env.MIN_APP_VERSION = saved;
  });

  it("is the version code set", async () => {
    expect(await minimumWith("3612345")).toBe(3612345);
    expect(await minimumWith(" 42 ")).toBe(42);
  });

  it("is none when blank or 0", async () => {
    expect(await minimumWith("")).toBeNull();
    expect(await minimumWith("0")).toBeNull();
  });

  it("is none, with a warning in the log, when the value is not a version code, so the album still starts", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const wrong of ["1.2026.1201.2210", "-5", "abc", "1e6"]) {
      warn.mockClear();
      expect(await minimumWith(wrong)).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("MIN_APP_VERSION"));
    }
  });
});
