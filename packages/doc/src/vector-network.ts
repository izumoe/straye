import { escapeAttr } from "./html";
import { type Box, cubicPoint, fmtNumber, parsePath, pathBounds, type SubPath, type Vec } from "./path";
import { padBox, svgPaths } from "./svg-markup";

export type VectorMirror = "none" | "angle" | "full";

export type VectorVertex = {
  id: string;
  x: number;
  y: number;
  mirror?: VectorMirror;
};

export type VectorSegment = {
  id: string;
  start: string;
  end: string;
  /** Outgoing cubic tangent offset relative to `start` vertex. */
  tangentStart?: Vec;
  /** Incoming cubic tangent offset relative to `end` vertex. */
  tangentEnd?: Vec;
};

export type VectorRegion = {
  id: string;
  /** Cycles of segment IDs bounding the region (outer loop first, optional holes after). */
  loops: string[][];
  fill: string;
  fillRule?: "nonzero" | "evenodd";
};

export type VectorNetwork = {
  vertices: VectorVertex[];
  segments: VectorSegment[];
  regions: VectorRegion[];
  stroke?: string;
  strokeWidth?: number;
  strokeLinecap?: "round" | "butt" | "square";
  strokeLinejoin?: "round" | "miter" | "bevel";
};

export type EnclosedFace = {
  loop: string[];
  area: number;
  polygon: Vec[];
};

const EPS = 1e-3;

function cloneVec(v: Vec | undefined): Vec | undefined {
  return v ? { x: v.x, y: v.y } : undefined;
}

export function cloneVectorNetwork(net: VectorNetwork): VectorNetwork {
  return {
    vertices: net.vertices.map((v) => ({ ...v })),
    segments: net.segments.map((s) => ({
      ...s,
      ...(s.tangentStart ? { tangentStart: cloneVec(s.tangentStart) } : {}),
      ...(s.tangentEnd ? { tangentEnd: cloneVec(s.tangentEnd) } : {}),
    })),
    regions: net.regions.map((r) => ({
      ...r,
      loops: r.loops.map((loop) => [...loop]),
    })),
    ...(net.stroke !== undefined ? { stroke: net.stroke } : {}),
    ...(net.strokeWidth !== undefined ? { strokeWidth: net.strokeWidth } : {}),
    ...(net.strokeLinecap !== undefined ? { strokeLinecap: net.strokeLinecap } : {}),
    ...(net.strokeLinejoin !== undefined ? { strokeLinejoin: net.strokeLinejoin } : {}),
  };
}

export function emptyVectorNetwork(options?: Partial<Pick<VectorNetwork, "stroke" | "strokeWidth">>): VectorNetwork {
  return {
    vertices: [],
    segments: [],
    regions: [],
    stroke: options?.stroke ?? "#000000",
    strokeWidth: options?.strokeWidth ?? 1.5,
  };
}

function nextId(prefix: "v" | "s" | "r", existing: ReadonlyArray<{ id: string }>): string {
  const used = new Set(existing.map((item) => item.id));
  for (let i = 0; ; i++) {
    const candidate = `${prefix}${i}`;
    if (!used.has(candidate)) return candidate;
  }
}

export function vertexMap(net: VectorNetwork): Map<string, VectorVertex> {
  return new Map(net.vertices.map((v) => [v.id, v]));
}

export function segmentMap(net: VectorNetwork): Map<string, VectorSegment> {
  return new Map(net.segments.map((s) => [s.id, s]));
}

export function segmentCubic(
  net: VectorNetwork,
  seg: VectorSegment,
  verts: Map<string, VectorVertex> = vertexMap(net),
): { p0: Vec; p1: Vec; p2: Vec; p3: Vec; line: boolean } | null {
  const a = verts.get(seg.start);
  const b = verts.get(seg.end);
  if (!a || !b) return null;
  const p0 = { x: a.x, y: a.y };
  const p3 = { x: b.x, y: b.y };
  const p1 = seg.tangentStart ? { x: a.x + seg.tangentStart.x, y: a.y + seg.tangentStart.y } : p0;
  const p2 = seg.tangentEnd ? { x: b.x + seg.tangentEnd.x, y: b.y + seg.tangentEnd.y } : p3;
  const line = !hasOffset(seg.tangentStart) && !hasOffset(seg.tangentEnd);
  return { p0, p1, p2, p3, line };
}

function hasOffset(v: Vec | undefined): v is Vec {
  return Boolean(v && (Math.abs(v.x) > 1e-6 || Math.abs(v.y) > 1e-6));
}

export function translateVectorNetwork(net: VectorNetwork, dx: number, dy: number): VectorNetwork {
  if (dx === 0 && dy === 0) return cloneVectorNetwork(net);
  const out = cloneVectorNetwork(net);
  for (const v of out.vertices) {
    v.x += dx;
    v.y += dy;
  }
  return out;
}

