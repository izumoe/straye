import { escapeAttr } from "./html";
import {
  type Box,
  fmtNumber,
  parsePath,
  pathBounds,
  type SubPath,
  serializePath,
  transformPaths,
  translatePaths,
} from "./path";

// Reading and rewriting the markup an SVG node stores. The pen tool writes simple SVGs (paths straight under the
// root, no transforms) and path editing changes one path's `d` at a time, touching nothing else in the markup, so
// pasted SVGs keep their exact source.

export type SvgPath = {
  /** Position of the `<path` tag in the markup. */
  start: number;
  end: number;
  d: string;
  attrs: Record<string, string>;
  /** Nested in a `<g>` or element with a transform, or carries one itself. */
  transformed: boolean;
  /** Its own and its ancestors' transforms combined: path units to the root SVG's user units. */
  matrix: Matrix;
  /** Fill and stroke properties in effect on it, inherited ones included (`ownPaint` order). */
  paint: Record<string, string>;
};

/** An affine map as in SVG's matrix(a b c d e f). */
export type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

export function multiply(m: Matrix, n: Matrix): Matrix {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

/** An SVG transform attribute (matrix, translate, scale, rotate about a point, skewX, skewY, in any mix). */
export function parseTransform(value: string | undefined): Matrix {
  let out = IDENTITY;
  if (!value) return out;
  for (const match of value.matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g)) {
    const n = (match[2] ?? "")
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    const [p0 = 0, p1, p2, p3, p4, p5] = n;
    let m = IDENTITY;
    switch (match[1]) {
      case "matrix":
        m = { a: p0, b: p1 ?? 0, c: p2 ?? 0, d: p3 ?? 1, e: p4 ?? 0, f: p5 ?? 0 };
        break;
      case "translate":
        m = { ...IDENTITY, e: p0, f: p1 ?? 0 };
        break;
      case "scale":
        m = { ...IDENTITY, a: p0, d: p1 ?? p0 };
        break;
      case "rotate": {
        const r = (p0 * Math.PI) / 180;
        const cos = Math.cos(r);
        const sin = Math.sin(r);
        const cx = p1 ?? 0;
        const cy = p2 ?? 0;
        // rotate(a, cx, cy) is translate(cx, cy) rotate(a) translate(-cx, -cy).
        m = { a: cos, b: sin, c: -sin, d: cos, e: cx - cos * cx + sin * cy, f: cy - sin * cx - cos * cy };
        break;
      }
      case "skewX":
        m = { ...IDENTITY, c: Math.tan((p0 * Math.PI) / 180) };
        break;
      case "skewY":
        m = { ...IDENTITY, b: Math.tan((p0 * Math.PI) / 180) };
        break;
    }
    if ([m.a, m.b, m.c, m.d, m.e, m.f].every(Number.isFinite)) out = multiply(out, m);
  }
  return out;
}

const ATTR_RE = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

function readAttrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of tag.matchAll(ATTR_RE)) out[match[1] as string] = match[3] ?? match[4] ?? "";
  return out;
}

/** Elements whose content is never drawn where it stands (it is referenced from elsewhere, or is metadata). */
const UNDRAWN = new Set([
  "defs",
  "clippath",
  "mask",
  "symbol",
  "marker",
  "pattern",
  "lineargradient",
  "radialgradient",
  "filter",
  "title",
  "desc",
  "metadata",
  "style",
]);

type Walked = {
  tag: string;
  attrs: Record<string, string>;
  start: number;
  end: number;
  matrix: Matrix;
  transformed: boolean;
  /** Inside defs, a clip path, a mask and the like. */
  undrawn: boolean;
  /** Inside an svg nested in the root, whose viewBox would need mapping too. */
  nested: boolean;
  /** Paint properties in effect: inherited from its ancestors, then its own attributes, then its style attribute. */
  paint: Record<string, string>;
};

/** Presentation properties a shape's paint and stroke depend on, all inherited in SVG. */
const PAINT = new Set([
  "fill",
  "fill-rule",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
]);

