import { describe, expect, it } from "vitest";
import { planTidyUp } from "./commands";
import { detectSmartSpacing } from "./smart-spacing-handles";

describe("planTidyUp", () => {
  it("aligns a 1D row and equalizes spacing using the rounded average gap", () => {
    const moves = planTidyUp([
      { id: "c", rect: { x: 260, y: 28, width: 40, height: 30 } },
      { id: "a", rect: { x: 20, y: 10, width: 40, height: 30 } },
      { id: "b", rect: { x: 80, y: 16, width: 40, height: 30 } },
    ]);
    // Gaps: (80 - 60 = 20) and (260 - 120 = 140) => avg gap = 80; row y aligns to first item a (y = 10).
    expect(moves).toEqual([
      { id: "a", dx: 0, dy: 0 },
      { id: "b", dx: 60, dy: -6 },
      { id: "c", dx: 0, dy: -18 },
    ]);
  });

  it("aligns a 1D column when vertical span dominates", () => {
    const moves = planTidyUp([
      { id: "a", rect: { x: 10, y: 0, width: 50, height: 20 } },
      { id: "b", rect: { x: 24, y: 40, width: 50, height: 20 } },
      { id: "c", rect: { x: 18, y: 120, width: 50, height: 20 } },
    ]);
    // Gaps: (40 - 20 = 20) and (120 - 60 = 60) => avg gap = 40; col x aligns to first item a (x = 10).
    expect(moves).toEqual([
      { id: "a", dx: 0, dy: 0 },
      { id: "b", dx: -14, dy: 20 },
      { id: "c", dx: -8, dy: 0 },
    ]);
  });

  it("detects and aligns 4+ items into a 2D grid", () => {
    const moves = planTidyUp([
      { id: "r1c1", rect: { x: 10, y: 10, width: 40, height: 30 } },
      { id: "r1c2", rect: { x: 64, y: 14, width: 40, height: 30 } },
      { id: "r2c1", rect: { x: 18, y: 58, width: 40, height: 30 } },
      { id: "r2c2", rect: { x: 78, y: 62, width: 40, height: 30 } },
    ]);
    // H gaps: 14 and 20 => avg 17. Row tops: 10 and 58, rowHeight 30 => V gap 18.
    expect(moves).toEqual([
      { id: "r1c1", dx: 0, dy: 0 },
      { id: "r1c2", dx: 3, dy: -4 },
      { id: "r2c1", dx: -8, dy: 0 },
      { id: "r2c2", dx: -11, dy: -4 },
    ]);
  });
});

describe("detectSmartSpacing", () => {
  it("detects uniform horizontal and vertical selections and builds gap zones", () => {
    const row = detectSmartSpacing(
      [
        { id: "b", rect: { x: 120, y: 20, width: 40, height: 30 } },
        { id: "a", rect: { x: 60, y: 20, width: 40, height: 30 } },
        { id: "c", rect: { x: 180, y: 20, width: 40, height: 30 } },
      ],
      1,
    );
    expect(row?.axis).toBe("x");
    expect(row?.gap).toBe(20);
    expect(row?.orderedIds).toEqual(["a", "b", "c"]);
    expect(row?.zones).toHaveLength(2);
    expect(row?.zones[0]?.rect).toEqual({ x: 100, y: 20, width: 20, height: 30 });

    const col = detectSmartSpacing(
      [
        { id: "a", rect: { x: 10, y: 0, width: 50, height: 20 } },
        { id: "b", rect: { x: 10, y: 36, width: 50, height: 20 } },
        { id: "c", rect: { x: 10, y: 72, width: 50, height: 20 } },
      ],
      1,
    );
    expect(col?.axis).toBe("y");
    expect(col?.gap).toBe(16);
    expect(col?.orderedIds).toEqual(["a", "b", "c"]);
  });

  it("rejects unevenly spaced selections beyond tolerance", () => {
    const uneven = detectSmartSpacing(
      [
        { id: "a", rect: { x: 0, y: 0, width: 40, height: 30 } },
        { id: "b", rect: { x: 50, y: 0, width: 40, height: 30 } },
        { id: "c", rect: { x: 120, y: 0, width: 40, height: 30 } },
      ],
      1,
    );
    expect(uneven).toBeNull();
  });
});
