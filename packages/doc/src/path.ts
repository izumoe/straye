// Vector paths for the pen tool and path editing. An SVG path's `d` is read into subpaths of anchors, each anchor
// with optional incoming and outgoing control points (absolute coordinates), so every segment is a line or a cubic
// Bezier. Quadratics and arcs are converted to cubics on the way in. Everything here is pure and runs anywhere.

export type Vec = { x: number; y: number };

/** A point on the path. `in` is the control point before it, `out` the one after it; absent means a sharp corner. */
export type Anchor = { x: number; y: number; in?: Vec; out?: Vec };

export type SubPath = { anchors: Anchor[]; closed: boolean };

export type Box = { x: number; y: number; width: number; height: number };

/** A segment between two anchors: a line when neither side has a control point. */
export type Segment = { p0: Vec; p1: Vec; p2: Vec; p3: Vec; line: boolean };

// ---- Parsing ----

const COMMAND = /[MmLlHhVvCcSsQqTtAaZz]/;

function tokenize(d: string): (string | number)[] {
  const out: (string | number)[] = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  for (const match of d.matchAll(re)) {
    if (match[1]) out.push(match[1]);
    else if (match[2] !== undefined) out.push(Number(match[2]));
  }
  return out;
}

/**
 * Arc flags may be written without separators ("a1 1 0 011 1"), so they are read one character at a time. This
 * re-reads the raw text for an arc's flags when the tokenizer glued them into one number.
 */
function readArcArgs(tokens: (string | number)[], at: number): { values: number[]; next: number } | null {
  const values: number[] = [];
  let i = at;
  while (values.length < 7 && i < tokens.length) {
    const token = tokens[i];
    if (typeof token !== "number") return null;
    const slot = values.length;
    if ((slot === 3 || slot === 4) && !Number.isInteger(token)) return null;
    if ((slot === 3 || slot === 4) && token > 1) {
      // "011" became 11: split its digits into flags and the next number.
      const digits = String(token);
      values.push(Number(digits[0]));
      const rest = digits.slice(1);
      if (slot === 3 && rest.length) {
        values.push(Number(rest[0]));
        if (rest.length > 1) values.push(Number(rest.slice(1)));
      } else if (rest.length) values.push(Number(rest));
      i++;
      continue;
    }
    values.push(token);
    i++;
  }
  return values.length === 7 ? { values, next: i } : null;
}

