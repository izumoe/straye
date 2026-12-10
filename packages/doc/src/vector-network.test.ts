import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { px } from "./css";
import { CanvasDoc } from "./doc";
import { svgPaths } from "./svg-markup";
import {
  addVectorSegment,
  addVectorVertex,
  compileVectorNetwork,
  emptyVectorNetwork,
  findEnclosedFaces,
  incidentSegments,
  mergeVectorVertices,
  moveVectorHandle,
  moveVectorVertices,
  splitVectorSegment,
  toggleVectorRegionFill,
  type VectorNetwork,
  vectorNetworkFromSvg,
} from "./vector-network";

function squareWithDiagonal(): VectorNetwork {
  return {
    vertices: [
      { id: "v0", x: 0, y: 0 },
      { id: "v1", x: 100, y: 0 },
      { id: "v2", x: 100, y: 100 },
      { id: "v3", x: 0, y: 100 },
    ],
    segments: [
      { id: "s0", start: "v0", end: "v1" },
      { id: "s1", start: "v1", end: "v2" },
      { id: "s2", start: "v2", end: "v3" },
      { id: "s3", start: "v3", end: "v0" },
      { id: "s4", start: "v0", end: "v2" },
    ],
    regions: [],
    stroke: "#000000",
    strokeWidth: 2,
  };
}

describe("VectorNetwork graph operations", () => {
  it("moves shared junctions across 3+ connected segments and keeps junction handles independent", () => {
    // 3-way T-junction / cube corner at v0
    let net: VectorNetwork = {
      vertices: [
        { id: "v0", x: 50, y: 50, mirror: "angle" },
        { id: "v1", x: 50, y: 0 },
        { id: "v2", x: 100, y: 80 },
        { id: "v3", x: 0, y: 80 },
      ],
      segments: [
        { id: "s0", start: "v0", end: "v1", tangentStart: { x: 0, y: -15 } },
        { id: "s1", start: "v0", end: "v2", tangentStart: { x: 15, y: 5 } },
        { id: "s2", start: "v0", end: "v3" },
      ],
      regions: [],
      stroke: "#000",
      strokeWidth: 2,
    };

    net = moveVectorVertices(net, ["v0"], 10, -5);
    const moved = net.vertices.find((v) => v.id === "v0");
    expect(moved).toMatchObject({ x: 60, y: 45 });
    expect(incidentSegments(net, "v0")).toHaveLength(3);

    // Editing a tangent at a degree-3 junction must not force-mirror other branches.
    net = moveVectorHandle(net, "s0", "start", { x: 20, y: -25 }, "full");
    expect(net.segments.find((s) => s.id === "s0")?.tangentStart).toEqual({ x: 20, y: -25 });
    expect(net.segments.find((s) => s.id === "s1")?.tangentStart).toEqual({ x: 15, y: 5 });
    expect(net.segments.find((s) => s.id === "s2")?.tangentStart).toBeUndefined();

    // Degree-2 vertex with angle mirroring keeps the opposite tangent aligned when moved.
    const chain: VectorNetwork = {
      vertices: [
        { id: "a", x: 0, y: 0 },
        { id: "b", x: 50, y: 0, mirror: "angle" },
        { id: "c", x: 100, y: 0 },
      ],
      segments: [
        { id: "s0", start: "a", end: "b", tangentEnd: { x: -10, y: 0 } },
        { id: "s1", start: "b", end: "c", tangentStart: { x: 20, y: 0 } },
      ],
      regions: [],
    };
    const bent = moveVectorHandle(chain, "s1", "start", { x: 0, y: 15 }, "angle");
    const tEnd = bent.segments[0]?.tangentEnd;
    expect(tEnd?.x ?? 1).toBeCloseTo(0, 4);
    expect(tEnd?.y).toBeCloseTo(-10, 4);
  });

  it("splits a segment inside a filled region while keeping the region closed and intact", () => {
    const tri: VectorNetwork = {
      vertices: [
        { id: "v0", x: 0, y: 0 },
        { id: "v1", x: 100, y: 0 },
        { id: "v2", x: 50, y: 100 },
      ],
      segments: [
        { id: "s0", start: "v0", end: "v1" },
        { id: "s1", start: "v1", end: "v2" },
        { id: "s2", start: "v2", end: "v0" },
      ],
      regions: [{ id: "r0", loops: [["s0", "s1", "s2"]], fill: "#ff0000" }],
      stroke: "#000000",
    };

    const split = splitVectorSegment(tri, "s0", 0.5);
    const vMid = split.network.vertices.find((v) => v.id === split.vertexId);
    expect(vMid).toMatchObject({ x: 50, y: 0 });
    expect(split.network.segments).toHaveLength(4);
    expect(split.network.regions[0]?.loops[0]).toEqual([split.segmentIds[0], split.segmentIds[1], "s1", "s2"]);

    const compiled = compileVectorNetwork(split.network);
    expect(compiled.svg).toContain('fill="#ff0000"');
    expect(svgPaths(compiled.svg)).toHaveLength(2);
  });

  it("merges vertices cleanly to form junctions and drops collapsed self-loops", () => {
    let net = emptyVectorNetwork();
    const v0 = addVectorVertex(net, 0, 0);
    net = v0.network;
    const v1 = addVectorVertex(net, 100, 0);
    net = v1.network;
    const v2 = addVectorVertex(net, 50, 80);
    net = v2.network;
    const v3 = addVectorVertex(net, 100, 1);
    net = v3.network;
    net = addVectorSegment(net, v0.id, v1.id).network;
    net = addVectorSegment(net, v2.id, v3.id).network;
    net = addVectorSegment(net, v1.id, v3.id).network;

    const merged = mergeVectorVertices(net, v3.id, v1.id);
    expect(merged.vertices.some((v) => v.id === v3.id)).toBe(false);
    expect(merged.segments).toHaveLength(2);
    expect(incidentSegments(merged, v1.id)).toHaveLength(2);
  });
});

