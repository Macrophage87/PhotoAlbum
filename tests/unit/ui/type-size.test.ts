import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/app/globals.css", "utf8");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "generated" ? [] : sources(path);
    return /\.(tsx|ts)$/.test(name) ? [path] : [];
  });
}

describe("the smallest print on the site", () => {
  it("raises the two small sizes: text-xs to 14px and text-sm to the body size", () => {
    expect(css).toMatch(/--text-xs:\s*0\.875rem;/);
    expect(css).toMatch(/--text-sm:\s*1rem;/);
  });

  it("draws medium as bold, since the album's typeface has no medium weight", () => {
    expect(css).toMatch(/--font-weight-medium:\s*700;/);
  });

  it("has no fixed size under 14px that globals.css does not raise to a rem size", () => {
    const small: string[] = [];
    for (const file of sources("src")) {
      for (const m of readFileSync(file, "utf8").matchAll(/text-\[(\d+(?:\.\d+)?)(px|rem)\]/g)) {
        const px = m[2] === "px" ? Number(m[1]) : Number(m[1]) * 16;
        if (px < 14 && !css.includes(`.text-\\[${m[1]}${m[2]}\\]`)) small.push(`${file}: ${m[0]}`);
      }
    }
    expect(small).toEqual([]);
  });
});

describe("motion, focus and print", () => {
  it("stops animation for whoever asked for less motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
  it("draws a solid focus ring in the theme's ring colour for every control", () => {
    expect(css).toMatch(/:focus-visible:not\(\[tabindex="-1"\]\) \{\s*outline: 3px solid/);
  });
  it("prints without the navigation and buttons", () => {
    expect(css).toContain("@media print");
  });
});