/** An element's own paint properties: attributes, overridden by declarations in its style attribute. */
export function ownPaint(attrs: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(attrs)) if (PAINT.has(name)) out[name] = value.trim();
  for (const declaration of (attrs.style ?? "").split(";")) {
    const colon = declaration.indexOf(":");
    if (colon <= 0) continue;
    const name = declaration.slice(0, colon).trim().toLowerCase();
    if (PAINT.has(name)) out[name] = declaration.slice(colon + 1).trim();
  }
  return out;
}

/** Every opening tag in document order, with the transforms and context it inherits. */
function walk(markup: string): Walked[] {
  const out: Walked[] = [];
  const stack: {
    matrix: Matrix;
    transformed: boolean;
    undrawn: boolean;
    nested: boolean;
    paint: Record<string, string>;
  }[] = [];
  let seenRoot = false;
  const re = /<(\/?)([a-zA-Z][\w:-]*)\b([^>]*?)(\/?)>/g;
  for (const match of markup.matchAll(re)) {
    const closing = match[1] === "/";
    const tag = (match[2] ?? "").toLowerCase();
    if (closing) {
      stack.pop();
      continue;
    }
    const attrs = readAttrs(match[3] ?? "");
    const selfClosing = match[4] === "/";
    const parent = stack[stack.length - 1] ?? {
      matrix: IDENTITY,
      transformed: false,
      undrawn: false,
      nested: false,
      paint: {},
    };
    const root = tag === "svg" && !seenRoot;
    if (tag === "svg") seenRoot = true;
    // The root's own transform works like a CSS transform on the box, so paths are measured without it.
    const own = !root && "transform" in attrs;
    const entry: Walked = {
      tag,
      attrs,
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      matrix: own ? multiply(parent.matrix, parseTransform(attrs.transform)) : parent.matrix,
      transformed: parent.transformed || own,
      undrawn: parent.undrawn || UNDRAWN.has(tag),
      nested: parent.nested || (tag === "svg" && !root),
      paint: { ...parent.paint, ...ownPaint(attrs) },
    };
    out.push(entry);
    if (!selfClosing) stack.push(entry);
  }
  return out;
}

/** The `<path>` elements in document order. */
export function svgPaths(markup: string): SvgPath[] {
  return walk(markup)
    .filter((element) => element.tag === "path")
    .map((element) => ({
      start: element.start,
      end: element.end,
      d: element.attrs.d ?? "",
      attrs: element.attrs,
      transformed: element.transformed,
      matrix: element.matrix,
      paint: element.paint,
    }));
}