export function incidentSegments(
  net: VectorNetwork,
  vertexId: string,
): { segment: VectorSegment; end: "start" | "end"; otherId: string }[] {
  const out: { segment: VectorSegment; end: "start" | "end"; otherId: string }[] = [];
  for (const segment of net.segments) {
    if (segment.start === vertexId) out.push({ segment, end: "start", otherId: segment.end });
    if (segment.end === vertexId) out.push({ segment, end: "end", otherId: segment.start });
  }
  return out;
}

export function vectorNetworkBounds(net: VectorNetwork): Box | null {
  if (!net.vertices.length) return null;
  const verts = vertexMap(net);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const include = (p: Vec) => {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  };
  for (const v of net.vertices) include(v);
  for (const seg of net.segments) {
    const cubic = segmentCubic(net, seg, verts);
    if (!cubic || cubic.line) continue;
    const b = pathBounds([
      {
        anchors: [
          { x: cubic.p0.x, y: cubic.p0.y, out: cubic.p1 },
          { x: cubic.p3.x, y: cubic.p3.y, in: cubic.p2 },
        ],
        closed: false,
      },
    ]);
    if (!b) continue;
    include({ x: b.x, y: b.y });
    include({ x: b.x + b.width, y: b.y + b.height });
  }
  return Number.isFinite(minX) ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null;
}

// ---- SVG conversion & compilation ----

function samePoint(a: Vec, b: Vec): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= EPS;
}

/** Lifts an SVG node's paths into a `VectorNetwork`, merging coincident endpoints into shared vertices. */
export function vectorNetworkFromSvg(markup: string): VectorNetwork {
  const net = emptyVectorNetwork();
  const paths = svgPaths(markup);

  const findOrAddVertex = (p: Vec): VectorVertex => {
    const existing = net.vertices.find((v) => samePoint(v, p));
    if (existing) return existing;
    const v: VectorVertex = { id: nextId("v", net.vertices), x: p.x, y: p.y };
    net.vertices.push(v);
    return v;
  };

  let strokeSet = false;
  for (const entry of paths) {
    const attrs = entry.attrs;
    const fill = attrs.fill;
    const stroke = attrs.stroke;
    if (!strokeSet && stroke && stroke !== "none" && stroke !== "transparent") {
      strokeSet = true;
      net.stroke = stroke;
      const w = Number.parseFloat(attrs["stroke-width"] ?? "");
      if (Number.isFinite(w) && w > 0) net.strokeWidth = w;
      if (attrs["stroke-linecap"] === "butt" || attrs["stroke-linecap"] === "square") {
        net.strokeLinecap = attrs["stroke-linecap"];
      }
      if (attrs["stroke-linejoin"] === "miter" || attrs["stroke-linejoin"] === "bevel") {
        net.strokeLinejoin = attrs["stroke-linejoin"];
      }
    }
    const subpaths: SubPath[] = parsePath(entry.d);
    const hasFill = Boolean(fill && fill !== "none" && fill !== "transparent");
    for (const sub of subpaths) {
      if (sub.anchors.length === 0) continue;
      const verts = sub.anchors.map((a) => findOrAddVertex(a));
      const count = sub.anchors.length;
      if (count === 1) continue;
      const loopSegIds: string[] = [];
      const segTotal = sub.closed ? count : count - 1;
      for (let i = 0; i < segTotal; i++) {
        const a = sub.anchors[i];
        const b = sub.anchors[(i + 1) % count];
        const va = verts[i];
        const vb = verts[(i + 1) % count];
        if (!a || !b || !va || !vb || va.id === vb.id) continue;
        const tStart = a.out ? { x: a.out.x - a.x, y: a.out.y - a.y } : undefined;
        const tEnd = b.in ? { x: b.in.x - b.x, y: b.in.y - b.y } : undefined;
        const seg: VectorSegment = {
          id: nextId("s", net.segments),
          start: va.id,
          end: vb.id,
          ...(hasOffset(tStart) ? { tangentStart: tStart } : {}),
          ...(hasOffset(tEnd) ? { tangentEnd: tEnd } : {}),
        };
        net.segments.push(seg);
        loopSegIds.push(seg.id);
      }
      if (sub.closed && hasFill && fill && loopSegIds.length >= 2) {
        net.regions.push({
          id: nextId("r", net.regions),
          loops: [loopSegIds],
          fill,
          ...(attrs["fill-rule"] === "evenodd" ? { fillRule: "evenodd" } : {}),
        });
      }
    }
  }
  if (!strokeSet && net.regions.length > 0 && paths.every((p) => !p.attrs.stroke || p.attrs.stroke === "none")) {
    delete net.stroke;
  }
  return net;
}

