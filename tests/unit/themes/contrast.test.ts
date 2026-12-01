import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { listThemes } from "@/themes/registry";

/** WCAG contrast ratio between two #rrggbb colors. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const themes = listThemes().map((t) => [t.key, t.palette] as const);
const surfaces = (p: (typeof themes)[number][1]) => [p.bg, p.surface, p.surfaceAlt];

describe("muted text in every theme", () => {
  // Muted chips and notes sit on surface-alt, the palest surface after the page: 4.5:1 is the floor for small text.
  it.each(themes)("is readable on every surface in %s", (_key, p) => {
    for (const bg of surfaces(p)) expect(contrast(p.textMuted, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it("matches the default theme in the stylesheet pages outside a trip use", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    const p = listThemes().find((t) => t.key === "default")!.palette;
    expect(css).toContain(`--th-text-muted: ${p.textMuted};`);
    expect(css).toContain(`--th-control-border: ${p.controlBorder};`);
    expect(css).toContain(`--th-ring: ${p.ring};`);
    expect(css).toContain(`--th-primary: ${p.primary};`);
  });
});

// The thresholds of WCAG 2.2 AA, checked on the page, a card and the tinted box of every theme, so a new or retuned
// theme cannot bring back a field nobody can see or a focus ring nobody can find.
describe("controls, links and focus in every theme", () => {
  it.each(themes)("%s: body text is 7:1 or better", (_key, p) => {
    for (const bg of surfaces(p)) expect(contrast(p.text, bg)).toBeGreaterThanOrEqual(7);
  });
  it.each(themes)("%s: the edge of a field or outlined button is 3:1 or better", (_key, p) => {
    for (const bg of surfaces(p)) expect(contrast(p.controlBorder, bg)).toBeGreaterThanOrEqual(3);
  });
  it.each(themes)("%s: the focus ring is 3:1 or better", (_key, p) => {
    for (const bg of surfaces(p)) expect(contrast(p.ring, bg)).toBeGreaterThanOrEqual(3);
  });
  it.each(themes)("%s: links and text buttons in the theme colour are 4.5:1 or better", (_key, p) => {
    for (const bg of surfaces(p)) expect(contrast(p.primary, bg)).toBeGreaterThanOrEqual(4.5);
  });
  it.each(themes)("%s: the label on a primary button is 4.5:1 or better", (_key, p) => {
    expect(contrast(p.primaryFg, p.primary)).toBeGreaterThanOrEqual(4.5);
  });
  it("draws error text in a red that is 4.5:1 or better on every theme's tinted box", () => {
    // Tailwind's red-700 and rose-700, which globals.css also puts in place of the 600s.
    for (const [, p] of themes) {
      for (const bg of surfaces(p)) {
        expect(contrast("#b91c1c", bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast("#be123c", bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
