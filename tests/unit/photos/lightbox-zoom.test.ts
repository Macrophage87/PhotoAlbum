import { describe, expect, it } from "vitest";
import { clampOffset, nextZoom, ZOOM_MAX } from "@/components/photos/ZoomableImage";
import { lightboxAnnouncement } from "@/components/photos/Lightbox";

describe("making a photo bigger in the viewer", () => {
  it("goes up and down in steps, never smaller than the photo fits nor past the most it can be", () => {
    expect(nextZoom(1, "out")).toBe(1);
    expect(nextZoom(1, "in")).toBe(1.5);
    expect(nextZoom(1.5, "out")).toBe(1);
    let s = 1;
    for (let i = 0; i < 10; i++) s = nextZoom(s, "in");
    expect(s).toBe(ZOOM_MAX);
    expect(nextZoom(3, "reset")).toBe(1);
  });

  it("is dragged no further than its edges", () => {
    const frame = { w: 400, h: 300 };
    expect(clampOffset({ x: 500, y: -500 }, 2, frame)).toEqual({ x: 200, y: -150 });
    expect(clampOffset({ x: 50, y: 20 }, 1, frame)).toEqual({ x: 0, y: 0 });
  });
});

describe("moving between photos with a screen reader", () => {
  it("says what the new photo shows and where it is in the set", () => {
    expect(lightboxAnnouncement("Grandma at the lake house", 3, 20)).toBe("Grandma at the lake house. 4 of 20.");
    expect(lightboxAnnouncement("One photo", 0, 1)).toBe("One photo");
  });
});