type DirectedSeg = {
  seg: VectorSegment;
  forward: boolean;
  startId: string;
  endId: string;
};

function orientLoop(segIds: string[], segs: Map<string, VectorSegment>): DirectedSeg[] | null {
  const list = segIds.map((id) => segs.get(id)).filter((s): s is VectorSegment => Boolean(s));
  if (list.length === 0) return null;
  if (list.length === 1) {
    const only = list[0] as VectorSegment;
    return [{ seg: only, forward: true, startId: only.start, endId: only.end }];
  }
  const s0 = list[0] as VectorSegment;
  const s1 = list[1] as VectorSegment;
  const forwardFirst = s0.end === s1.start || s0.end === s1.end;
  const ordered: DirectedSeg[] = [
    forwardFirst
      ? { seg: s0, forward: true, startId: s0.start, endId: s0.end }
      : { seg: s0, forward: false, startId: s0.end, endId: s0.start },
  ];
  for (let i = 1; i < list.length; i++) {
    const prevEnd = ordered[i - 1]?.endId;
    const cur = list[i] as VectorSegment;
    if (cur.start === prevEnd) ordered.push({ seg: cur, forward: true, startId: cur.start, endId: cur.end });
    else ordered.push({ seg: cur, forward: false, startId: cur.end, endId: cur.start });
  }
  return ordered;
}

function serializeSegmentStep(
  dir: DirectedSeg,
  verts: Map<string, VectorVertex>,
  ox: number,
  oy: number,
): string | null {
  const a = verts.get(dir.startId);
  const b = verts.get(dir.endId);
  if (!a || !b) return null;
  const t1 = dir.forward ? dir.seg.tangentStart : dir.seg.tangentEnd;
  const t2 = dir.forward ? dir.seg.tangentEnd : dir.seg.tangentStart;
  const x = fmtNumber(b.x - ox);
  const y = fmtNumber(b.y - oy);
  if (!hasOffset(t1) && !hasOffset(t2)) return `L${x} ${y}`;
  const c1x = fmtNumber(a.x + (t1?.x ?? 0) - ox);
  const c1y = fmtNumber(a.y + (t1?.y ?? 0) - oy);
  const c2x = fmtNumber(b.x + (t2?.x ?? 0) - ox);
  const c2y = fmtNumber(b.y + (t2?.y ?? 0) - oy);
  return `C${c1x} ${c1y} ${c2x} ${c2y} ${x} ${y}`;
}

function serializeLoopD(net: VectorNetwork, loops: string[][], ox: number, oy: number, verts = vertexMap(net)): string {
  const segs = segmentMap(net);
  const parts: string[] = [];
  for (const loop of loops) {
    const oriented = orientLoop(loop, segs);
    if (!oriented?.length) continue;
    const head = verts.get(oriented[0]?.startId ?? "");
    if (!head) continue;
    parts.push(`M${fmtNumber(head.x - ox)} ${fmtNumber(head.y - oy)}`);
    for (const step of oriented) {
      const cmd = serializeSegmentStep(step, verts, ox, oy);
      if (cmd) parts.push(cmd);
    }
    parts.push("Z");
  }
  return parts.join(" ");
}

function serializeStrokeD(net: VectorNetwork, ox: number, oy: number, verts = vertexMap(net)): string {
  const adj = new Map<string, VectorSegment[]>();
  for (const seg of net.segments) {
    let a = adj.get(seg.start);
    if (!a) {
      a = [];
      adj.set(seg.start, a);
    }
    a.push(seg);
    if (seg.end !== seg.start) {
      let b = adj.get(seg.end);
      if (!b) {
        b = [];
        adj.set(seg.end, b);
      }
      b.push(seg);
    }
  }
  const used = new Set<string>();
  const parts: string[] = [];

  for (const seed of net.segments) {
    if (used.has(seed.id)) continue;
    used.add(seed.id);
    const startV = verts.get(seed.start);
    if (!startV) continue;
    parts.push(`M${fmtNumber(startV.x - ox)} ${fmtNumber(startV.y - oy)}`);
    const firstStep = serializeSegmentStep(
      { seg: seed, forward: true, startId: seed.start, endId: seed.end },
      verts,
      ox,
      oy,
    );
    if (firstStep) parts.push(firstStep);

    let tailId = seed.end;
    while (tailId !== seed.start) {
      const list = adj.get(tailId);
      let candidate: VectorSegment | undefined;
      if (list) {
        for (const entry of list) {
          if (!used.has(entry.id)) {
            candidate = entry;
            break;
          }
        }
      }
      if (!candidate) break;
      used.add(candidate.id);
      const forward = candidate.start === tailId;
      const nextTail = forward ? candidate.end : candidate.start;
      const step = serializeSegmentStep({ seg: candidate, forward, startId: tailId, endId: nextTail }, verts, ox, oy);
      if (step) parts.push(step);
      tailId = nextTail;
      if (tailId === seed.start) {
        parts.push("Z");
        break;
      }
    }
  }
  return parts.join(" ");
}