describe("Planar face detection & Paint Bucket", () => {
  it("finds minimal enclosed faces on split polygons and toggles individual region fills", () => {
    const net = squareWithDiagonal();
    const faces = findEnclosedFaces(net);
    expect(faces).toHaveLength(2);
    expect(Math.round(faces[0]?.area ?? 0)).toBe(5000);
    expect(Math.round(faces[1]?.area ?? 0)).toBe(5000);

    // Fill upper-right triangle (75, 25) red
    const withUpper = toggleVectorRegionFill(net, { x: 75, y: 25 }, "#ef4444");
    expect(withUpper.regions).toHaveLength(1);
    expect(withUpper.regions[0]?.fill).toBe("#ef4444");

    // Fill lower-left triangle (25, 75) blue
    const withBoth = toggleVectorRegionFill(withUpper, { x: 25, y: 75 }, "#3b82f6");
    expect(withBoth.regions).toHaveLength(2);

    // Clicking upper-right triangle again with same color toggles it off while keeping lower-left
    const toggledOff = toggleVectorRegionFill(withBoth, { x: 75, y: 25 }, "#ef4444");
    expect(toggledOff.regions).toHaveLength(1);
    expect(toggledOff.regions[0]?.fill).toBe("#3b82f6");

    // Clicking outside leaves regions unchanged
    expect(toggleVectorRegionFill(toggledOff, { x: 200, y: 200 }, "#000").regions).toHaveLength(1);
  });

  it("prunes dangling open branches when detecting faces", () => {
    const squareSplit: VectorNetwork = {
      vertices: [
        { id: "v0", x: 0, y: 0 },
        { id: "v1", x: 50, y: 0 },
        { id: "v2", x: 100, y: 0 },
        { id: "v3", x: 100, y: 100 },
        { id: "v4", x: 50, y: 100 },
        { id: "v5", x: 0, y: 100 },
        { id: "spur", x: 75, y: 50 },
      ],
      segments: [
        { id: "s0", start: "v0", end: "v1" },
        { id: "s1", start: "v1", end: "v2" },
        { id: "s2", start: "v2", end: "v3" },
        { id: "s3", start: "v3", end: "v4" },
        { id: "s4", start: "v4", end: "v5" },
        { id: "s5", start: "v5", end: "v0" },
        { id: "s6", start: "v1", end: "v4" },
        { id: "sSpur", start: "v1", end: "spur" },
      ],
      regions: [],
    };
    const faces = findEnclosedFaces(squareSplit);
    expect(faces).toHaveLength(2);
    expect(faces.every((f) => !f.loop.includes("sSpur"))).toBe(true);
  });
});

