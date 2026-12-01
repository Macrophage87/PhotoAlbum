import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MapOnRequest } from "@/components/map/MapOnRequest";

describe("the little map beside a photograph", () => {
  it("is drawn at once for a member", () => {
    const html = renderToStaticMarkup(createElement(MapOnRequest, { lat: 44.3, lng: -68.2, height: 150, member: true }));
    expect(html).toContain("tile.openstreetmap.org");
  });

  it("fetches nothing from the tile provider for anybody else until they ask", () => {
    const html = renderToStaticMarkup(createElement(MapOnRequest, { lat: 44.3, lng: -68.2, height: 150, member: false }));
    expect(html).not.toContain("<img");
    expect(html).not.toContain("openstreetmap");
    expect(html).toContain("Show on a map");
  });
});