/** Compiles a `VectorNetwork` into portable SVG markup plus its bounding box. */
export function compileVectorNetwork(
  net: VectorNetwork,
  options?: { box?: Box; viewBox?: Box },
): { svg: string; box: Box } {
  const vb = options?.viewBox;
  const box = vb ?? options?.box ?? padBox(vectorNetworkBounds(net) ?? { x: 0, y: 0, width: 1, height: 1 });
  const ox = vb ? 0 : box.x;
  const oy = vb ? 0 : box.y;
  const verts = vertexMap(net);
  const elements: string[] = [];

  for (const region of net.regions) {
    if (!region.fill || region.fill === "none" || region.fill === "transparent") continue;
    const d = serializeLoopD(net, region.loops, ox, oy, verts);
    if (!d) continue;
    const rule = region.fillRule ? ` fill-rule="${escapeAttr(region.fillRule)}"` : "";
    elements.push(`<path d="${escapeAttr(d)}" fill="${escapeAttr(region.fill)}"${rule} stroke="none"/>`);
  }

  if (net.stroke && net.stroke !== "none" && net.segments.length > 0) {
    const strokeD = serializeStrokeD(net, ox, oy, verts);
    if (strokeD) {
      const sw = fmtNumber(net.strokeWidth ?? 1.5);
      const cap = net.strokeLinecap ?? "round";
      const join = net.strokeLinejoin ?? "round";
      elements.push(
        `<path d="${escapeAttr(strokeD)}" fill="none" stroke="${escapeAttr(net.stroke)}" stroke-width="${sw}" stroke-linecap="${cap}" stroke-linejoin="${join}"/>`,
      );
    }
  }

  const w = fmtNumber(Math.max(1, box.width));
  const h = fmtNumber(Math.max(1, box.height));
  const vx = vb ? fmtNumber(vb.x) : "0";
  const vy = vb ? fmtNumber(vb.y) : "0";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${vx} ${vy} ${w} ${h}" fill="none" preserveAspectRatio="none" overflow="visible">${elements.join("")}</svg>`;
  return { svg, box };
}

// ---- Graph editing operations ----

export function addVectorVertex(
  net: VectorNetwork,
  x: number,
  y: number,
  mirror?: VectorMirror,
): { network: VectorNetwork; id: string } {
  const next = cloneVectorNetwork(net);
  const id = nextId("v", next.vertices);
  next.vertices.push({ id, x, y, ...(mirror ? { mirror } : {}) });
  return { network: next, id };
}

export function addVectorSegment(
  net: VectorNetwork,
  start: string,
  end: string,
  tangentStart?: Vec,
  tangentEnd?: Vec,
): { network: VectorNetwork; id: string } {
  const next = cloneVectorNetwork(net);
  const id = nextId("s", next.segments);
  next.segments.push({
    id,
    start,
    end,
    ...(hasOffset(tangentStart) ? { tangentStart: { ...tangentStart } } : {}),
    ...(hasOffset(tangentEnd) ? { tangentEnd: { ...tangentEnd } } : {}),
  });
  return { network: next, id };
}

export function moveVectorVertices(net: VectorNetwork, vertexIds: string[], dx: number, dy: number): VectorNetwork {
  if (!vertexIds.length || (dx === 0 && dy === 0)) return net;
  const set = new Set(vertexIds);
  const next = cloneVectorNetwork(net);
  for (const v of next.vertices) {
    if (set.has(v.id)) {
      v.x += dx;
      v.y += dy;
    }
  }
  return next;
}