/** Replaces the `d` of the path at `index`, leaving the rest of the markup untouched. */
export function setSvgPathD(markup: string, index: number, d: string): string {
  const path = svgPaths(markup)[index];
  if (!path) throw new Error(`No path ${index} in this SVG.`);
  const tag = markup.slice(path.start, path.end);
  const next = /\sd\s*=\s*("[^"]*"|'[^']*')/.test(tag)
    ? tag.replace(/(\sd\s*=\s*)("[^"]*"|'[^']*')/, `$1"${escapeAttr(d)}"`)
    : tag.replace(/^<path\b/i, `<path d="${escapeAttr(d)}"`);
  return markup.slice(0, path.start) + next + markup.slice(path.end);
}

/** Sets (or, with null, removes) attributes on the path at `index`, like its fill and stroke. */
export function setSvgPathAttrs(markup: string, index: number, attrs: Record<string, string | null>): string {
  const path = svgPaths(markup)[index];
  if (!path) throw new Error(`No path ${index} in this SVG.`);
  let tag = markup.slice(path.start, path.end);
  for (const [name, value] of Object.entries(attrs)) {
    const re = new RegExp(`\\s${name.replace(/[-:]/g, "\\$&")}\\s*=\\s*("[^"]*"|'[^']*')`);
    if (value === null) tag = tag.replace(re, "");
    else if (re.test(tag)) tag = tag.replace(re, ` ${name}="${escapeAttr(value)}"`);
    else tag = tag.replace(/^<path\b/i, `<path ${name}="${escapeAttr(value)}"`);
  }
  return markup.slice(0, path.start) + tag + markup.slice(path.end);
}

/** The root `<svg>` tag's attributes. */
export function svgRootAttrs(markup: string): Record<string, string> {
  const match = /<svg\b([^>]*)>/i.exec(markup);
  return match ? readAttrs(match[1] ?? "") : {};
}

export function svgViewBox(markup: string): Box | null {
  const attrs = svgRootAttrs(markup);
  const parts = (attrs.viewBox ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
    const [x, y, width, height] = parts as [number, number, number, number];
    return { x, y, width, height };
  }
  const width = Number.parseFloat(attrs.width ?? "");
  const height = Number.parseFloat(attrs.height ?? "");
  if (Number.isFinite(width) && Number.isFinite(height)) return { x: 0, y: 0, width, height };
  return null;
}

/** Sets attributes on the root `<svg>` tag, adding or replacing each. */
export function setSvgRootAttrs(markup: string, attrs: Record<string, string>): string {
  return markup.replace(/<svg\b([^>]*?)(\/?)>/i, (_whole, body: string, slash: string) => {
    let next = body;
    for (const [name, value] of Object.entries(attrs)) {
      const re = new RegExp(`(\\s${name.replace(/[-:]/g, "\\$&")}\\s*=\\s*)("[^"]*"|'[^']*')`);
      next = re.test(next) ? next.replace(re, `$1"${escapeAttr(value)}"`) : `${next} ${name}="${escapeAttr(value)}"`;
    }
    return `<svg${next}${slash}>`;
  });
}

export type PathStyle = {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
};

/** A pen-drawn SVG: one path, a viewBox the size of its bounds, drawn at 1:1. */
export function pathSvg(d: string, box: Box, style: PathStyle = {}): string {
  const width = fmtNumber(box.width);
  const height = fmtNumber(box.height);
  const attrs = [
    `d="${escapeAttr(d)}"`,
    `fill="${escapeAttr(style.fill ?? "none")}"`,
    ...(style.stroke
      ? [`stroke="${escapeAttr(style.stroke)}"`, `stroke-width="${fmtNumber(style.strokeWidth ?? 1)}"`]
      : []),
    `stroke-linecap="round"`,
    `stroke-linejoin="round"`,
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${fmtNumber(box.x)} ${fmtNumber(box.y)} ${width} ${height}" fill="none" preserveAspectRatio="none" overflow="visible"><path ${attrs.join(" ")}/></svg>`;
}

/** Bounds smaller than one unit on a side (a straight line) grow to one, centred, so the viewBox stays valid. */
export function padBox(box: Box): Box {
  const out = { ...box };
  if (out.width < 1) {
    out.x -= (1 - out.width) / 2;
    out.width = 1;
  }
  if (out.height < 1) {
    out.y -= (1 - out.height) / 2;
    out.height = 1;
  }
  return out;
}

const SHAPES = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "image", "use", "text"]);

