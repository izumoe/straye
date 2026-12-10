import {
  canonicalLoopKey,
  cloneVectorNetwork,
  type EnclosedFace,
  findEnclosedFaces,
  incidentSegments,
  paths as P,
  type SubPath,
  segmentCubic,
  toggleVectorRegionFill,
  type Vec,
  type VectorNetwork,
  type VectorSegment,
  vectorNetworkFromSvg,
  vertexMap,
} from "@straye/doc";
import type { EditorStore } from "../store";
import { applyMatrix, clientToScreen, HIT, invertMatrix, type Matrix } from "./path-models";

export type VectorHit =
  | { kind: "handle"; segId: string; end: "start" | "end"; vertexId: string }
  | { kind: "vertex"; vertexId: string }
  | { kind: "segment"; segId: string; t: number };

/** Screen-to-local matrix for an SVG node, checking `<svg>` first then its first `<path>`. */
export function readSvgMatrix(store: EditorStore, id: string): Matrix | null {
  const element = store.elements.get(id);
  if (!element) return null;
  const svgEl =
    element.querySelector?.("svg") ??
    element.querySelector?.("path") ??
    (element.querySelectorAll?.("path")?.[0] as Element | undefined);
  const ctm = (svgEl as SVGGraphicsElement | undefined)?.getScreenCTM?.();
  if (!ctm) return null;
  return { a: ctm.a, b: ctm.b, c: ctm.c, d: ctm.d, e: ctm.e, f: ctm.f };
}

/** Reads the node's `VectorNetwork`, or lifts legacy SVG path data on demand. */
export function readVectorNetwork(store: EditorStore, id: string): VectorNetwork | null {
  const node = store.node(id);
  if (node?.type !== "svg") return null;
  if (node.vector) return cloneVectorNetwork(node.vector);
  return node.svg ? vectorNetworkFromSvg(node.svg) : null;
}

/** Vertices whose segment tangent handles are shown/editable: selected vertices and their neighbors. */
export function vectorHandleVertexIds(net: VectorNetwork, selectedVertices: string[]): Set<string> {
  const out = new Set<string>();
  for (const id of selectedVertices) {
    out.add(id);
    for (const inc of incidentSegments(net, id)) out.add(inc.otherId);
  }
  return out;
}

function segmentSubPath(net: VectorNetwork, seg: VectorSegment, verts = vertexMap(net)): SubPath[] {
  const c = segmentCubic(net, seg, verts);
  if (!c) return [];
  return [
    {
      anchors: [
        { x: c.p0.x, y: c.p0.y, ...(c.line ? {} : { out: c.p1 }) },
        { x: c.p3.x, y: c.p3.y, ...(c.line ? {} : { in: c.p2 }) },
      ],
      closed: false,
    },
  ];
}

export function vectorHitTest(
  net: VectorNetwork,
  matrix: Matrix,
  client: Vec,
  selectedVertices: string[],
): VectorHit | null {
  const verts = vertexMap(net);
  const handleVerts = vectorHandleVertexIds(net, selectedVertices);

  // Tangent handles sit visually on top of vertices and segments.
  for (const seg of net.segments) {
    const a = verts.get(seg.start);
    const b = verts.get(seg.end);
    if (a && seg.tangentStart && handleVerts.has(seg.start)) {
      const at = applyMatrix(matrix, { x: a.x + seg.tangentStart.x, y: a.y + seg.tangentStart.y });
      if (Math.hypot(at.x - client.x, at.y - client.y) < HIT) {
        return { kind: "handle", segId: seg.id, end: "start", vertexId: seg.start };
      }
    }
    if (b && seg.tangentEnd && handleVerts.has(seg.end)) {
      const at = applyMatrix(matrix, { x: b.x + seg.tangentEnd.x, y: b.y + seg.tangentEnd.y });
      if (Math.hypot(at.x - client.x, at.y - client.y) < HIT) {
        return { kind: "handle", segId: seg.id, end: "end", vertexId: seg.end };
      }
    }
  }

  for (const v of net.vertices) {
    const at = applyMatrix(matrix, v);
    if (Math.hypot(at.x - client.x, at.y - client.y) < HIT) return { kind: "vertex", vertexId: v.id };
  }

  let best: Extract<VectorHit, { kind: "segment" }> | null = null;
  let bestDist = HIT;
  for (const seg of net.segments) {
    const onScreen = P.transformPaths(segmentSubPath(net, seg, verts), matrix);
    const near = P.nearestOnPath(onScreen, client);
    if (near && near.distance < bestDist) {
      bestDist = near.distance;
      best = { kind: "segment", segId: seg.id, t: near.t };
    }
  }
  return best;
}

const faceCache = new WeakMap<VectorNetwork, EnclosedFace[]>();

function cachedFaces(net: VectorNetwork): EnclosedFace[] {
  let faces = faceCache.get(net);
  if (!faces) {
    faces = findEnclosedFaces(net);
    faceCache.set(net, faces);
  }
  return faces;
}

function pointInPolygon(point: Vec, polygon: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i] as Vec;
    const b = polygon[j] as Vec;
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function localVectorPoint(
  store: EditorStore,
  id: string,
  client: Vec,
): { net: VectorNetwork; matrix: Matrix; local: Vec } | null {
  const node = store.node(id);
  const net = node?.type === "svg" ? (node.vector ?? (node.svg ? vectorNetworkFromSvg(node.svg) : null)) : null;
  const matrix = readSvgMatrix(store, id);
  const inverse = matrix ? invertMatrix(matrix) : null;
  if (!net || !matrix || !inverse) return null;
  return { net, matrix, local: applyMatrix(inverse, client) };
}

export function hoverVectorFaceAt(
  store: EditorStore,
  id: string,
  client: Vec,
): { polygon: Vec[]; filled: boolean } | null {
  const hitCtx = localVectorPoint(store, id, client);
  if (!hitCtx) return null;
  const face = cachedFaces(hitCtx.net).find((f) => pointInPolygon(hitCtx.local, f.polygon));
  if (!face) return null;
  const key = canonicalLoopKey(face.loop);
  const filled = hitCtx.net.regions.some((r) => r.loops[0] && canonicalLoopKey(r.loops[0]) === key);
  return {
    polygon: face.polygon.map((p) => clientToScreen(store, applyMatrix(hitCtx.matrix, p))),
    filled,
  };
}

export function paintVectorFaceAt(store: EditorStore, id: string, client: Vec, fillColor: string): boolean {
  const net = readVectorNetwork(store, id);
  const matrix = readSvgMatrix(store, id);
  const inverse = matrix ? invertMatrix(matrix) : null;
  if (!net || !matrix || !inverse) return false;
  const local = applyMatrix(inverse, client);
  const next = toggleVectorRegionFill(net, local, fillColor);
  if (next === net) return false;
  store.checkpoint();
  store.edit((doc) => doc.setVectorNetwork(id, next, { refit: false }));
  store.checkpoint();
  return true;
}
