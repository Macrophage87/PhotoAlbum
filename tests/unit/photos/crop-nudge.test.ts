import { describe, expect, it } from "vitest";
import { nudgeCrop } from "@/components/photos/PhotoEditor";

const close = (c: { x: number; y: number; w: number; h: number }) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Math.round(v * 1000) / 1000]));

/** The crop frame moved by the arrow keys does exactly what dragging it does (#294). */
describe("moving the crop frame without dragging", () => {
  const frame = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };

  it("moves the whole frame, never off the picture", () => {
    expect(close(nudgeCrop(frame, "move", 0.02, 0))).toEqual({ x: 0.12, y: 0.1, w: 0.5, h: 0.5 });
    expect(close(nudgeCrop(frame, "move", 1, 1))).toEqual({ x: 0.5, y: 0.5, w: 0.5, h: 0.5 });
    expect(close(nudgeCrop(frame, "move", -1, 0))).toEqual({ x: 0, y: 0.1, w: 0.5, h: 0.5 });
  });

  it("moves one corner and keeps the opposite one where it was", () => {
    expect(close(nudgeCrop(frame, "nw", 0.1, 0.1))).toEqual({ x: 0.2, y: 0.2, w: 0.4, h: 0.4 });
    expect(close(nudgeCrop(frame, "se", 0.1, -0.1))).toEqual({ x: 0.1, y: 0.1, w: 0.6, h: 0.4 });
  });

  it("never makes the frame smaller than a twentieth of the picture", () => {
    expect(close(nudgeCrop(frame, "se", -1, -1))).toEqual({ x: 0.1, y: 0.1, w: 0.05, h: 0.05 });
  });
});