describe("SVG round-trip and CanvasDoc integration", () => {
  it("lifts multi-subpath SVG with coincident junctions into shared vertices", () => {
    const svg =
      '<svg width="100" height="100" viewBox="0 0 100 100"><path d="M0 0 L100 0 L100 100 L0 100 Z M0 0 L100 100" fill="none" stroke="#111111" stroke-width="2"/></svg>';
    const net = vectorNetworkFromSvg(svg);
    expect(net.vertices).toHaveLength(4);
    expect(net.segments).toHaveLength(5);
    expect(findEnclosedFaces(net)).toHaveLength(2);
  });

  it("persists node.vector in CanvasDoc and preserves world position on refit", () => {
    const doc = new CanvasDoc(new Y.Doc());
    const pageId = doc.ensurePage();
    const net = toggleVectorRegionFill(squareWithDiagonal(), { x: 75, y: 25 }, "#22c55e");
    const shifted = {
      ...net,
      vertices: net.vertices.map((v) => ({ ...v, x: v.x + 100, y: v.y + 80 })),
    };

    const id = doc.createVectorNetwork(shifted, { parentId: null, pageId }, { name: "Diamond Net" });
    const created = doc.requireNode(id);
    expect(px(created.styles.left)).toBe(100);
    expect(px(created.styles.top)).toBe(80);
    expect(px(created.styles.width)).toBe(100);
    expect(px(created.styles.height)).toBe(100);
    expect(created.vector?.vertices).toHaveLength(4);
    expect(created.vector?.regions).toHaveLength(1);

    // Spec cloning preserves node.vector
    expect(doc.toSpec(id).vector?.regions[0]?.fill).toBe("#22c55e");

    // Drag local vertex v0 from (0, 0) to (-20, -10) with refit: false (mid-drag) then refit: true (pointerup)
    const current = created.vector;
    expect(current).toBeDefined();
    if (!current) return;
    const dragged = moveVectorVertices(current, ["v0"], -20, -10);
    doc.setVectorNetwork(id, dragged, { refit: false });
    expect(px(doc.requireNode(id).styles.left)).toBe(100);
    expect(px(doc.requireNode(id).styles.top)).toBe(80);

    doc.setVectorNetwork(id, dragged, { refit: true });
    const refitted = doc.requireNode(id);
    expect(px(refitted.styles.left)).toBe(80);
    expect(px(refitted.styles.top)).toBe(70);
    expect(px(refitted.styles.width)).toBe(120);
    expect(px(refitted.styles.height)).toBe(110);
    expect(refitted.vector?.vertices.find((v) => v.id === "v0")).toMatchObject({ x: 0, y: 0 });
  });

  it("preserves winding on 2-segment closed face splits and preserves filled regions when collapsing an edge", () => {
    const lens: VectorNetwork = {
      vertices: [
        { id: "v0", x: 0, y: 50 },
        { id: "v1", x: 100, y: 50 },
      ],
      segments: [
        { id: "s0", start: "v0", end: "v1", tangentStart: { x: 20, y: -40 }, tangentEnd: { x: -20, y: -40 } },
        { id: "s1", start: "v0", end: "v1", tangentStart: { x: 20, y: 40 }, tangentEnd: { x: -20, y: 40 } },
      ],
      regions: [{ id: "r0", loops: [["s0", "s1"]], fill: "#3b82f6" }],
    };
    const split = splitVectorSegment(lens, "s1", 0.5);
    expect(split.network.regions[0]?.loops[0]).toEqual(["s0", split.segmentIds[1], split.segmentIds[0]]);

    const quad: VectorNetwork = {
      vertices: [
        { id: "v0", x: 0, y: 0 },
        { id: "v1", x: 100, y: 0 },
        { id: "v2", x: 100, y: 100 },
        { id: "v3", x: 0, y: 100 },
      ],
      segments: [
        { id: "s0", start: "v0", end: "v1" },
        { id: "s1", start: "v1", end: "v2" },
        { id: "s2", start: "v2", end: "v3" },
        { id: "s3", start: "v3", end: "v0" },
      ],
      regions: [{ id: "r0", loops: [["s0", "s1", "s2", "s3"]], fill: "#22c55e" }],
    };
    const collapsed = mergeVectorVertices(quad, "v1", "v0");
    expect(collapsed.regions).toHaveLength(1);
    expect(collapsed.regions[0]?.loops[0]).toEqual(["s1", "s2", "s3"]);
  });
});