/** Parses SVG path data into subpaths. Unknown or broken tails are dropped, like a browser does. */
export function parsePath(d: string): SubPath[] {
  const tokens = tokenize(d);
  const paths: SubPath[] = [];
  let current: SubPath | null = null;
  let pen: Vec = { x: 0, y: 0 };
  let start: Vec = { x: 0, y: 0 };
  let lastCubic: Vec | null = null;
  let lastQuad: Vec | null = null;
  let i = 0;
  let command = "";

  const last = () => current?.anchors[current.anchors.length - 1];
  const moveTo = (p: Vec) => {
    current = { anchors: [{ x: p.x, y: p.y }], closed: false };
    paths.push(current);
    pen = p;
    start = p;
  };
  const ensure = () => {
    if (!current || current.closed) moveTo(pen);
  };
  const lineTo = (p: Vec) => {
    ensure();
    (current as SubPath).anchors.push({ x: p.x, y: p.y });
    pen = p;
  };
  const cubicTo = (c1: Vec, c2: Vec, p: Vec) => {
    ensure();
    const previous = last() as Anchor;
    previous.out = { x: c1.x, y: c1.y };
    (current as SubPath).anchors.push({ x: p.x, y: p.y, in: { x: c2.x, y: c2.y } });
    pen = p;
  };
  const num = () => {
    const token = tokens[i];
    if (typeof token !== "number") throw new Error("number");
    i++;
    return token;
  };

  try {
    while (i < tokens.length) {
      const token = tokens[i];
      if (typeof token === "string") {
        command = token;
        i++;
        if (command === "Z" || command === "z") {
          if (current) closeSubPath(current);
          pen = start;
          lastCubic = lastQuad = null;
          continue;
        }
      } else if (!command || command === "Z" || command === "z") break;

      const relative = command === command.toLowerCase();
      const base = relative ? pen : { x: 0, y: 0 };
      const point = () => {
        const x = num();
        const y = num();
        return { x: base.x + x, y: base.y + y };
      };
      switch (command.toUpperCase()) {
        case "M": {
          moveTo(point());
          // Pairs after a move are implicit line-tos.
          command = relative ? "l" : "L";
          lastCubic = lastQuad = null;
          break;
        }
        case "L":
          lineTo(point());
          lastCubic = lastQuad = null;
          break;
        case "H":
          lineTo({ x: (relative ? pen.x : 0) + num(), y: pen.y });
          lastCubic = lastQuad = null;
          break;
        case "V":
          lineTo({ x: pen.x, y: (relative ? pen.y : 0) + num() });
          lastCubic = lastQuad = null;
          break;
        case "C": {
          const c1 = point();
          const c2 = point();
          const p = point();
          cubicTo(c1, c2, p);
          lastCubic = c2;
          lastQuad = null;
          break;
        }
        case "S": {
          const c1 = lastCubic ? { x: 2 * pen.x - lastCubic.x, y: 2 * pen.y - lastCubic.y } : { ...pen };
          const c2 = point();
          const p = point();
          cubicTo(c1, c2, p);
          lastCubic = c2;
          lastQuad = null;
          break;
        }
        case "Q": {
          const q: Vec = point();
          const p: Vec = point();
          cubicTo(lerp(pen, q, 2 / 3), lerp(p, q, 2 / 3), p);
          lastQuad = q;
          lastCubic = null;
          break;
        }
        case "T": {
          const q: Vec = lastQuad ? { x: 2 * pen.x - lastQuad.x, y: 2 * pen.y - lastQuad.y } : { ...pen };
          const p = point();
          cubicTo(lerp(pen, q, 2 / 3), lerp(p, q, 2 / 3), p);
          lastQuad = q;
          lastCubic = null;
          break;
        }
        case "A": {
          const args = readArcArgs(tokens, i);
          if (!args) throw new Error("arc");
          i = args.next;
          const [rx = 0, ry = 0, rotation = 0, large = 0, sweep = 0, x = 0, y = 0] = args.values;
          const end = { x: base.x + x, y: base.y + y };
          for (const [c1, c2, p] of arcToCubics(pen, end, rx, ry, rotation, !!large, !!sweep)) cubicTo(c1, c2, p);
          if (arcToCubics(pen, end, rx, ry, rotation, !!large, !!sweep).length === 0) lineTo(end);
          pen = end;
          lastCubic = lastQuad = null;
          break;
        }
        default:
          i++;
      }
    }
  } catch {
    // A truncated command ends the path where it broke.
  }
  return paths.filter((path) => path.anchors.length > 0);
}

/** Closing: when the last anchor sits on the first, they become one anchor that keeps both control points. */
function closeSubPath(path: SubPath) {
  path.closed = true;
  const { anchors } = path;
  if (anchors.length < 2) return;
  const first = anchors[0] as Anchor;
  const final = anchors[anchors.length - 1] as Anchor;
  if (near(first, final)) {
    if (final.in) first.in = final.in;
    anchors.pop();
  }
}

// ---- Arcs ----

