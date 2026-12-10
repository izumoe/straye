import { describe, expect, it } from "vitest";
import {
  formatRadiusStyles,
  MIN_RADIUS_BOX,
  MIN_RADIUS_INSET,
  radiusFromDrag,
  radiusHandlePositions,
} from "./radius-handles";

describe("radius handles geometry", () => {
  it("hides handles below minimum box size and keeps minimum inset at radius 0", () => {
    const tiny = radiusHandlePositions(
      { cx: 50, cy: 50, width: MIN_RADIUS_BOX - 1, height: 80, angle: 0 },
      39,
      80,
      [0, 0, 0, 0],
      1,
    );
    expect(tiny).toEqual([]);

    const handles = radiusHandlePositions(
      { cx: 100, cy: 100, width: 100, height: 100, angle: 0 },
      100,
      100,
      [0, 0, 0, 0],
      1,
    );
    expect(handles).toHaveLength(4);
    expect(handles[0]).toEqual({ index: 0, x: 50 + MIN_RADIUS_INSET, y: 50 + MIN_RADIUS_INSET });
    expect(handles[1]).toEqual({ index: 1, x: 150 - MIN_RADIUS_INSET, y: 50 + MIN_RADIUS_INSET });
    expect(handles[2]).toEqual({ index: 2, x: 150 - MIN_RADIUS_INSET, y: 150 - MIN_RADIUS_INSET });
    expect(handles[3]).toEqual({ index: 3, x: 50 + MIN_RADIUS_INSET, y: 150 - MIN_RADIUS_INSET });
  });

  it("clamps handle inset at half the minimum dimension and rotates with the quad", () => {
    const handles = radiusHandlePositions(
      { cx: 100, cy: 100, width: 100, height: 60, angle: 90 },
      100,
      60,
      [80, 30, 10, 20],
      1,
    );
    // Max radius = floor(min(100, 60) / 2) = 30.
    // Corner 0 local: (-50 + 30, -30 + 30) = (-20, 0). Rotated 90 deg -> (0, -20) => (100, 80).
    expect(handles[0]?.x).toBeCloseTo(100, 5);
    expect(handles[0]?.y).toBeCloseTo(80, 5);
    // Corner 2 local: (50 - 14, 30 - 14) = (36, 16) because 10 < MIN_RADIUS_INSET (14).
    // Rotated 90 deg -> (-16, 36) => (84, 136).
    expect(handles[2]?.x).toBeCloseTo(84, 5);
    expect(handles[2]?.y).toBeCloseTo(136, 5);
  });

  it("computes 1:1 diagonal drag deltas across unrotated, rotated, and zoomed boxes", () => {
    // TL corner (0): dragging +10,+10 moves inward by (10 + 10) / 2 = +10.
    expect(radiusFromDrag(0, 100, 100, 0, { x: 0, y: 0 }, { x: 10, y: 10 }, 4, 1)).toBe(14);
    // Outward drag clamps at 0.
    expect(radiusFromDrag(0, 100, 100, 0, { x: 0, y: 0 }, { x: -20, y: -20 }, 4, 1)).toBe(0);
    // Clamps at floor(min(100, 60) / 2) = 30.
    expect(radiusFromDrag(0, 100, 60, 0, { x: 0, y: 0 }, { x: 100, y: 100 }, 0, 1)).toBe(30);
    // 2x zoom halves the world delta.
    expect(radiusFromDrag(0, 100, 100, 0, { x: 0, y: 0 }, { x: 20, y: 20 }, 0, 2)).toBe(10);
    // Rotated 90 deg: TL corner's inward (+1,+1) local axis points toward screen (-1,+1).
    expect(radiusFromDrag(90, 100, 100, 0, { x: 0, y: 0 }, { x: -12, y: 12 }, 0, 1)).toBe(12);
  });

  it("formats uniform, zero, and per-corner radii styles cleanly", () => {
    expect(formatRadiusStyles([0, 0, 0, 0])).toEqual({
      borderTopLeftRadius: null,
      borderTopRightRadius: null,
      borderBottomRightRadius: null,
      borderBottomLeftRadius: null,
      borderRadius: null,
    });
    expect(formatRadiusStyles([12, 12, 12, 12])).toEqual({
      borderTopLeftRadius: null,
      borderTopRightRadius: null,
      borderBottomRightRadius: null,
      borderBottomLeftRadius: null,
      borderRadius: 12,
    });
    expect(formatRadiusStyles([12, 0, 8, 4])).toEqual({
      borderTopLeftRadius: null,
      borderTopRightRadius: null,
      borderBottomRightRadius: null,
      borderBottomLeftRadius: null,
      borderRadius: "12px 0px 8px 4px",
    });
  });
});