export function moveVectorHandle(
  net: VectorNetwork,
  segId: string,
  end: "start" | "end",
  offset: Vec,
  mirrorOverride?: VectorMirror,
): VectorNetwork {
  const next = cloneVectorNetwork(net);
  const seg = next.segments.find((s) => s.id === segId);
  if (!seg) return net;
  const vertexId = end === "start" ? seg.start : seg.end;
  const vertex = next.vertices.find((v) => v.id === vertexId);
  if (!vertex) return net;

  const cleaned = hasOffset(offset) ? { x: offset.x, y: offset.y } : undefined;
  if (end === "start") {
    if (cleaned) seg.tangentStart = cleaned;
    else delete seg.tangentStart;
  } else {
    if (cleaned) seg.tangentEnd = cleaned;
    else delete seg.tangentEnd;
  }

  const mirror = mirrorOverride ?? vertex.mirror ?? "none";
  if (mirrorOverride === "none" || mirror !== "none") vertex.mirror = mirror;
  const inc = incidentSegments(next, vertexId);
  if (inc.length !== 2 || mirror === "none" || !cleaned) return next;

  const peer = inc.find((entry) => entry.segment.id !== segId || entry.end !== end);
  if (!peer) return next;
  if (mirror === "full") {
    const opp = { x: -cleaned.x, y: -cleaned.y };
    if (peer.end === "start") peer.segment.tangentStart = opp;
    else peer.segment.tangentEnd = opp;
  } else {
    const existing = peer.end === "start" ? peer.segment.tangentStart : peer.segment.tangentEnd;
    const len = existing ? Math.hypot(existing.x, existing.y) : 0;
    const norm = Math.hypot(cleaned.x, cleaned.y);
    if (len > 1e-6 && norm > 1e-6) {
      const opp = { x: (-cleaned.x / norm) * len, y: (-cleaned.y / norm) * len };
      if (peer.end === "start") peer.segment.tangentStart = opp;
      else peer.segment.tangentEnd = opp;
    }
  }
  return next;
}

export function clearVectorHandle(net: VectorNetwork, segId: string, end: "start" | "end"): VectorNetwork {
  const next = cloneVectorNetwork(net);
  const seg = next.segments.find((s) => s.id === segId);
  if (!seg) return net;
  if (end === "start") delete seg.tangentStart;
  else delete seg.tangentEnd;
  const vertexId = end === "start" ? seg.start : seg.end;
  const vertex = next.vertices.find((v) => v.id === vertexId);
  if (vertex) vertex.mirror = "none";
  return next;
}

export function bendVectorSegment(net: VectorNetwork, segId: string, t: number, delta: Vec): VectorNetwork {
  const clampedT = Math.max(0.15, Math.min(0.85, t));
  const next = cloneVectorNetwork(net);
  const verts = vertexMap(next);
  const seg = next.segments.find((s) => s.id === segId);
  if (!seg) return net;
  const a = verts.get(seg.start);
  const b = verts.get(seg.end);
  if (!a || !b) return net;

  const c1 = seg.tangentStart ?? { x: (b.x - a.x) / 3, y: (b.y - a.y) / 3 };
  const c2 = seg.tangentEnd ?? { x: (a.x - b.x) / 3, y: (a.y - b.y) / 3 };
  const one = 1 - clampedT;
  const b1 = 3 * one * one * clampedT;
  const b2 = 3 * one * clampedT * clampedT;
  const denom = b1 * b1 + b2 * b2;
  if (denom < 1e-6) return net;
  const scale1 = b1 / denom;
  const scale2 = b2 / denom;
  seg.tangentStart = { x: c1.x + delta.x * scale1, y: c1.y + delta.y * scale1 };
  seg.tangentEnd = { x: c2.x + delta.x * scale2, y: c2.y + delta.y * scale2 };
  return next;
}

const lerp = (a: Vec, b: Vec, t: number): Vec => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** Splits `segId` at parameter `t`, preserving any filled region loops referencing that segment. */
export function splitVectorSegment(
  net: VectorNetwork,
  segId: string,
  t: number,
): { network: VectorNetwork; vertexId: string; segmentIds: [string, string] } {
  const next = cloneVectorNetwork(net);
  const verts = vertexMap(next);
  const segIndex = next.segments.findIndex((s) => s.id === segId);
  const seg = segIndex >= 0 ? next.segments[segIndex] : undefined;
  if (!seg) return { network: next, vertexId: "", segmentIds: [segId, segId] };
  const cubic = segmentCubic(next, seg, verts);
  if (!cubic) return { network: next, vertexId: "", segmentIds: [segId, segId] };

  const clamped = Math.max(1e-4, Math.min(1 - 1e-4, t));
  const vertexId = nextId("v", next.vertices);
  const sAId = nextId("s", next.segments);
  const sBId = nextId("s", [...next.segments, { id: sAId }]);

  let vx: number;
  let vy: number;
  let sA: VectorSegment;
  let sB: VectorSegment;

  if (cubic.line) {
    const mid = lerp(cubic.p0, cubic.p3, clamped);
    vx = mid.x;
    vy = mid.y;
    sA = { id: sAId, start: seg.start, end: vertexId };
    sB = { id: sBId, start: vertexId, end: seg.end };
  } else {
    const q0 = lerp(cubic.p0, cubic.p1, clamped);
    const q1 = lerp(cubic.p1, cubic.p2, clamped);
    const q2 = lerp(cubic.p2, cubic.p3, clamped);
    const r0 = lerp(q0, q1, clamped);
    const r1 = lerp(q1, q2, clamped);
    const mid = lerp(r0, r1, clamped);
    vx = mid.x;
    vy = mid.y;
    sA = {
      id: sAId,
      start: seg.start,
      end: vertexId,
      tangentStart: { x: q0.x - cubic.p0.x, y: q0.y - cubic.p0.y },
      tangentEnd: { x: r0.x - mid.x, y: r0.y - mid.y },
    };
    sB = {
      id: sBId,
      start: vertexId,
      end: seg.end,
      tangentStart: { x: r1.x - mid.x, y: r1.y - mid.y },
      tangentEnd: { x: q2.x - cubic.p3.x, y: q2.y - cubic.p3.y },
    };
  }

  const preSegs = segmentMap(next);
  next.vertices.push({ id: vertexId, x: vx, y: vy, mirror: "angle" });
  next.segments.splice(segIndex, 1, sA, sB);

  // Orient each pre-split loop with orientLoop so even 2-segment closed faces preserve winding order.
  for (const region of next.regions) {
    region.loops = region.loops.map((loop) => {
      const idx = loop.indexOf(segId);
      if (idx === -1) return loop;
      const oriented = orientLoop(loop, preSegs);
      const step = oriented?.find((entry) => entry.seg.id === segId);
      const forward = step ? step.forward : true;
      const replacement = forward ? [sAId, sBId] : [sBId, sAId];
      return [...loop.slice(0, idx), ...replacement, ...loop.slice(idx + 1)];
    });
  }

  return { network: next, vertexId, segmentIds: [sAId, sBId] };
}

