import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import robots from "@/app/robots";

/** The headers next.config sends for a path, the last matching rule winning for a key, as Next applies them. */
async function headersFor(path: string): Promise<Map<string, string>> {
  const rules = await nextConfig.headers!();
  const out = new Map<string, string>();
  for (const r of rules) {
    // Enough of Next's path syntax for these rules: `:path*` is any number of segments.
    const source = r.source.startsWith("/((?!") ? r.source : r.source.replace(/\/:path\*/, "(?:/.*)?");
    if (!new RegExp(`^${source}$`).test(path)) continue;
    for (const h of r.headers) out.set(h.key, h.value);
  }
  return out;
}

describe("a secret link's pages and search engines", () => {
  it("are let in by robots.txt, so a crawler that finds a link reads that it must not list it", () => {
    const rules = robots().rules;
    const disallowed = (Array.isArray(rules) ? rules : [rules]).flatMap((r) => (Array.isArray(r.disallow) ? r.disallow : r.disallow ? [r.disallow] : []));
    for (const p of ["/share/", "/invite/", "/note"]) expect(disallowed).not.toContain(p);
    expect(disallowed).toContain("/admin");
  });

  it("are sent noindex as a header, and send no referrer to anybody", async () => {
    for (const path of ["/share/abc", "/share/abc/photos", "/share/a/tok", "/share/c/tok/map"]) {
      const h = await headersFor(path);
      expect(h.get("X-Robots-Tag"), path).toMatch(/noindex/);
      expect(h.get("Referrer-Policy"), path).toBe("no-referrer");
    }
    expect((await headersFor("/invite/tok")).get("X-Robots-Tag")).toMatch(/noindex/);
    expect((await headersFor("/note")).get("X-Robots-Tag")).toMatch(/noindex/);
  });

  it("leaves the rest of the album as it was", async () => {
    const h = await headersFor("/trips/acadia");
    expect(h.get("X-Robots-Tag")).toBeUndefined();
    expect(h.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  });
});