/** A basic shape's outline as path data, in its own units; null for what can't be measured from markup (text). */
function shapeData(tag: string, attrs: Record<string, string>): string | null {
  const n = (name: string) => Number.parseFloat(attrs[name] ?? "0") || 0;
  switch (tag) {
    case "path":
      return attrs.d ?? "";
    case "rect":
    case "image":
    case "use": {
      // A use with no size has none of its own to measure; its target is left to the browser.
      if (tag === "use" && !(attrs.width && attrs.height)) return null;
      const x = n("x");
      const y = n("y");
      const width = n("width");
      const height = n("height");
      // Rounded corners as SVG does it: a missing rx or ry takes the other's value, each at most half the side.
      const rx = Math.min(width / 2, Math.max(0, tag === "rect" ? (attrs.rx ? n("rx") : n("ry")) : 0));
      const ry = Math.min(height / 2, Math.max(0, tag === "rect" ? (attrs.ry ? n("ry") : n("rx")) : 0));
      if (rx > 0 && ry > 0) {
        const arc = (ex: number, ey: number) => `A${rx} ${ry} 0 0 1 ${ex} ${ey}`;
        return (
          `M${x + rx} ${y}H${x + width - rx}${arc(x + width, y + ry)}V${y + height - ry}` +
          `${arc(x + width - rx, y + height)}H${x + rx}${arc(x, y + height - ry)}V${y + ry}${arc(x + rx, y)}Z`
        );
      }
      return `M${x} ${y}H${x + width}V${y + height}H${x}Z`;
    }
    case "circle":
    case "ellipse": {
      const rx = tag === "circle" ? n("r") : n("rx");
      const ry = tag === "circle" ? n("r") : n("ry");
      const cx = n("cx");
      const cy = n("cy");
      return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
    }
    case "line":
      return `M${n("x1")} ${n("y1")}L${n("x2")} ${n("y2")}`;
    case "polyline":
    case "polygon": {
      const points = (attrs.points ?? "")
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean);
      if (points.length < 2) return null;
      return `M${points.slice(0, 2).join(" ")}${points.length > 2 ? `L${points.slice(2).join(" ")}` : ""}`;
    }
    default:
      return null;
  }
}

/**
 * The bounds of everything the SVG draws, in the root's user units: each shape through its own and its groups'
 * transforms (curves stay exact under an affine map, so the transformed path's bounds are the drawn bounds).
 * Null when something can't be measured from the markup (text, a sized-less use, a nested svg).
 */
export function drawnBounds(markup: string): Box | null {
  const all: SubPath[] = [];
  for (const element of walk(markup)) {
    if (element.undrawn || !SHAPES.has(element.tag)) continue;
    if (element.nested) return null;
    const d = shapeData(element.tag, element.attrs);
    if (d === null) return null;
    all.push(...transformPaths(parsePath(d), element.matrix));
  }
  return pathBounds(all);
}

/** One drawn shape's outline in the root's user units, with the fill rule it is filled by. */
export type DrawnShape = { paths: SubPath[]; fillRule: "nonzero" | "evenodd"; attrs: Record<string, string> };

/**
 * Every shape the SVG draws, as outlines through their transforms, for boolean operations. Text and shapes that
 * can't be measured from the markup (a use without a size, anything in a nested svg) are left out.
 */
export function drawnShapes(markup: string): DrawnShape[] {
  const out: DrawnShape[] = [];
  for (const element of walk(markup)) {
    if (element.undrawn || element.nested || !SHAPES.has(element.tag)) continue;
    const d = shapeData(element.tag, element.attrs);
    if (!d) continue;
    out.push({
      paths: transformPaths(parsePath(d), element.matrix),
      // Fill rules inherit, from a group or the root as much as from the shape itself.
      fillRule: element.paint["fill-rule"] === "evenodd" ? "evenodd" : "nonzero",
      attrs: element.attrs,
    });
  }
  return out;
}