function pruneInvalidRegions(net: VectorNetwork) {
  const segIds = new Set(net.segments.map((s) => s.id));
  const validLoop = (loop: string[]) => loop.length >= 2 && loop.every((id) => segIds.has(id));
  net.regions = net.regions
    .filter((r) => r.loops[0] && validLoop(r.loops[0]))
    .map((r) => ({ ...r, loops: r.loops.filter(validLoop) }));
}

export function deleteVectorSegment(net: VectorNetwork, segId: string): VectorNetwork {
  const next = cloneVectorNetwork(net);
  next.segments = next.segments.filter((s) => s.id !== segId);
  pruneInvalidRegions(next);
  return next;
}

export function deleteVectorVertices(net: VectorNetwork, vertexIds: string[]): VectorNetwork {
  if (!vertexIds.length) return net;
  const dead = new Set(vertexIds);
  const next = cloneVectorNetwork(net);
  next.vertices = next.vertices.filter((v) => !dead.has(v.id));
  next.segments = next.segments.filter((s) => !dead.has(s.start) && !dead.has(s.end));
  pruneInvalidRegions(next);
  return next;
}

/** Fuses `fromId` into `toId`, preserving all incident segments and creating true multi-way junctions. */
export function mergeVectorVertices(net: VectorNetwork, fromId: string, toId: string): VectorNetwork {
  if (fromId === toId) return net;
  const next = cloneVectorNetwork(net);
  const hasFrom = next.vertices.some((v) => v.id === fromId);
  const hasTo = next.vertices.some((v) => v.id === toId);
  if (!hasFrom || !hasTo) return net;

  for (const seg of next.segments) {
    if (seg.start === fromId) seg.start = toId;
    if (seg.end === fromId) seg.end = toId;
  }
  const collapsed = new Set(next.segments.filter((seg) => seg.start === seg.end).map((seg) => seg.id));
  next.segments = next.segments.filter((seg) => seg.start !== seg.end);
  next.vertices = next.vertices.filter((v) => v.id !== fromId);
  if (collapsed.size) {
    for (const region of next.regions) {
      region.loops = region.loops.map((loop) => loop.filter((id) => !collapsed.has(id)));
    }
  }
  pruneInvalidRegions(next);
  return next;
}

