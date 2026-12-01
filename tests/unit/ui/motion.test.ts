import { afterEach, describe, expect, it, vi } from "vitest";
import { prefersReducedMotion, scrollBehaviour } from "@/lib/motion";

function asking(reduce: boolean) {
  vi.stubGlobal("window", { matchMedia: (q: string) => ({ matches: reduce && q === "(prefers-reduced-motion: reduce)" }) });
}

describe("reduced motion", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is off on the server", () => {
    vi.stubGlobal("window", undefined);
    expect(prefersReducedMotion()).toBe(false);
    expect(scrollBehaviour()).toBe("smooth");
  });
  it("follows the device's setting", () => {
    asking(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(scrollBehaviour()).toBe("auto");
    asking(false);
    expect(scrollBehaviour()).toBe("smooth");
  });
});