const GEOMETRY_ATTRS: Record<string, string[]> = {
  rect: ["x", "y", "width", "height", "rx", "ry"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  polyline: ["points"],
  polygon: ["points"],
};

/**
 * Basic shapes (rect, circle, ellipse, line, polyline, polygon) rewritten as `<path>` elements drawing the same
 * outline, keeping every other attribute (paint, stroke, transform) and anything inside them (a title, an
 * animation), so path tools can work on them. Written self-closing or with a closing tag; shapes in defs, clip
 * paths and the like are references and stay as they are.
 */
export function shapesToPaths(markup: string): string {
  let out = markup;
  const elements = walk(markup).filter((element) => !element.undrawn && element.tag in GEOMETRY_ATTRS);
  // From the last back, so earlier positions stay valid.
  for (const element of elements.reverse()) {
    const d = shapeData(element.tag, element.attrs);
    if (!d) continue;
    const drop = new Set(GEOMETRY_ATTRS[element.tag]);
    const rest = Object.entries(element.attrs)
      .filter(([name]) => !drop.has(name))
      .map(([name, value]) => ` ${name}="${escapeAttr(value)}"`)
      .join("");
    const closed = element.tag === "polygon" ? `${d}Z` : d;
    const open = `<path d="${escapeAttr(closed)}"${rest}`;
    if (/\/\s*>$/.test(out.slice(element.start, element.end))) {
      out = `${out.slice(0, element.start)}${open}/>${out.slice(element.end)}`;
      continue;
    }
    // A shape can't hold another of its kind, so the next closing tag of its name is its own.
    const closing = new RegExp(`</${element.tag}\\s*>`, "i");
    const match = closing.exec(out.slice(element.end));
    if (!match) continue;
    const closeStart = element.end + match.index;
    out =
      `${out.slice(0, element.start)}${open}>${out.slice(element.end, closeStart)}</path>` +
      out.slice(closeStart + match[0].length);
  }
  return out;
}

/** Pen-drawn and simple SVGs: nothing but paths, none of them transformed. Their paths can move to start at 0,0. */
export function isRefittable(markup: string): boolean {
  const drawn = walk(markup).filter((element) => !element.undrawn && SHAPES.has(element.tag));
  return drawn.length > 0 && drawn.every((element) => element.tag === "path" && !element.transformed);
}

/**
 * Refits an SVG's viewBox (and width and height) to exactly what it draws, after a path edit. A simple SVG has its
 * paths moved so the box starts at 0,0, as the pen writes them. Any other (groups or paths with transforms, other
 * shapes next to the paths) keeps its content exactly as written and moves the viewBox instead, so a transformed
 * group, a circle beside the path, or a gradient in defs all stay put. Returns the new markup, the new bounds and
 * the old viewBox, both in the root's user units, so the caller can move the node by the difference (times its
 * scale) and nothing shifts on the canvas. Null when the SVG can't be measured from its markup.
 */
export function refitSvg(markup: string): { markup: string; bounds: Box; previous: Box | null } | null {
  const paths = svgPaths(markup);
  if (!paths.length) return null;
  if (isRefittable(markup)) {
    const parsed = paths.map((path) => parsePath(path.d));
    const bounds = pathBounds(parsed.flat());
    if (!bounds) return null;
    const box = padBox(bounds);
    let next = markup;
    parsed.forEach((subpaths, index) => {
      next = setSvgPathD(next, index, serializePath(translatePaths(subpaths, -box.x, -box.y)));
    });
    next = setSvgRootAttrs(next, {
      viewBox: `0 0 ${fmtNumber(box.width)} ${fmtNumber(box.height)}`,
      width: fmtNumber(box.width),
      height: fmtNumber(box.height),
    });
    return { markup: next, bounds: box, previous: svgViewBox(markup) };
  }
  const bounds = drawnBounds(markup);
  if (!bounds) return null;
  const box = padBox(bounds);
  const next = setSvgRootAttrs(markup, {
    viewBox: [box.x, box.y, box.width, box.height].map(fmtNumber).join(" "),
    width: fmtNumber(box.width),
    height: fmtNumber(box.height),
  });
  return { markup: next, bounds: box, previous: svgViewBox(markup) };
}

/**
 * Where a viewBox is drawn in a box of `width` by `height` under preserveAspectRatio (xMidYMid meet by default):
 * the scale on each axis and the offset of the viewBox's corner. "none" stretches; meet and slice keep the aspect
 * and align by the named edges.
 */
export function viewBoxFit(
  viewBox: Box,
  width: number,
  height: number,
  preserve = "xMidYMid meet",
): { sx: number; sy: number; tx: number; ty: number } {
  const sx = viewBox.width ? width / viewBox.width : 1;
  const sy = viewBox.height ? height / viewBox.height : 1;
  const [align = "xMidYMid", mode = "meet"] = preserve.trim().split(/\s+/);
  if (align === "none") return { sx, sy, tx: 0, ty: 0 };
  const s = mode === "slice" ? Math.max(sx, sy) : Math.min(sx, sy);
  const free = { x: width - viewBox.width * s, y: height - viewBox.height * s };
  const at = (edge: string, axis: "x" | "y") => (edge === "Min" ? 0 : edge === "Max" ? free[axis] : free[axis] / 2);
  const x = /x(Min|Mid|Max)/.exec(align)?.[1] ?? "Mid";
  const y = /Y(Min|Mid|Max)/.exec(align)?.[1] ?? "Mid";
  return { sx: s, sy: s, tx: at(x, "x"), ty: at(y, "y") };
}

export type SplitSvgPiece = { svg: string; box: Box; name?: string };

/**
 * Splits a multi-shape or multi-subpath SVG into standalone SVG path pieces positioned in a `width` × `height` box,
 * carrying transforms, `viewBoxFit`, inherited paint, scaled `stroke-width`, and referenced `<defs>`.
 */
export function splitSvgToPaths(markup: string, width: number, height: number): SplitSvgPiece[] {
  const normalized = shapesToPaths(markup);
  const rootAttrs = svgRootAttrs(normalized);
  const vb = svgViewBox(normalized) ?? { x: 0, y: 0, width: width || 100, height: height || 100 };
  const fit = viewBoxFit(vb, width, height, rootAttrs.preserveAspectRatio);
  const fitMatrix: Matrix = {
    a: fit.sx,
    b: 0,
    c: 0,
    d: fit.sy,
    e: fit.tx - vb.x * fit.sx,
    f: fit.ty - vb.y * fit.sy,
  };
  const defs = normalized.match(/<defs\b[\s\S]*?<\/defs>/gi)?.join("") ?? "";
  const elements = walk(normalized).filter((el) => el.tag === "path" && !el.undrawn && !el.nested);
  if (!elements.length) return [];

  const entries: { element: Walked; subpaths: SubPath[] }[] = [];
  if (elements.length === 1) {
    const only = elements[0] as Walked;
    const subpaths = parsePath(only.attrs.d ?? "");
    if (subpaths.length >= 2) {
      for (const sub of subpaths) entries.push({ element: only, subpaths: [sub] });
    } else if (subpaths.length === 1) {
      entries.push({ element: only, subpaths });
    }
  } else {
    for (const element of elements) {
      const subpaths = parsePath(element.attrs.d ?? "");
      if (subpaths.length) entries.push({ element, subpaths });
    }
  }

  const out: SplitSvgPiece[] = [];
  for (const { element, subpaths } of entries) {
    const fullMatrix = multiply(fitMatrix, element.matrix);
    const transformed = transformPaths(subpaths, fullMatrix);
    const bounds = pathBounds(transformed);
    if (!bounds) continue;
    const box = padBox(bounds);
    const localD = serializePath(translatePaths(transformed, -box.x, -box.y));
    const paint: Record<string, string> = { ...element.paint };
    if (element.attrs.opacity) paint.opacity = element.attrs.opacity;
    const scale = Math.sqrt(Math.abs(fullMatrix.a * fullMatrix.d - fullMatrix.b * fullMatrix.c));
    if (Number.isFinite(scale) && scale > 0) {
      if (paint["stroke-width"] !== undefined) {
        const parsed = Number.parseFloat(paint["stroke-width"]);
        if (Number.isFinite(parsed)) paint["stroke-width"] = fmtNumber(parsed * scale);
      } else if (
        paint.stroke &&
        paint.stroke !== "none" &&
        paint.stroke !== "transparent" &&
        Math.abs(scale - 1) > 1e-6
      ) {
        paint["stroke-width"] = fmtNumber(scale);
      }
    }
    const paintAttrStr = Object.entries(paint)
      .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
      .join("");
    const needsDefs = Boolean(defs && /url\(#/i.test(paintAttrStr));
    const w = fmtNumber(box.width);
    const h = fmtNumber(box.height);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${needsDefs ? defs : ""}<path d="${escapeAttr(localD)}"${paintAttrStr}/></svg>`;
    const name = element.attrs.id?.trim();
    out.push({ svg, box, ...(name ? { name } : {}) });
  }
  return out;
}