export function toggleVectorVertexSmooth(net: VectorNetwork, vertexId: string): VectorNetwork {
  const next = cloneVectorNetwork(net);
  const vertex = next.vertices.find((v) => v.id === vertexId);
  if (!vertex) return net;
  const inc = incidentSegments(next, vertexId);
  if (inc.length !== 2) return net;
  const [a, b] = inc as [(typeof inc)[0], (typeof inc)[1]];
  const verts = vertexMap(next);
  const otherA = verts.get(a.otherId);
  const otherB = verts.get(b.otherId);
  if (!otherA || !otherB) return net;

  const hasT =
    hasOffset(a.end === "start" ? a.segment.tangentStart : a.segment.tangentEnd) ||
    hasOffset(b.end === "start" ? b.segment.tangentStart : b.segment.tangentEnd);

  if (hasT) {
    if (a.end === "start") delete a.segment.tangentStart;
    else delete a.segment.tangentEnd;
    if (b.end === "start") delete b.segment.tangentStart;
    else delete b.segment.tangentEnd;
    vertex.mirror = "none";
    return next;
  }

  const dx = otherB.x - otherA.x;
  const dy = otherB.y - otherA.y;
  const span = Math.hypot(dx, dy);
  if (span < 1e-6) return next;
  const ux = dx / span;
  const uy = dy / span;
  const dA = Math.hypot(otherA.x - vertex.x, otherA.y - vertex.y) / 3;
  const dB = Math.hypot(otherB.x - vertex.x, otherB.y - vertex.y) / 3;
  const tA = { x: -ux * dA, y: -uy * dA };
  const tB = { x: ux * dB, y: uy * dB };
  if (a.end === "start") a.segment.tangentStart = tA;
  else a.segment.tangentEnd = tA;
  if (b.end === "start") b.segment.tangentStart = tB;
  else b.segment.tangentEnd = tB;
  vertex.mirror = "angle";
  return next;
}

// ---- Planar face detection & Paint Bucket ----

type HalfEdge = {
  id: string;
  segId: string;
  dir: 1 | -1;
  from: string;
  to: string;
  angle: number;
  tieAngle: number;
  twinId: string;
};

function halfEdgeAngles(
  seg: VectorSegment,
  forward: boolean,
  verts: Map<string, VectorVertex>,
): { angle: number; tieAngle: number } {
  const a = verts.get(forward ? seg.start : seg.end);
  const b = verts.get(forward ? seg.end : seg.start);
  if (!a || !b) return { angle: 0, tieAngle: 0 };
  const tOut = forward ? seg.tangentStart : seg.tangentEnd;
  const tIn = forward ? seg.tangentEnd : seg.tangentStart;
  const cubic = {
    p0: { x: a.x, y: a.y },
    p1: tOut ? { x: a.x + tOut.x, y: a.y + tOut.y } : { x: a.x, y: a.y },
    p2: tIn ? { x: b.x + tIn.x, y: b.y + tIn.y } : { x: b.x, y: b.y },
    p3: { x: b.x, y: b.y },
    line: !hasOffset(tOut) && !hasOffset(tIn),
  };
  const tangentVec = hasOffset(tOut) ? tOut : { x: b.x - a.x, y: b.y - a.y };
  const near = cubic.line ? b : cubicPoint(cubic, 0.05);
  return {
    angle: Math.atan2(tangentVec.y, tangentVec.x),
    tieAngle: Math.atan2(near.y - a.y, near.x - a.x),
  };
}

function sampleHalfEdge(seg: VectorSegment, forward: boolean, verts: Map<string, VectorVertex>): Vec[] {
  const cubic = segmentCubic({ vertices: [], segments: [], regions: [] }, seg, verts);
  if (!cubic) return [];
  if (cubic.line) return forward ? [cubic.p3] : [cubic.p0];
  const steps = 12;
  const pts: Vec[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = forward ? i / steps : 1 - i / steps;
    pts.push(cubicPoint(cubic, t));
  }
  return pts;
}

function signedPolygonArea(poly: Vec[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i] as Vec;
    const q = poly[(i + 1) % poly.length] as Vec;
    sum += p.x * q.y - q.x * p.y;
  }
  return sum * 0.5;
}

