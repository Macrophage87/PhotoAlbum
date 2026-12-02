import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resetTestDb } from "../helpers/reset";

const who = vi.hoisted(() => ({ member: false }));
vi.mock("@/lib/auth/viewer", () => ({
  getViewer: async () => (who.member ? { kind: "user", user: { id: "m", email: "m@example.com", name: "M", role: "MEMBER" }, shareTokens: new Map() } : { kind: "anonymous", user: null, shareTokens: new Map() }),
}));
// The shell draws the menu, which is not what is being read here.
vi.mock("@/components/layout/AppShell", () => ({ AppShell: ({ children }: { children: ReactNode }) => children, Container: ({ children }: { children: ReactNode }) => children }));

import { proxy } from "@/proxy";
import PrivacyPage from "@/app/privacy/page";

const page = async () => renderToStaticMarkup(await PrivacyPage());

describe("the privacy page", () => {
  beforeEach(async () => {
    await resetTestDb();
    who.member = false;
  });

  it("opens without signing in, for share-link visitors, note writers and the app stores", async () => {
    const res = proxy(new NextRequest(new URL("/privacy", "http://localhost:3000")));
    expect(res.headers.get("location")).toBeNull();
    const html = await page();
    expect(html).toContain("In short");
  });

  it("leads with the family's questions in plain words, and folds the operator's switches away", async () => {
    const html = await page();
    expect(html.indexOf("Who can see what")).toBeLessThan(html.indexOf("What leaves the album"));
    // Environment variable names appear only inside the collapsed section at the foot.
    const folded = html.indexOf("<details");
    expect(folded).toBeGreaterThan(0);
    for (const name of ["ANNOTATION_ENABLED", "GEOCODER_ENABLED", "NEXT_PUBLIC_TILE_URL", "SMTP_HOST", "VISITOR_STATS_ENABLED"]) {
      const at = html.indexOf(name);
      if (at >= 0) expect(at, name).toBeGreaterThan(folded);
    }
  });

  it("names every way out it promises to: the AI helper's batches, casting, map tiles, address lookup, Amazon", async () => {
    const html = await page();
    for (const words of ["Anthropic", "up to 8", "Google Cast", "Google learns", "map provider", "OpenStreetMap", "Amazon", "kept for 365 days"]) expect(html, words).toContain(words);
    // What visitors are never shown.
    expect(html).toMatch(/heart rate/);
    expect(html).toContain("first and last 200 metres");
  });

  it("tells a visitor nothing live: no switches, no counts", async () => {
    expect(await page()).not.toContain("Switched on");
    expect(await page()).not.toContain("Stored now:");
    who.member = true;
    const html = await page();
    expect(html).toMatch(/Switched (on|off)/);
    expect(html).toContain("Stored now:");
  });
});