/** SVG arc to cubic Beziers (SVG 1.1 appendix F.6.5, then one cubic per quarter turn at most). */
export function arcToCubics(
  from: Vec,
  to: Vec,
  rxIn: number,
  ryIn: number,
  rotationDeg: number,
  large: boolean,
  sweep: boolean,
): [Vec, Vec, Vec][] {
  if (near(from, to)) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) return [[{ ...from }, { ...to }, { ...to }]];
  const phi = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from.x - to.x) / 2;
  const dy = (from.y - to.y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let factor = Math.sqrt(Math.max(0, numerator / denominator));
  if (large === sweep) factor = -factor;
  const cx1 = (factor * rx * y1) / ry;
  const cy1 = (-factor * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (from.x + to.x) / 2;
  const cy = sin * cx1 + cos * cy1 + (from.y + to.y) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const theta1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let delta = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;

  const count = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / count;
  const k = (4 / 3) * Math.tan(step / 4);
  const point = (t: number) => {
    const x = rx * Math.cos(t);
    const y = ry * Math.sin(t);
    return { x: cos * x - sin * y + cx, y: sin * x + cos * y + cy };
  };
  const derivative = (t: number) => {
    const x = -rx * Math.sin(t);
    const y = ry * Math.cos(t);
    return { x: cos * x - sin * y, y: sin * x + cos * y };
  };
  const out: [Vec, Vec, Vec][] = [];
  let t = theta1;
  for (let n = 0; n < count; n++) {
    const a = point(t);
    const b = point(t + step);
    const da = derivative(t);
    const db = derivative(t + step);
    const end = n === count - 1 ? { ...to } : b;
    out.push([{ x: a.x + k * da.x, y: a.y + k * da.y }, { x: b.x - k * db.x, y: b.y - k * db.y }, end]);
    t += step;
  }
  return out;
}

// ---- Writing ----

/** Up to three decimals, no trailing zeros, "-0" as "0". */
export function fmtNumber(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

const pt = (p: Vec) => `${fmtNumber(p.x)} ${fmtNumber(p.y)}`;

export function serializePath(paths: SubPath[]): string {
  const parts: string[] = [];
  for (const path of paths) {
    const { anchors } = path;
    const first = anchors[0];
    if (!first) continue;
    parts.push(`M${pt(first)}`);
    const count = path.closed ? anchors.length : anchors.length - 1;
    for (let i = 0; i < count; i++) {
      const a = anchors[i] as Anchor;
      const b = anchors[(i + 1) % anchors.length] as Anchor;
      const closing = path.closed && i === anchors.length - 1;
      if (!a.out && !b.in) {
        // The closing straight segment is what Z draws.
        if (!closing) parts.push(`L${pt(b)}`);
      } else parts.push(`C${pt(a.out ?? a)} ${pt(b.in ?? b)} ${pt(b)}`);
    }
    if (path.closed) parts.push("Z");
  }
  return parts.join(" ");
}

// ---- Segments and geometry ----

export function segments(path: SubPath): Segment[] {
  const out: Segment[] = [];
  const { anchors } = path;
  const count = path.closed ? anchors.length : anchors.length - 1;
  for (let i = 0; i < count; i++) {
    const a = anchors[i] as Anchor;
    const b = anchors[(i + 1) % anchors.length] as Anchor;
    const p0 = { x: a.x, y: a.y };
    const p3 = { x: b.x, y: b.y };
    const line = !a.out && !b.in;
    // A line's control points sit at its thirds, so t runs evenly along it, as it does for lerp.
    out.push({
      p0,
      p1: line ? lerp(p0, p3, 1 / 3) : (a.out ?? p0),
      p2: line ? lerp(p0, p3, 2 / 3) : (b.in ?? p3),
      p3,
      line,
    });
  }
  return out;
}

export function lerp(a: Vec, b: Vec, t: number): Vec {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

export function cubicPoint(s: Segment, t: number): Vec {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * s.p0.x + b * s.p1.x + c * s.p2.x + d * s.p3.x,
    y: a * s.p0.y + b * s.p1.y + c * s.p2.y + d * s.p3.y,
  };
}

/** De Casteljau: the two halves of a segment split at `t`. */
export function splitSegment(s: Segment, t: number): [Segment, Segment] {
  const a = lerp(s.p0, s.p1, t);
  const b = lerp(s.p1, s.p2, t);
  const c = lerp(s.p2, s.p3, t);
  const ab = lerp(a, b, t);
  const bc = lerp(b, c, t);
  const mid = lerp(ab, bc, t);
  return [
    { p0: s.p0, p1: a, p2: ab, p3: mid, line: s.line },
    { p0: mid, p1: bc, p2: c, p3: s.p3, line: s.line },
  ];
}

/** Parameters in (0, 1) where one coordinate of a cubic has a turning point. */
function extremaTs(a: number, b: number, c: number, d: number): number[] {
  // Derivative: 3[(b-a)(1-t)^2 + 2(c-b)t(1-t) + (d-c)t^2], a quadratic in t.
  const qa = -a + 3 * b - 3 * c + d;
  const qb = 2 * (a - 2 * b + c);
  const qc = b - a;
  const out: number[] = [];
  if (Math.abs(qa) < 1e-12) {
    if (Math.abs(qb) > 1e-12) out.push(-qc / qb);
  } else {
    const disc = qb * qb - 4 * qa * qc;
    if (disc >= 0) {
      const root = Math.sqrt(disc);
      out.push((-qb + root) / (2 * qa), (-qb - root) / (2 * qa));
    }
  }
  return out.filter((t) => t > 0 && t < 1);
}

/** The exact geometric bounds of the paths (control points that stick out don't count). */
export function pathBounds(paths: SubPath[]): Box | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const add = (p: Vec) => {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  };
  for (const path of paths) {
    for (const anchor of path.anchors) add(anchor);
    for (const s of segments(path)) {
      if (s.line) continue;
      for (const t of [...extremaTs(s.p0.x, s.p1.x, s.p2.x, s.p3.x), ...extremaTs(s.p0.y, s.p1.y, s.p2.y, s.p3.y)])
        add(cubicPoint(s, t));
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export type Hit = { path: number; segment: number; t: number; point: Vec; distance: number };

/** The closest point on any segment to `point`: a coarse sample, then refined by bisection around the best one. */
export function nearestOnPath(paths: SubPath[], point: Vec): Hit | null {
  let best: Hit | null = null;
  paths.forEach((path, pathIndex) => {
    segments(path).forEach((s, segmentIndex) => {
      const steps = 48;
      let bestT = 0;
      let bestD = Number.POSITIVE_INFINITY;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const d = dist(cubicPoint(s, t), point);
        if (d < bestD) {
          bestD = d;
          bestT = t;
        }
      }
      let lo = Math.max(0, bestT - 1 / steps);
      let hi = Math.min(1, bestT + 1 / steps);
      for (let n = 0; n < 30; n++) {
        const a = lo + (hi - lo) / 3;
        const b = hi - (hi - lo) / 3;
        if (dist(cubicPoint(s, a), point) < dist(cubicPoint(s, b), point)) hi = b;
        else lo = a;
      }
      const t = (lo + hi) / 2;
      const on = cubicPoint(s, t);
      const d = dist(on, point);
      if (!best || d < best.distance) best = { path: pathIndex, segment: segmentIndex, t, point: on, distance: d };
    });
  });
  return best;
}

export function dist(a: Vec, b: Vec): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function near(a: Vec, b: Vec, epsilon = 1e-6): boolean {
  return Math.abs(a.x - b.x) < epsilon && Math.abs(a.y - b.y) < epsilon;
}

// ---- Editing (every function returns new subpaths; the input is left as it was) ----

export function clonePaths(paths: SubPath[]): SubPath[] {
  return paths.map((path) => ({
    closed: path.closed,
    anchors: path.anchors.map((a) => ({
      x: a.x,
      y: a.y,
      ...(a.in ? { in: { ...a.in } } : {}),
      ...(a.out ? { out: { ...a.out } } : {}),
    })),
  }));
}

/** Adds an anchor on a segment at `t` without changing the curve's shape. */
export function insertAnchor(paths: SubPath[], pathIndex: number, segmentIndex: number, t: number): SubPath[] {
  const out = clonePaths(paths);
  const path = out[pathIndex];
  if (!path) return out;
  const s = segments(path)[segmentIndex];
  if (!s) return out;
  const a = path.anchors[segmentIndex] as Anchor;
  const bIndex = (segmentIndex + 1) % path.anchors.length;
  const b = path.anchors[bIndex] as Anchor;
  if (s.line) {
    const p = lerp(s.p0, s.p3, t);
    path.anchors.splice(segmentIndex + 1, 0, { x: p.x, y: p.y });
    return out;
  }
  const [left, right] = splitSegment(s, t);
  a.out = left.p1;
  b.in = right.p2;
  path.anchors.splice(segmentIndex + 1, 0, { x: left.p3.x, y: left.p3.y, in: left.p2, out: right.p1 });
  return out;
}

/** Removes anchors. A subpath left with fewer than two anchors goes; a closed one with two opens up. */
export function removeAnchors(paths: SubPath[], which: { path: number; anchor: number }[]): SubPath[] {
  const out = clonePaths(paths);
  const drop = new Map<number, Set<number>>();
  for (const { path, anchor } of which) {
    const set = drop.get(path) ?? new Set<number>();
    set.add(anchor);
    drop.set(path, set);
  }
  return out
    .map((path, pathIndex) => {
      const set = drop.get(pathIndex);
      if (!set) return path;
      const anchors = path.anchors.filter((_, i) => !set.has(i));
      return { anchors, closed: path.closed && anchors.length > 2 };
    })
    .filter((path) => path.anchors.length >= 2);
}

/** Moves one anchor and its control points with it. */
export function moveAnchor(paths: SubPath[], pathIndex: number, anchorIndex: number, to: Vec): SubPath[] {
  const out = clonePaths(paths);
  const anchor = out[pathIndex]?.anchors[anchorIndex];
  if (!anchor) return out;
  const dx = to.x - anchor.x;
  const dy = to.y - anchor.y;
  anchor.x = to.x;
  anchor.y = to.y;
  if (anchor.in) anchor.in = { x: anchor.in.x + dx, y: anchor.in.y + dy };
  if (anchor.out) anchor.out = { x: anchor.out.x + dx, y: anchor.out.y + dy };
  return out;
}

/**
 * Moves a control point. `mirror` keeps the opposite one on a straight line through the anchor (a smooth point):
 * "angle" keeps its own length, "full" matches length too (what the pen does while dragging out a new point).
 */
export function moveHandle(
  paths: SubPath[],
  pathIndex: number,
  anchorIndex: number,
  side: "in" | "out",
  to: Vec,
  mirror: "none" | "angle" | "full" = "angle",
): SubPath[] {
  const out = clonePaths(paths);
  const anchor = out[pathIndex]?.anchors[anchorIndex];
  if (!anchor) return out;
  anchor[side] = { x: to.x, y: to.y };
  const other = side === "in" ? "out" : "in";
  const dx = to.x - anchor.x;
  const dy = to.y - anchor.y;
  const length = Math.hypot(dx, dy);
  if (mirror === "full") anchor[other] = { x: anchor.x - dx, y: anchor.y - dy };
  else if (mirror === "angle" && anchor[other] && length > 1e-9) {
    const current = anchor[other] as Vec;
    const keep = Math.hypot(current.x - anchor.x, current.y - anchor.y);
    anchor[other] = { x: anchor.x - (dx / length) * keep, y: anchor.y - (dy / length) * keep };
  }
  return out;
}

/** Whether a point's control points sit on one line through it (a smooth point). */
export function isSmooth(anchor: Anchor): boolean {
  if (!anchor.in || !anchor.out) return false;
  const a = { x: anchor.in.x - anchor.x, y: anchor.in.y - anchor.y };
  const b = { x: anchor.out.x - anchor.x, y: anchor.out.y - anchor.y };
  const la = Math.hypot(a.x, a.y);
  const lb = Math.hypot(b.x, b.y);
  if (la < 1e-9 || lb < 1e-9) return false;
  return Math.abs((a.x * b.y - a.y * b.x) / (la * lb)) < 0.01 && a.x * b.x + a.y * b.y < 0;
}

/**
 * Double click on a point: a curve point becomes a sharp corner; a corner becomes smooth, with control points
 * along the line between its neighbours, a third of the way to each.
 */
export function toggleSmooth(paths: SubPath[], pathIndex: number, anchorIndex: number): SubPath[] {
  const out = clonePaths(paths);
  const path = out[pathIndex];
  const anchor = path?.anchors[anchorIndex];
  if (!path || !anchor) return out;
  if (anchor.in || anchor.out) {
    delete anchor.in;
    delete anchor.out;
    return out;
  }
  const count = path.anchors.length;
  const prev = anchorIndex > 0 || path.closed ? path.anchors[(anchorIndex - 1 + count) % count] : undefined;
  const next = anchorIndex < count - 1 || path.closed ? path.anchors[(anchorIndex + 1) % count] : undefined;
  const from = prev ?? anchor;
  const to = next ?? anchor;
  let tx = to.x - from.x;
  let ty = to.y - from.y;
  const length = Math.hypot(tx, ty);
  if (length < 1e-9) {
    tx = 1;
    ty = 0;
  } else {
    tx /= length;
    ty /= length;
  }
  const before = prev ? dist(prev, anchor) / 3 : 0;
  const after = next ? dist(next, anchor) / 3 : 0;
  if (prev) anchor.in = { x: anchor.x - tx * before, y: anchor.y - ty * before };
  if (next) anchor.out = { x: anchor.x + tx * after, y: anchor.y + ty * after };
  return out;
}

/** The same subpath drawn the other way round: anchors in reverse order, each one's control points swapped. */
export function reverseSubPath(path: SubPath): SubPath {
  return {
    closed: path.closed,
    anchors: [...path.anchors].reverse().map((a) => ({
      x: a.x,
      y: a.y,
      ...(a.out ? { in: { ...a.out } } : {}),
      ...(a.in ? { out: { ...a.in } } : {}),
    })),
  };
}

/**
 * The pen carrying on an open subpath: `anchors` are the subpath's anchors ordered so the end it continued from
 * comes before the new ones (reversed when it continued from the start), and the result is put back in its place,
 * in the subpath's own direction.
 */
export function continueSubPath(
  paths: SubPath[],
  pathIndex: number,
  anchors: Anchor[],
  fromStart: boolean,
  closed: boolean,
): SubPath[] {
  const out = clonePaths(paths);
  if (!out[pathIndex]) return out;
  const drawn = clonePaths([{ anchors, closed }])[0] as SubPath;
  out[pathIndex] = fromStart ? reverseSubPath(drawn) : drawn;
  return out;
}

/** Applies an affine map (a b c d e f, as in SVG's matrix()) to every point. */
export function transformPaths(
  paths: SubPath[],
  m: { a: number; b: number; c: number; d: number; e: number; f: number },
): SubPath[] {
  const map = (p: Vec): Vec => ({ x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f });
  return paths.map((path) => ({
    closed: path.closed,
    anchors: path.anchors.map((a) => {
      const moved: Anchor = map(a);
      if (a.in) moved.in = map(a.in);
      if (a.out) moved.out = map(a.out);
      return moved;
    }),
  }));
}

export function translatePaths(paths: SubPath[], dx: number, dy: number): SubPath[] {
  return transformPaths(paths, { a: 1, b: 0, c: 0, d: 1, e: dx, f: dy });
}

export function scalePaths(paths: SubPath[], sx: number, sy: number, origin: Vec = { x: 0, y: 0 }): SubPath[] {
  return transformPaths(paths, { a: sx, b: 0, c: 0, d: sy, e: origin.x - sx * origin.x, f: origin.y - sy * origin.y });
}

/** Bends one segment directly by dragging a point at parameter `t` by `delta`, preserving smoothness math cleanly. */
export function bendSegment(
  paths: SubPath[],
  pathIndex: number,
  segmentIndex: number,
  t: number,
  delta: Vec,
): SubPath[] {
  const out = clonePaths(paths);
  const sub = out[pathIndex];
  if (!sub || sub.anchors.length < 2) return out;
  const maxSeg = sub.closed ? sub.anchors.length : sub.anchors.length - 1;
  if (segmentIndex < 0 || segmentIndex >= maxSeg) return out;
  const a = sub.anchors[segmentIndex] as Anchor;
  const b = sub.anchors[(segmentIndex + 1) % sub.anchors.length] as Anchor;
  const u = Math.max(0.15, Math.min(0.85, t));
  const p1 = a.out ?? lerp(a, b, 1 / 3);
  const p2 = b.in ?? lerp(a, b, 2 / 3);
  const b1 = 3 * (1 - u) * (1 - u) * u;
  const b2 = 3 * (1 - u) * u * u;
  const s = 1 / (b1 * (1 - u) + b2 * u);
  a.out = { x: p1.x + delta.x * s * (1 - u), y: p1.y + delta.y * s * (1 - u) };
  b.in = { x: p2.x + delta.x * s * u, y: p2.y + delta.y * s * u };
  return out;
}

/** Removes one control handle ("in" or "out") from an anchor without touching its sibling handle. */
export function clearHandle(paths: SubPath[], pathIndex: number, anchorIndex: number, side: "in" | "out"): SubPath[] {
  const out = clonePaths(paths);
  const anchor = out[pathIndex]?.anchors[anchorIndex];
  if (anchor) delete anchor[side];
  return out;
}

/**
 * Cuts a segment out of a subpath: a closed subpath opens with the cut endpoints clean; an open subpath splits
 * into two pieces (dropping either half if it would be left with fewer than two points).
 */
export function cutSegment(paths: SubPath[], pathIndex: number, segmentIndex: number): SubPath[] {
  const out = clonePaths(paths);
  const sub = out[pathIndex];
  if (!sub || sub.anchors.length < 2) return out;
  const count = sub.anchors.length;
  const maxSeg = sub.closed ? count : count - 1;
  if (segmentIndex < 0 || segmentIndex >= maxSeg) return out;
  if (sub.closed) {
    const rotated = [...sub.anchors.slice(segmentIndex + 1), ...sub.anchors.slice(0, segmentIndex + 1)];
    const first = rotated[0];
    const last = rotated[rotated.length - 1];
    if (first) delete first.in;
    if (last) delete last.out;
    out[pathIndex] = { closed: false, anchors: rotated };
    return out;
  }
  const replacement: SubPath[] = [];
  const before = sub.anchors.slice(0, segmentIndex + 1);
  const after = sub.anchors.slice(segmentIndex + 1);
  if (before.length >= 2) {
    const end = before[before.length - 1];
    if (end) delete end.out;
    replacement.push({ closed: false, anchors: before });
  }
  if (after.length >= 2) {
    const start = after[0];
    if (start) delete start.in;
    replacement.push({ closed: false, anchors: after });
  }
  out.splice(pathIndex, 1, ...replacement);
  return out;
}

/**
 * Splits a subpath at an anchor: a closed subpath opens at that point (duplicating the anchor as the two coincident
 * ends); an open subpath splits at an interior anchor into two subpaths.
 */
export function cutAtAnchor(paths: SubPath[], pathIndex: number, anchorIndex: number): SubPath[] {
  const out = clonePaths(paths);
  const sub = out[pathIndex];
  if (!sub || anchorIndex < 0 || anchorIndex >= sub.anchors.length) return out;
  if (sub.closed) {
    const head = sub.anchors[anchorIndex] as Anchor;
    const endCopy: Anchor = { x: head.x, y: head.y, ...(head.in ? { in: { ...head.in } } : {}) };
    const startCopy: Anchor = { x: head.x, y: head.y, ...(head.out ? { out: { ...head.out } } : {}) };
    const opened = [startCopy, ...sub.anchors.slice(anchorIndex + 1), ...sub.anchors.slice(0, anchorIndex), endCopy];
    out[pathIndex] = { closed: false, anchors: opened };
    return out;
  }
  if (anchorIndex === 0 || anchorIndex === sub.anchors.length - 1) return out;
  const split = sub.anchors[anchorIndex] as Anchor;
  const left = [
    ...sub.anchors.slice(0, anchorIndex),
    { x: split.x, y: split.y, ...(split.in ? { in: { ...split.in } } : {}) },
  ];
  const right = [
    { x: split.x, y: split.y, ...(split.out ? { out: { ...split.out } } : {}) },
    ...sub.anchors.slice(anchorIndex + 1),
  ];
  out.splice(pathIndex, 1, { closed: false, anchors: left }, { closed: false, anchors: right });
  return out;
}

/**
 * Joins two open endpoints: opposite ends of the same subpath close it; endpoints of two separate open subpaths
 * merge into a single continuous subpath.
 */
export function joinSubPaths(
  paths: SubPath[],
  a: { path: number; anchor: number },
  b: { path: number; anchor: number },
): SubPath[] {
  const out = clonePaths(paths);
  const subA = out[a.path];
  const subB = out[b.path];
  if (!subA || !subB || subA.closed || subB.closed) return out;
  if (subA.anchors.length < 2 || subB.anchors.length < 2) return out;
  const aEnd = a.anchor === 0 || a.anchor === subA.anchors.length - 1;
  const bEnd = b.anchor === 0 || b.anchor === subB.anchors.length - 1;
  if (!aEnd || !bEnd) return out;
  if (a.path === b.path) {
    if (a.anchor === b.anchor) return out;
    subA.closed = true;
    return out;
  }
  const orderedA = a.anchor === 0 ? reverseSubPath(subA) : subA;
  const orderedB = b.anchor === subB.anchors.length - 1 ? reverseSubPath(subB) : subB;
  const merged: SubPath = { closed: false, anchors: [...orderedA.anchors, ...orderedB.anchors] };
  const first = Math.min(a.path, b.path);
  const second = Math.max(a.path, b.path);
  out[first] = merged;
  out.splice(second, 1);
  return out;
}

/**
 * Merges a drawn open stroke (whose last anchor coincides with the target endpoint of `paths[pathIndex]`) into that
 * open subpath so no duplicate junction anchor is left behind.
 */
export function attachToSubPath(paths: SubPath[], pathIndex: number, drawn: Anchor[], toStart: boolean): SubPath[] {
  const out = clonePaths(paths);
  const sub = out[pathIndex];
  const tail = clonePaths([{ closed: false, anchors: drawn }])[0];
  if (!sub || sub.closed || !tail || tail.anchors.length < 2 || !sub.anchors.length) return out;
  if (toStart) {
    const junction = tail.anchors[tail.anchors.length - 1] as Anchor;
    const head = sub.anchors[0] as Anchor;
    if (junction.in) head.in = { ...junction.in };
    sub.anchors = [...tail.anchors.slice(0, -1), ...sub.anchors];
    return out;
  }
  const rev = reverseSubPath(tail).anchors;
  const junction = rev[0] as Anchor;
  const end = sub.anchors[sub.anchors.length - 1] as Anchor;
  if (junction.out) end.out = { ...junction.out };
  sub.anchors = [...sub.anchors, ...rev.slice(1)];
  return out;
}

export { COMMAND as PATH_COMMAND };
