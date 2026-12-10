import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CanvasDoc } from "./doc";
import {
  arcToCubics,
  attachToSubPath,
  bendSegment,
  clearHandle,
  continueSubPath,
  cubicPoint,
  cutAtAnchor,
  cutSegment,
  insertAnchor,
  isSmooth,
  joinSubPaths,
  moveAnchor,
  moveHandle,
  nearestOnPath,
  parsePath,
  pathBounds,
  removeAnchors,
  reverseSubPath,
  segments,
  serializePath,
  splitSegment,
  toggleSmooth,
} from "./path";
import {
  drawnBounds,
  isRefittable,
  parseTransform,
  refitSvg,
  setSvgPathAttrs,
  setSvgPathD,
  splitSvgToPaths,
  svgPaths,
  svgViewBox,
  viewBoxFit,
} from "./svg-markup";

const close = (a: number, b: number, digits = 3) => expect(a).toBeCloseTo(b, digits);

describe("parsing path data", () => {
  it("reads absolute and relative lines, and closes onto the first point", () => {
    const [square] = parsePath("M0 0 L10 0 l0 10 H0 Z");
    expect(square?.closed).toBe(true);
    expect(square?.anchors.map((a) => [a.x, a.y])).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    expect(serializePath(parsePath("M0 0 L10 0 l0 10 H0 Z"))).toBe("M0 0 L10 0 L10 10 L0 10 Z");
  });

  it("merges an explicit closing point into the first anchor, keeping its control point", () => {
    const [path] = parsePath("M0 0 C5 -5 10 -5 10 0 C10 5 5 10 0 0 Z");
    expect(path?.anchors).toHaveLength(2);
    expect(path?.anchors[0]?.in).toEqual({ x: 5, y: 10 });
    expect(serializePath(parsePath("M0 0 C5 -5 10 -5 10 0 C10 5 5 10 0 0 Z"))).toBe(
      "M0 0 C5 -5 10 -5 10 0 C10 5 5 10 0 0 Z",
    );
  });

  it("reads implicit line-tos after a move, and compact numbers", () => {
    const [path] = parsePath("m1.5.5 2-1-.5.25");
    expect(path?.anchors.map((a) => [a.x, a.y])).toEqual([
      [1.5, 0.5],
      [3.5, -0.5],
      [3, -0.25],
    ]);
  });

  it("mirrors the previous control point for S and T", () => {
    const [path] = parsePath("M0 0 C0 10 10 10 10 0 S20 -10 20 0");
    expect(path?.anchors[1]?.out).toEqual({ x: 10, y: -10 });
    const [quad] = parsePath("M0 0 Q5 10 10 0 T20 0");
    // The reflected quadratic control point is (15, -10), so the cubic's first control is 2/3 of the way there.
    close(quad?.anchors[1]?.out?.x ?? 0, 10 + (2 / 3) * 5);
    close(quad?.anchors[1]?.out?.y ?? 0, (2 / 3) * -10);
  });

  it("turns arcs into cubics that stay on the circle", () => {
    const [path] = parsePath("M0 10 A10 10 0 0 1 20 10");
    const [s] = segments(path ?? { anchors: [], closed: false });
    expect(path?.anchors.at(-1)).toMatchObject({ x: 20, y: 10 });
    // Every point of a half circle through (0,10) and (20,10), centred on (10,10), is 10 away from the centre.
    for (const seg of segments(path ?? { anchors: [], closed: false })) {
      for (const t of [0.25, 0.5, 0.75]) {
        const p = cubicPoint(seg, t);
        close(Math.hypot(p.x - 10, p.y - 10), 10, 2);
      }
    }
    expect(s).toBeDefined();
  });

  it("splits arc flags written without spaces", () => {
    const [path] = parsePath("M0 0a5 5 0 1110 0");
    expect(path?.anchors.at(-1)).toMatchObject({ x: 10, y: 0 });
  });

  it("gives up gracefully on broken data", () => {
    expect(parsePath("M0 0 L10")).toEqual([{ anchors: [{ x: 0, y: 0 }], closed: false }]);
    expect(parsePath("")).toEqual([]);
  });

  it("an arc with a zero radius is a straight line", () => {
    expect(arcToCubics({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, 5, 0, false, true)).toHaveLength(1);
  });
});

describe("geometry", () => {
  it("measures exact bounds, not the control polygon", () => {
    // A symmetric arch from (0,0) to (100,0) whose control points reach y = -100: the curve peaks at y = -75.
    const bounds = pathBounds(parsePath("M0 0 C0 -100 100 -100 100 0"));
    expect(bounds).toMatchObject({ x: 0, width: 100 });
    close(bounds?.y ?? 0, -75);
    close(bounds?.height ?? 0, 75);
  });

  it("splits a cubic without changing its shape", () => {
    const [s] = segments(parsePath("M0 0 C0 -100 100 -100 100 0")[0] ?? { anchors: [], closed: false });
    if (!s) throw new Error("no segment");
    const [left, right] = splitSegment(s, 0.3);
    const a = cubicPoint(s, 0.15);
    const b = cubicPoint(left, 0.5);
    close(a.x, b.x);
    close(a.y, b.y);
    const c = cubicPoint(s, 0.65);
    const d = cubicPoint(right, 0.5);
    close(c.x, d.x);
    close(c.y, d.y);
  });

  it("finds the nearest point on a path", () => {
    const hit = nearestOnPath(parsePath("M0 0 L100 0 L100 100"), { x: 40, y: 6 });
    expect(hit).toMatchObject({ path: 0, segment: 0 });
    close(hit?.t ?? 0, 0.4);
    close(hit?.distance ?? 0, 6);
  });
});

describe("editing", () => {
  it("inserts a point on a curve without changing its shape", () => {
    const paths = parsePath("M0 0 C0 -100 100 -100 100 0");
    const before = segments(paths[0] ?? { anchors: [], closed: false })[0];
    const next = insertAnchor(paths, 0, 0, 0.5);
    expect(next[0]?.anchors).toHaveLength(3);
    const [left] = segments(next[0] ?? { anchors: [], closed: false });
    if (!before || !left) throw new Error("no segment");
    const p = cubicPoint(before, 0.25);
    const q = cubicPoint(left, 0.5);
    close(p.x, q.x);
    close(p.y, q.y);
    // The input is left alone.
    expect(paths[0]?.anchors).toHaveLength(2);
  });

  it("inserts on a line, and on a closed path's closing segment", () => {
    const line = insertAnchor(parsePath("M0 0 L10 0"), 0, 0, 0.5);
    expect(serializePath(line)).toBe("M0 0 L5 0 L10 0");
    const triangle = insertAnchor(parsePath("M0 0 L10 0 L10 10 Z"), 0, 2, 0.5);
    expect(serializePath(triangle)).toBe("M0 0 L10 0 L10 10 L5 5 Z");
  });

  it("removes points, dropping a subpath that no longer has two", () => {
    const paths = parsePath("M0 0 L10 0 L10 10 Z M50 50 L60 60");
    const next = removeAnchors(paths, [
      { path: 0, anchor: 1 },
      { path: 1, anchor: 0 },
    ]);
    expect(serializePath(next)).toBe("M0 0 L10 10");
  });

  it("moves a point with its control points", () => {
    const next = moveAnchor(parsePath("M0 0 C0 10 10 10 10 0"), 0, 1, { x: 20, y: 5 });
    expect(serializePath(next)).toBe("M0 0 C0 10 20 15 20 5");
  });

  it("keeps smooth points smooth while a control point moves, unless told not to", () => {
    const paths = parsePath("M0 0 C0 -10 5 -10 10 0 C10 10 20 10 20 0");
    const anchor = paths[0]?.anchors[1];
    expect(anchor && isSmooth(anchor)).toBe(false);
    const smooth = toggleSmooth(toggleSmooth(paths, 0, 1), 0, 1);
    expect(smooth[0]?.anchors[1] && isSmooth(smooth[0].anchors[1])).toBe(true);
    const moved = moveHandle(smooth, 0, 1, "out", { x: 10, y: 20 });
    expect(moved[0]?.anchors[1] && isSmooth(moved[0].anchors[1])).toBe(true);
    const broken = moveHandle(smooth, 0, 1, "out", { x: 15, y: 5 }, "none");
    expect(broken[0]?.anchors[1] && isSmooth(broken[0].anchors[1])).toBe(false);
  });

  it("pulls out mirrored control points like the pen does", () => {
    const next = moveHandle(parsePath("M0 0 L10 0"), 0, 1, "out", { x: 15, y: 5 }, "full");
    expect(next[0]?.anchors[1]).toMatchObject({ in: { x: 5, y: -5 }, out: { x: 15, y: 5 } });
  });

  it("toggles a corner to smooth along its neighbours, and back", () => {
    const smooth = toggleSmooth(parsePath("M0 0 L10 10 L20 0"), 0, 1);
    const anchor = smooth[0]?.anchors[1];
    expect(anchor?.in?.y).toBeCloseTo(10);
    expect(anchor && isSmooth(anchor)).toBe(true);
    expect(serializePath(toggleSmooth(smooth, 0, 1))).toBe("M0 0 L10 10 L20 0");
  });
});

describe("SVG markup", () => {
  const markup =
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><path d="M0 0 L10 10" stroke="red"/><g transform="translate(5 5)"><path d="M0 0"/></g></svg>';

  it("lists paths and whether they are transformed", () => {
    const list = svgPaths(markup);
    expect(list.map((path) => [path.d, path.transformed])).toEqual([
      ["M0 0 L10 10", false],
      ["M0 0", true],
    ]);
    expect(isRefittable(markup)).toBe(false);
    expect(svgViewBox(markup)).toEqual({ x: 0, y: 0, width: 10, height: 10 });
  });

  it("replaces one path's data and nothing else", () => {
    const next = setSvgPathD(markup, 0, "M1 1 L2 2");
    expect(next).toBe(markup.replace('d="M0 0 L10 10"', 'd="M1 1 L2 2"'));
  });

  it("sets and removes a path's paint attributes", () => {
    const next = setSvgPathAttrs(markup, 0, { stroke: "#00F", fill: "#FFF", "stroke-width": null });
    expect(svgPaths(next)[0]?.attrs).toMatchObject({ stroke: "#00F", fill: "#FFF" });
    expect(setSvgPathAttrs(next, 0, { stroke: null })).not.toContain('stroke="#00F"');
  });

  it("refits a simple SVG to its paths", () => {
    const simple = '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 3 L12 23"/></svg>';
    const fitted = refitSvg(simple);
    expect(fitted?.bounds).toEqual({ x: 2, y: 3, width: 10, height: 20 });
    expect(fitted?.markup).toBe('<svg width="10" height="20" viewBox="0 0 10 20"><path d="M0 0 L10 20"/></svg>');
  });
});

describe("path nodes in the doc", () => {
  function fresh() {
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    return { doc, pageId: doc.ensurePage() };
  }

  it("creates an SVG node at the path's bounds", () => {
    const { doc, pageId } = fresh();
    const id = doc.createPath(
      "M100 50 L140 80",
      { parentId: null, pageId },
      { style: { stroke: "#000", strokeWidth: 2 } },
    );
    const node = doc.requireNode(id);
    expect(node).toMatchObject({ type: "svg", name: "Path" });
    expect(node.styles).toMatchObject({ left: "100px", top: "50px", width: "40px", height: "30px" });
    expect(svgPaths(node.svg ?? "")[0]?.d).toBe("M0 0 L40 30");
    expect(node.svg).toContain('stroke="#000"');
  });

  it("gives a flat line a box one unit tall", () => {
    const { doc, pageId } = fresh();
    const id = doc.createPath("M0 10 L50 10", { parentId: null, pageId });
    expect(doc.requireNode(id).styles).toMatchObject({ top: "9.5px", height: "1px", width: "50px" });
  });

  it("refits and moves the node when an edit grows the path, so nothing shifts", () => {
    const { doc, pageId } = fresh();
    const id = doc.createPath("M100 100 L200 200", { parentId: null, pageId });
    // Drag the first point 20 up and left, in the node's own coordinates.
    doc.setPathData(id, 0, "M-20 -20 L100 100");
    const node = doc.requireNode(id);
    expect(node.styles).toMatchObject({ left: "80px", top: "80px", width: "120px", height: "120px" });
    expect(svgPaths(node.svg ?? "")[0]?.d).toBe("M0 0 L120 120");
    expect(svgViewBox(node.svg ?? "")).toEqual({ x: 0, y: 0, width: 120, height: 120 });
  });

  it("keeps a resized node's scale when refitting", () => {
    const { doc, pageId } = fresh();
    const id = doc.createPath("M0 0 L100 100", { parentId: null, pageId });
    doc.updateStyles(id, { width: 200, height: 200 });
    doc.setPathData(id, 0, "M0 0 L100 100 L150 100");
    expect(doc.requireNode(id).styles).toMatchObject({ left: "0", top: "0", width: "300px", height: "200px" });
  });
});

describe("carrying a path on with the pen", () => {
  it("reverses a subpath with its control points swapped", () => {
    const [sub] = parsePath("M0 0 C10 0 20 10 20 20 L40 20");
    const back = reverseSubPath(sub as NonNullable<typeof sub>);
    expect(serializePath([back])).toBe("M40 20 L20 20 C20 10 10 0 0 0");
  });

  it("adds points after the last end, in the path's own direction", () => {
    const paths = parsePath("M0 0 L10 0");
    const next = continueSubPath(paths, 0, [...(paths[0]?.anchors ?? []), { x: 10, y: 10 }], false, false);
    expect(serializePath(next)).toBe("M0 0 L10 0 L10 10");
  });

  it("adds points before the first end when it carried on from the start", () => {
    const paths = parsePath("M0 0 L10 0");
    const ordered = reverseSubPath(paths[0] as NonNullable<(typeof paths)[0]>).anchors;
    const next = continueSubPath(paths, 0, [...ordered, { x: -10, y: 0 }], true, false);
    expect(serializePath(next)).toBe("M-10 0 L0 0 L10 0");
  });

  it("closes the path when the pen ends on its other end", () => {
    const paths = parsePath("M0 0 L10 0 M50 50 L60 60");
    const next = continueSubPath(paths, 0, [...(paths[0]?.anchors ?? []), { x: 10, y: 10 }], false, true);
    expect(serializePath(next)).toBe("M0 0 L10 0 L10 10 Z M50 50 L60 60");
  });
});

describe("refitting SVGs with transforms", () => {
  const grouped =
    '<svg width="100" height="100" viewBox="0 0 100 100"><g transform="translate(50 20) scale(2)"><path d="M0 0 L10 10"/></g><defs><rect width="999" height="999"/></defs></svg>';

  it("reads transform lists, rotating about a point", () => {
    const m = parseTransform("translate(10 0) rotate(90 5 5)");
    // (10, 5) turns a quarter about (5, 5) to (5, 10), then moves 10 right.
    expect(m.a * 10 + m.c * 5 + m.e).toBeCloseTo(15);
    expect(m.b * 10 + m.d * 5 + m.f).toBeCloseTo(10);
  });

  it("measures what the SVG draws through its groups' transforms, skipping defs", () => {
    expect(drawnBounds(grouped)).toEqual({ x: 50, y: 20, width: 20, height: 20 });
    expect(svgPaths(grouped)[0]?.matrix).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 50, f: 20 });
  });

  it("moves the viewBox instead of the paths when a group is transformed", () => {
    const fitted = refitSvg(grouped);
    expect(fitted?.markup).toBe(
      grouped.replace('width="100" height="100" viewBox="0 0 100 100"', 'width="20" height="20" viewBox="50 20 20 20"'),
    );
    expect(fitted?.previous).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  it("keeps a transformed path's node where it was when the path grows", () => {
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    const pageId = doc.ensurePage();
    const [id] = doc.insertSpecs(
      [{ type: "svg", svg: grouped, styles: { left: 0, top: 0, width: 100, height: 100 } }],
      {
        parentId: null,
        pageId,
      },
    );
    // Twice as long across, in the group's own units: 40 wide on the canvas.
    doc.setPathData(id as string, 0, "M0 0 L20 10");
    const node = doc.requireNode(id as string);
    expect(node.styles).toMatchObject({ left: "50px", top: "20px", width: "40px", height: "20px" });
    expect(svgPaths(node.svg ?? "")[0]?.d).toBe("M0 0 L20 10");
    expect(svgViewBox(node.svg ?? "")).toEqual({ x: 50, y: 20, width: 40, height: 20 });
  });

  it("follows preserveAspectRatio when the SVG was letterboxed in its box", () => {
    expect(viewBoxFit({ x: 0, y: 0, width: 10, height: 10 }, 200, 100)).toEqual({ sx: 10, sy: 10, tx: 50, ty: 0 });
    expect(viewBoxFit({ x: 0, y: 0, width: 10, height: 10 }, 200, 100, "xMidYMax slice")).toEqual({
      sx: 20,
      sy: 20,
      tx: 0,
      ty: -100,
    });
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    const pageId = doc.ensurePage();
    const svg = '<svg viewBox="0 0 10 10"><path d="M0 0 L10 10"/><circle cx="5" cy="5" r="1"/></svg>';
    const [id] = doc.insertSpecs([{ type: "svg", svg, styles: { left: 0, top: 0, width: 200, height: 100 } }], {
      parentId: null,
      pageId,
    });
    doc.setPathData(id as string, 0, "M0 0 L10 10");
    expect(doc.requireNode(id as string).styles).toMatchObject({
      left: "50px",
      top: "0",
      width: "100px",
      height: "100px",
    });
  });
});

describe("vector edit operations (bend, cut, join)", () => {
  it("bends a straight segment so its curve passes through the dragged point", () => {
    const paths = parsePath("M0 0 L100 0");
    const bent = bendSegment(paths, 0, 0, 0.5, { x: 0, y: -30 });
    const [seg] = segments(bent[0] as NonNullable<(typeof bent)[0]>);
    expect(seg).toBeDefined();
    if (!seg) return;
    const pt = cubicPoint(seg, 0.5);
    close(pt.x, 50);
    close(pt.y, -30);
  });

  it("bends an existing cubic curve at arbitrary t and clamps extreme t cleanly", () => {
    const paths = parsePath("M0 0 C20 -40 80 -40 100 0");
    const [origSeg] = segments(paths[0] as NonNullable<(typeof paths)[0]>);
    expect(origSeg).toBeDefined();
    if (!origSeg) return;
    const origAt = cubicPoint(origSeg, 0.3);
    const bent = bendSegment(paths, 0, 0, 0.3, { x: 10, y: 15 });
    const [nextSeg] = segments(bent[0] as NonNullable<(typeof bent)[0]>);
    expect(nextSeg).toBeDefined();
    if (!nextSeg) return;
    const nextAt = cubicPoint(nextSeg, 0.3);
    close(nextAt.x, origAt.x + 10);
    close(nextAt.y, origAt.y + 15);

    const clamped = bendSegment(paths, 0, 0, 0.01, { x: 5, y: 5 });
    const a0 = clamped[0]?.anchors[0];
    expect(Number.isFinite(a0?.out?.x)).toBe(true);
    expect(Number.isFinite(a0?.out?.y)).toBe(true);
  });

  it("clears one control handle without affecting the opposite handle", () => {
    const paths = parsePath("M0 0 L50 0");
    const withBoth = toggleSmooth(parsePath("M0 0 L50 0 L100 0"), 0, 1);
    const cleared = clearHandle(withBoth, 0, 1, "in");
    expect(cleared[0]?.anchors[1]?.in).toBeUndefined();
    expect(cleared[0]?.anchors[1]?.out).toBeDefined();
    expect(paths).toHaveLength(1);
  });

  it("cuts a segment from a closed shape, or splits/drops open subpaths", () => {
    const square = parsePath("M0 0 L10 0 L10 10 L0 10 Z");
    const opened = cutSegment(square, 0, 1);
    expect(opened).toHaveLength(1);
    expect(opened[0]?.closed).toBe(false);
    expect(opened[0]?.anchors.map((a) => [a.x, a.y])).toEqual([
      [10, 10],
      [0, 10],
      [0, 0],
      [10, 0],
    ]);

    const open4 = parsePath("M0 0 L10 0 L20 0 L30 0");
    const split = cutSegment(open4, 0, 1);
    expect(split).toHaveLength(2);
    expect(serializePath(split)).toBe("M0 0 L10 0 M20 0 L30 0");

    const open2 = parsePath("M0 0 L10 0");
    expect(cutSegment(open2, 0, 0)).toEqual([]);
  });

  it("cuts at an anchor to open a closed path or split an open path into two", () => {
    const closed = parsePath("M0 0 L10 0 L10 10 Z");
    const opened = cutAtAnchor(closed, 0, 1);
    expect(opened).toHaveLength(1);
    expect(opened[0]?.closed).toBe(false);
    expect(opened[0]?.anchors.map((a) => [a.x, a.y])).toEqual([
      [10, 0],
      [10, 10],
      [0, 0],
      [10, 0],
    ]);

    const open3 = parsePath("M0 0 C5 -10 15 -10 20 0 C25 10 35 10 40 0");
    const split = cutAtAnchor(open3, 0, 1);
    expect(split).toHaveLength(2);
    expect(split[0]?.anchors[1]?.out).toBeUndefined();
    expect(split[0]?.anchors[1]?.in).toBeDefined();
    expect(split[1]?.anchors[0]?.in).toBeUndefined();
    expect(split[1]?.anchors[0]?.out).toBeDefined();
  });

  it("joins opposite endpoints of one subpath to close it, or merges two open subpaths", () => {
    const single = parsePath("M0 0 L10 0 L10 10");
    const closed = joinSubPaths(single, { path: 0, anchor: 0 }, { path: 0, anchor: 2 });
    expect(closed).toHaveLength(1);
    expect(closed[0]?.closed).toBe(true);

    const two = parsePath("M0 0 L10 0 M30 0 L20 0");
    const joined = joinSubPaths(two, { path: 0, anchor: 1 }, { path: 1, anchor: 1 });
    expect(joined).toHaveLength(1);
    expect(joined[0]?.closed).toBe(false);
    expect(serializePath(joined)).toBe("M0 0 L10 0 L20 0 L30 0");
  });

  it("attaches a drawn stroke onto the start or end of an open subpath cleanly", () => {
    const base = parsePath("M20 0 L40 0 L40 20");
    const toStart = attachToSubPath(
      base,
      0,
      [
        { x: 0, y: 0 },
        { x: 20, y: 0, in: { x: 10, y: -5 } },
      ],
      true,
    );
    expect(toStart).toHaveLength(1);
    expect(toStart[0]?.anchors).toHaveLength(4);
    expect(toStart[0]?.anchors[1]).toMatchObject({ x: 20, y: 0, in: { x: 10, y: -5 } });

    const toEnd = attachToSubPath(
      base,
      0,
      [
        { x: 60, y: 20, out: { x: 55, y: 25 } },
        { x: 40, y: 20, in: { x: 45, y: 25 } },
      ],
      false,
    );
    expect(toEnd).toHaveLength(1);
    expect(toEnd[0]?.anchors).toHaveLength(4);
    expect(toEnd[0]?.anchors[2]).toMatchObject({ x: 40, y: 20, out: { x: 45, y: 25 } });
    expect(toEnd[0]?.anchors[3]).toMatchObject({ x: 60, y: 20, in: { x: 55, y: 25 } });
  });
});

describe("splitSvgToPaths", () => {
  it("splits multi-shape SVG with group transform and inherited paint into positioned pieces", () => {
    const svg =
      '<svg viewBox="0 0 100 100"><g transform="translate(10 20)" fill="#ff0000"><rect x="0" y="0" width="20" height="10"/><circle cx="50" cy="30" r="10"/></g></svg>';
    const pieces = splitSvgToPaths(svg, 200, 200);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]?.box).toEqual({ x: 20, y: 40, width: 40, height: 20 });
    expect(pieces[0]?.svg).toContain('fill="#ff0000"');
    expect(pieces[1]?.box.width).toBeCloseTo(40);
    expect(pieces[1]?.box.height).toBeCloseTo(40);
    expect(pieces[1]?.box.x).toBeCloseTo(100);
    expect(pieces[1]?.box.y).toBeCloseTo(80);
  });

  it("scales stroke-width proportionally when viewBox scales to canvas box", () => {
    const svg =
      '<svg viewBox="0 0 24 24"><path d="M2 2 L22 2" stroke="#000" stroke-width="2"/><path d="M2 12 L22 12" stroke="#000" stroke-width="2"/></svg>';
    const pieces = splitSvgToPaths(svg, 240, 240);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]?.svg).toContain('stroke-width="20"');
    expect(pieces[0]?.box.x).toBeCloseTo(20);
  });

  it("splits a single path with multiple subpaths into separate pieces", () => {
    const svg = '<svg viewBox="0 0 100 100"><path d="M0 0 L10 0 L10 10 Z M50 50 L60 50 L60 60 Z" fill="#123"/></svg>';
    const pieces = splitSvgToPaths(svg, 100, 100);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]?.box).toEqual({ x: 0, y: 0, width: 10, height: 10 });
    expect(pieces[1]?.box).toEqual({ x: 50, y: 50, width: 10, height: 10 });
    expect(pieces[1]?.svg).toContain('fill="#123"');
  });

  it("skips defs/clipPath paths and preserves defs when paint references url(#...)", () => {
    const svg =
      '<svg viewBox="0 0 100 100"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient><clipPath id="c"><path d="M0 0 L5 5"/></clipPath></defs><path d="M0 0 L20 20" fill="url(#g)"/><path d="M30 30 L50 50" fill="#000"/></svg>';
    const pieces = splitSvgToPaths(svg, 100, 100);
    expect(pieces).toHaveLength(2);
    expect(pieces[0]?.svg).toContain('id="g"');
    expect(pieces[1]?.svg).not.toContain('id="g"');
  });

  it("returns a single piece for a single-subpath SVG", () => {
    const svg = '<svg viewBox="0 0 10 10"><path d="M0 0 L10 10"/></svg>';
    expect(splitSvgToPaths(svg, 10, 10)).toHaveLength(1);
  });
});