function pointInPolygon(point: Vec, poly: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const pi = poly[i] as Vec;
    const pj = poly[j] as Vec;
    const intersect =
      pi.y > point.y !== pj.y > point.y && point.x < ((pj.x - pi.x) * (point.y - pi.y)) / (pj.y - pi.y) + pi.x;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Finds minimal bounded faces in the planar vector graph using a pruned 2-core + half-edge DCEL walk.
 * Open/dangling spurs are pruned first so they never corrupt face boundaries.
 */
export function findEnclosedFaces(net: VectorNetwork): EnclosedFace[] {
  if (net.segments.length < 2) return [];
  const verts = vertexMap(net);
  const segs = segmentMap(net);

  // Iteratively prune degree-1 vertices so dangling pen tails do not create false half-edge bounces.
  const activeSegs = new Set(net.segments.filter((s) => s.start !== s.end).map((s) => s.id));
  let changed = true;
  while (changed) {
    changed = false;
    const degree = new Map<string, number>();
    for (const id of activeSegs) {
      const s = segs.get(id);
      if (!s) continue;
      degree.set(s.start, (degree.get(s.start) ?? 0) + 1);
      degree.set(s.end, (degree.get(s.end) ?? 0) + 1);
    }
    for (const id of [...activeSegs]) {
      const s = segs.get(id);
      if (!s) continue;
      if ((degree.get(s.start) ?? 0) < 2 || (degree.get(s.end) ?? 0) < 2) {
        activeSegs.delete(id);
        changed = true;
      }
    }
  }
  if (activeSegs.size < 2) return [];

  const halfEdges = new Map<string, HalfEdge>();
  const outgoing = new Map<string, HalfEdge[]>();

  for (const segId of activeSegs) {
    const seg = segs.get(segId);
    if (!seg) continue;
    const fwdId = `${segId}:+`;
    const revId = `${segId}:-`;
    const fwdAngles = halfEdgeAngles(seg, true, verts);
    const revAngles = halfEdgeAngles(seg, false, verts);
    const fwd: HalfEdge = {
      id: fwdId,
      segId,
      dir: 1,
      from: seg.start,
      to: seg.end,
      ...fwdAngles,
      twinId: revId,
    };
    const rev: HalfEdge = {
      id: revId,
      segId,
      dir: -1,
      from: seg.end,
      to: seg.start,
      ...revAngles,
      twinId: fwdId,
    };
    halfEdges.set(fwdId, fwd);
    halfEdges.set(revId, rev);
    outgoing.set(seg.start, [...(outgoing.get(seg.start) ?? []), fwd]);
    outgoing.set(seg.end, [...(outgoing.get(seg.end) ?? []), rev]);
  }

  const indexAtVertex = new Map<string, number>();
  for (const [, list] of outgoing) {
    list.sort((a, b) => {
      if (Math.abs(a.angle - b.angle) > 1e-6) return a.angle - b.angle;
      return a.tieAngle - b.tieAngle;
    });
    list.forEach((he, i) => {
      indexAtVertex.set(he.id, i);
    });
  }

  const nextEdge = new Map<string, string>();
  for (const he of halfEdges.values()) {
    const list = outgoing.get(he.to);
    const twinIdx = indexAtVertex.get(he.twinId);
    if (!list?.length || twinIdx === undefined) continue;
    const prev = list[(twinIdx - 1 + list.length) % list.length];
    if (prev) nextEdge.set(he.id, prev.id);
  }

  const visited = new Set<string>();
  const faces: EnclosedFace[] = [];
  const seenKeys = new Set<string>();

  for (const seed of halfEdges.values()) {
    if (visited.has(seed.id)) continue;
    const cycle: HalfEdge[] = [];
    let cur: string | undefined = seed.id;
    let safety = 0;
    while (cur && !visited.has(cur) && safety++ <= halfEdges.size) {
      visited.add(cur);
      const edge = halfEdges.get(cur);
      if (!edge) break;
      cycle.push(edge);
      cur = nextEdge.get(cur);
    }
    if (cur !== seed.id || cycle.length < 2) continue;

    const firstStart = verts.get(cycle[0]?.from ?? "");
    if (!firstStart) continue;
    const polygon: Vec[] = [{ x: firstStart.x, y: firstStart.y }];
    for (const edge of cycle) {
      const seg = segs.get(edge.segId);
      if (!seg) continue;
      polygon.push(...sampleHalfEdge(seg, edge.dir === 1, verts));
    }
    if (polygon.length > 1) polygon.pop();
    const area = signedPolygonArea(polygon);
    // Bounded minimal faces wind positively in screen coordinates (+x right, +y down).
    if (area <= 1e-2) continue;

    const loop = cycle.map((e) => e.segId);
    const key = [...loop].sort().join(",");
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    faces.push({ loop, area, polygon });
  }

  return faces.sort((a, b) => a.area - b.area);
}

export function hitTestVectorFace(net: VectorNetwork, point: Vec): EnclosedFace | null {
  for (const face of findEnclosedFaces(net)) {
    if (pointInPolygon(point, face.polygon)) return face;
  }
  return null;
}

export const canonicalLoopKey = (loop: string[]) => [...loop].sort().join(",");

/** Toggles a region fill on the minimal enclosed face under `point` (Paint Bucket tool). */
export function toggleVectorRegionFill(net: VectorNetwork, point: Vec, fill: string): VectorNetwork {
  const face = hitTestVectorFace(net, point);
  if (!face) return net;
  const targetKey = canonicalLoopKey(face.loop);
  const next = cloneVectorNetwork(net);
  const existingIndex = next.regions.findIndex((r) => r.loops[0] && canonicalLoopKey(r.loops[0]) === targetKey);
  if (existingIndex >= 0) {
    const existing = next.regions[existingIndex];
    if (existing && existing.fill === fill) {
      next.regions.splice(existingIndex, 1);
    } else if (existing) {
      existing.fill = fill;
    }
    return next;
  }
  next.regions.push({
    id: nextId("r", next.regions),
    loops: [face.loop],
    fill,
  });
  return next;
}
