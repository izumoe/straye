import type { NodeData, Styles } from "./types";

// 3D transforms as structured fields (Figma's 3D transform and perspective, as CSS). A layer's turn, tilt, depth,
// origin, backface and flips live on `node.transform`; a frame's camera lives on `node.scene3d`. Both compile to CSS
// here, in one fixed order, so the canvas, the server's render page and every code export say the same thing.
//
// A layer's transform compiles to `translateZ rotateX rotateY rotate scale(flip)`: read right to left, the flip
// applies first, then the turns, then the depth. Perspective is never inlined: it is the parent frame's camera.
//
// Anything a transform string says that the fields can't (a skew, a translate, a matrix) stays in `styles.transform`
// as raw CSS, drawn before the compiled part and shown read only.

// Stored as one object per layer, so two people editing different fields of the same layer at once keep only one edit.
export type Transform = {
  /** Z, in degrees: the 2D rotation. */
  rotate?: number;
  rotateX?: number;
  rotateY?: number;
  /** translateZ, in px. */
  depth?: number;
  /** The point it turns about, as fractions of the box (0 to 1). Absent is the centre. */
  origin?: [number, number];
  backface?: "visible" | "hidden";
  flipX?: boolean;
  flipY?: boolean;
};

/** A frame's camera for the layers inside it. */
export type Scene3d = {
  /** Distance to the camera in px. Absent (or 0) is none. */
  perspective?: number;
  /** Where the camera looks from, as fractions of the frame. Absent is the centre. */
  perspectiveOrigin?: [number, number];
  /** preserve keeps nested layers in one 3D space; flat (the default) flattens each into its parent. */
  mode?: "flat" | "preserve";
};

export const TRANSFORM_KEYS = [
  "rotate",
  "rotateX",
  "rotateY",
  "depth",
  "origin",
  "backface",
  "flipX",
  "flipY",
] as const;
export type TransformKey = (typeof TRANSFORM_KEYS)[number];
export const SCENE_KEYS = ["perspective", "perspectiveOrigin", "mode"] as const;
export type SceneKey = (typeof SCENE_KEYS)[number];

/** What each field is when it is absent. An instance stores these to undo its main's value. */
export const TRANSFORM_DEFAULTS: Required<Transform> = {
  rotate: 0,
  rotateX: 0,
  rotateY: 0,
  depth: 0,
  origin: [0.5, 0.5],
  backface: "visible",
  flipX: false,
  flipY: false,
};
export const SCENE_DEFAULTS: Required<Scene3d> = { perspective: 0, perspectiveOrigin: [0.5, 0.5], mode: "flat" };

const round = (value: number) => Math.round(value * 1e4) / 1e4;
const isPair = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === "number" && Number.isFinite(n));

/** One field checked and normalized; undefined when it is the default or not a valid value. */
function transformField(key: TransformKey, value: unknown): Transform[TransformKey] | undefined {
  switch (key) {
    case "rotate":
    case "rotateX":
    case "rotateY":
    case "depth": {
      const n = typeof value === "string" ? Number.parseFloat(value) : value;
      if (typeof n !== "number" || !Number.isFinite(n)) return undefined;
      return round(n);
    }
    case "origin":
      return isPair(value) ? [round(value[0]), round(value[1])] : undefined;
    case "backface":
      return value === "hidden" || value === "visible" ? value : undefined;
    case "flipX":
    case "flipY":
      return typeof value === "boolean" ? value : undefined;
  }
}

function sceneField(key: SceneKey, value: unknown): Scene3d[SceneKey] | undefined {
  switch (key) {
    case "perspective": {
      const n = typeof value === "string" ? Number.parseFloat(value) : value;
      return typeof n === "number" && Number.isFinite(n) && n >= 0 ? round(n) : undefined;
    }
    case "perspectiveOrigin":
      return isPair(value) ? [round(value[0]), round(value[1])] : undefined;
    case "mode":
      return value === "flat" || value === "preserve" ? value : undefined;
  }
}

const same = (a: unknown, b: unknown) =>
  Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => x === b[i]) : a === b;

/**
 * A transform as stored: valid fields only, defaults left out. `keepDefaults` keeps a field set to its default (an
 * instance's override of a main's value). Undefined when nothing is left.
 */
export function normalizeTransform(input: unknown, keepDefaults = false): Transform | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of TRANSFORM_KEYS) {
    const value = transformField(key, (input as Record<string, unknown>)[key]);
    if (value === undefined) continue;
    if (!keepDefaults && same(value, TRANSFORM_DEFAULTS[key])) continue;
    out[key] = value;
  }
  return Object.keys(out).length ? (out as Transform) : undefined;
}

export function normalizeScene3d(input: unknown, keepDefaults = false): Scene3d | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of SCENE_KEYS) {
    const value = sceneField(key, (input as Record<string, unknown>)[key]);
    if (value === undefined) continue;
    if (!keepDefaults && same(value, SCENE_DEFAULTS[key])) continue;
    out[key] = value;
  }
  return Object.keys(out).length ? (out as Scene3d) : undefined;
}

/** A patch: each field named is set, null (or undefined) resets it to its default. */
export type TransformPatch = { [K in TransformKey]?: Transform[K] | null };
export type ScenePatch = { [K in SceneKey]?: Scene3d[K] | null };

/** Checks a patch whole, so a bad field refuses the call before anything is written. */
export function checkTransformPatch(input: unknown): TransformPatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("A transform must be an object.");
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!(TRANSFORM_KEYS as readonly string[]).includes(key))
      throw new Error(`Unknown transform field: ${key}. Fields: ${TRANSFORM_KEYS.join(", ")}.`);
    if (value === null || value === undefined) {
      out[key] = null;
      continue;
    }
    const field = transformField(key as TransformKey, value);
    if (field === undefined) throw new Error(`Bad value for transform.${key}: ${JSON.stringify(value)}.`);
    out[key] = field;
  }
  return out as TransformPatch;
}

export function checkScenePatch(input: unknown): ScenePatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("scene3d must be an object.");
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!(SCENE_KEYS as readonly string[]).includes(key))
      throw new Error(`Unknown scene3d field: ${key}. Fields: ${SCENE_KEYS.join(", ")}.`);
    if (value === null || value === undefined) {
      out[key] = null;
      continue;
    }
    const field = sceneField(key as SceneKey, value);
    if (field === undefined) throw new Error(`Bad value for scene3d.${key}: ${JSON.stringify(value)}.`);
    out[key] = field;
  }
  return out as ScenePatch;
}

/** A transform with a patch applied (null resets a field). */
export function patchTransform(base: Transform | undefined, patch: TransformPatch): Transform | undefined {
  const next: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
  }
  return normalizeTransform(next);
}

export function patchScene(base: Scene3d | undefined, patch: ScenePatch): Scene3d | undefined {
  const next: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
  }
  return normalizeScene3d(next);
}

/** Whether a transform leaves the plane: a tilt or a depth. Turns and flips are 2D. */
export function has3d(transform: Transform | undefined): boolean {
  return !!transform && !!(transform.rotateX || transform.rotateY || transform.depth);
}

// ---- Compiling ----

const num = (value: number) => String(round(value));
const fraction = ([x, y]: [number, number]) => `${num(x * 100)}% ${num(y * 100)}%`;

/** The transform functions alone, in the fixed order. Empty when it is the identity. */
export function transformFunctions(transform: Transform | undefined): string {
  if (!transform) return "";
  const parts: string[] = [];
  if (transform.depth) parts.push(`translateZ(${num(transform.depth)}px)`);
  if (transform.rotateX) parts.push(`rotateX(${num(transform.rotateX)}deg)`);
  if (transform.rotateY) parts.push(`rotateY(${num(transform.rotateY)}deg)`);
  if (transform.rotate) parts.push(`rotate(${num(transform.rotate)}deg)`);
  if (transform.flipX && transform.flipY) parts.push("scale(-1)");
  else if (transform.flipX) parts.push("scaleX(-1)");
  else if (transform.flipY) parts.push("scaleY(-1)");
  return parts.join(" ");
}

/**
 * A layer's transform as CSS: `transform` (any raw remainder first), `transformOrigin` and `backfaceVisibility`.
 * Only the properties the fields set; a raw remainder alone comes back as it is.
 */
export function compileTransform(transform: Transform | undefined, raw?: string): Styles {
  const out: Styles = {};
  const functions = [raw && raw !== "none" ? raw.trim() : "", transformFunctions(transform)].filter(Boolean).join(" ");
  if (functions) out.transform = functions;
  if (transform?.origin) out.transformOrigin = fraction(transform.origin);
  if (transform?.backface === "hidden") out.backfaceVisibility = "hidden";
  return out;
}

/** A frame's camera as CSS: perspective, its origin, and transform-style. */
export function compileScene(scene: Scene3d | undefined): Styles {
  const out: Styles = {};
  if (!scene) return out;
  if (scene.perspective && scene.perspective > 0) out.perspective = `${num(scene.perspective)}px`;
  if (scene.perspectiveOrigin) out.perspectiveOrigin = fraction(scene.perspectiveOrigin);
  if (scene.mode === "preserve") out.transformStyle = "preserve-3d";
  return out;
}

/**
 * Properties a frame that keeps nested layers 3D can't have, as in Figma: each flattens the 3D space in CSS
 * (opacity, blend, filters, clipping), or draws a plane the layers would cut through (fills and strokes, a shader).
 * The canvas and every export drop them, so what an agent writes can't look different from what ships.
 */
export const PRESERVE_CONFLICTS = [
  "opacity",
  "mixBlendMode",
  "filter",
  "backdropFilter",
  "overflow",
  "overflowX",
  "overflowY",
  "clipPath",
  "mask",
  "maskImage",
  "WebkitMaskImage",
  "isolation",
  "background",
  "backgroundColor",
  "backgroundImage",
  "border",
  "borderWidth",
  "borderColor",
  "borderStyle",
  "borderTop",
  "borderRight",
  "borderBottom",
  "borderLeft",
  "outline",
  "boxShadow",
] as const;

const PRESERVE_DROPPED = new Set<string>(PRESERVE_CONFLICTS);

/** Whether a node keeps its nested layers in 3D. */
export function preserves3d(node: Pick<NodeData, "scene3d"> | undefined): boolean {
  return node?.scene3d?.mode === "preserve";
}

/**
 * A node's style map with its transform and camera compiled in: what renders and exports. Fields win over the same
 * properties in the style map; a frame that keeps nested layers 3D loses the properties that would flatten it.
 */
export function nodeStyles(node: Pick<NodeData, "styles" | "transform" | "scene3d">): Styles {
  return withTransformCss(node, node.styles);
}

/** `styles` (a node's own, or the part of them a caller draws) with the node's transform and camera compiled in. */
export function withTransformCss(node: Pick<NodeData, "styles" | "transform" | "scene3d">, styles: Styles): Styles {
  if (!node.transform && !node.scene3d) return styles;
  const raw = rawTransform(node);
  const out: Styles = { ...styles };
  if (raw === undefined) delete out.transform;
  Object.assign(out, compileTransform(node.transform, raw));
  Object.assign(out, compileScene(node.scene3d));
  if (node.scene3d?.mode === "preserve") for (const prop of PRESERVE_DROPPED) delete out[prop];
  return out;
}

/**
 * The raw transform CSS a layer draws before its fields: its `styles.transform`, unless that is a legacy string the
 * fields can say and fields exist too. Then it was written over the fields by a client that predates them, and drawing
 * both would turn the layer twice; the next write lifts it into the fields (doc.ts).
 */
export function rawTransform(node: Pick<NodeData, "styles" | "transform">): string | undefined {
  const raw = node.styles.transform;
  if (!raw || !node.transform) return raw;
  return hasLiftableStyles({ transform: raw }, false) ? undefined : raw;
}

/** The CSS property each field compiles to. */
const FIELD_CSS: Record<TransformKey | SceneKey, string> = {
  rotate: "transform",
  rotateX: "transform",
  rotateY: "transform",
  depth: "transform",
  flipX: "transform",
  flipY: "transform",
  origin: "transformOrigin",
  backface: "backfaceVisibility",
  perspective: "perspective",
  perspectiveOrigin: "perspectiveOrigin",
  mode: "transformStyle",
};

/** Each of those properties at rest: what a layer that sets one writes to undo it. */
const CSS_AT_REST: Styles = {
  transform: "none",
  transformOrigin: "50% 50%",
  backfaceVisibility: "visible",
  perspective: "none",
  perspectiveOrigin: "50% 50%",
  transformStyle: "flat",
};

/**
 * The CSS for the fields an instance sets itself (over its main's), for code that passes them on as style: each
 * property they touch, at its value in `drawn` (the layer's compiled styles), or at rest when they undo the main's.
 */
export function fieldStyles(own: { transform?: object; scene3d?: object }, drawn: Styles): Styles {
  const out: Styles = {};
  for (const field of [...Object.keys(own.transform ?? {}), ...Object.keys(own.scene3d ?? {})]) {
    const prop = FIELD_CSS[field as TransformKey];
    if (prop) out[prop] = drawn[prop] ?? (CSS_AT_REST[prop] as string);
  }
  return out;
}

// ---- Parsing ----

/** Degrees from a CSS angle ("12deg", "0.5turn", "1rad", "100grad", or a bare 0). Null when it isn't one. */
export function cssAngle(value: string): number | null {
  const match = /^(-?\d*\.?\d+(?:e-?\d+)?)(deg|rad|turn|grad)?$/i.exec(value.trim());
  if (!match) return null;
  const n = Number(match[1]);
  const unit = (match[2] ?? "").toLowerCase();
  if (!unit) return n === 0 ? 0 : null;
  if (unit === "deg") return n;
  if (unit === "rad") return (n * 180) / Math.PI;
  if (unit === "turn") return n * 360;
  return n * 0.9;
}

function cssLength(value: string): number | null {
  const match = /^(-?\d*\.?\d+(?:e-?\d+)?)(px)?$/i.exec(value.trim());
  if (!match) return null;
  const n = Number(match[1]);
  return match[2] || n === 0 ? n : null;
}

type Step = { kind: "rz" | "rx" | "ry" | "tz"; value: number } | { kind: "sx" | "sy" };

/** One transform function as steps, or null when the fields can't say it. */
function stepsOf(name: string, args: string[]): Step[] | null {
  const lower = name.toLowerCase();
  const one = args.length === 1 ? (args[0] as string) : null;
  switch (lower) {
    case "rotate":
    case "rotatez":
    case "rotatex":
    case "rotatey": {
      const angle = one === null ? null : cssAngle(one);
      if (angle === null) return null;
      const kind = lower === "rotatex" ? "rx" : lower === "rotatey" ? "ry" : "rz";
      return [{ kind, value: angle }];
    }
    case "rotate3d": {
      if (args.length !== 4) return null;
      const axis = args.slice(0, 3).map(Number);
      const angle = cssAngle(args[3] as string);
      if (angle === null || axis.some((n) => !Number.isFinite(n))) return null;
      const nonzero = axis.filter((n) => n !== 0);
      if (nonzero.length !== 1) return nonzero.length === 0 ? [] : null;
      const at = axis.findIndex((n) => n !== 0);
      const sign = Math.sign(axis[at] as number);
      return [{ kind: (["rx", "ry", "rz"] as const)[at] as "rx", value: angle * sign }];
    }
    case "translatez": {
      const depth = one === null ? null : cssLength(one);
      return depth === null ? null : [{ kind: "tz", value: depth }];
    }
    case "scale":
    case "scalex":
    case "scaley": {
      const values = args.map(Number);
      if (values.some((n) => n !== 1 && n !== -1)) return null;
      const [x, y] =
        lower === "scalex"
          ? [values[0], 1]
          : lower === "scaley"
            ? [1, values[0]]
            : [values[0], values.length > 1 ? values[1] : values[0]];
      if (values.length < 1 || (lower !== "scale" && values.length !== 1) || values.length > 2) return null;
      const out: Step[] = [];
      if (x === -1) out.push({ kind: "sx" });
      if (y === -1) out.push({ kind: "sy" });
      return out;
    }
    case "scale3d": {
      const values = args.map(Number);
      if (values.length !== 3 || values[2] !== 1 || values.some((n) => n !== 1 && n !== -1)) return null;
      const out: Step[] = [];
      if (values[0] === -1) out.push({ kind: "sx" });
      if (values[1] === -1) out.push({ kind: "sy" });
      return out;
    }
    case "translate3d": {
      if (args.length !== 3) return null;
      const [x, y, z] = args.map(cssLength);
      if (x !== 0 || y !== 0 || z === null || z === undefined) return null;
      return [{ kind: "tz", value: z }];
    }
  }
  return null;
}

/** The functions in a transform list, with their arguments. Null when the list doesn't parse. */
function functionsOf(css: string): { name: string; args: string[] }[] | null {
  const out: { name: string; args: string[] }[] = [];
  const pattern = /\s*([a-zA-Z0-9]+)\(([^()]*)\)\s*/y;
  let at = 0;
  const text = css.trim();
  while (at < text.length) {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) return null;
    out.push({
      name: match[1] as string,
      args: (match[2] as string)
        .split(/\s*,\s*|\s+/)
        .map((arg) => arg.trim())
        .filter(Boolean),
    });
    at = pattern.lastIndex;
  }
  return out;
}

/**
 * A CSS transform as fields. `raw` holds what the fields can't say: a leading perspective() (a camera of the layer's
 * own, kept in front), or the whole list when any of it is beyond them (a skew, a translate, a matrix, or turns in
 * an order the fixed one can't reach). `transform` is undefined when nothing was representable.
 */
export function parseTransform(css: string | undefined): { transform?: Transform; raw?: string } {
  const text = (css ?? "").trim();
  if (!text || text === "none") return {};
  const functions = functionsOf(text);
  if (!functions) return { raw: text };
  let raw: string | undefined;
  let list = functions;
  if (list[0]?.name.toLowerCase() === "perspective") {
    const [first] = list;
    raw = `perspective(${first?.args.join(" ")})`;
    list = list.slice(1);
  }
  const steps: Step[] = [];
  for (const fn of list) {
    const each = stepsOf(fn.name, fn.args);
    if (!each) return { raw: text };
    steps.push(...each);
  }
  // Move every flip to the end (the first to apply): a flip passing a turn mirrors it. A flip in x mirrors turns
  // about y and z; one in y mirrors turns about x and z.
  let fx = false;
  let fy = false;
  const turns: { kind: "rz" | "rx" | "ry" | "tz"; value: number }[] = [];
  for (const step of steps) {
    if (step.kind === "sx") fx = !fx;
    else if (step.kind === "sy") fy = !fy;
    else if ("value" in step) {
      let value = step.value;
      if (step.kind === "rz" && fx !== fy) value = -value;
      if (step.kind === "rx" && fy) value = -value;
      if (step.kind === "ry" && fx) value = -value;
      if (value !== 0) turns.push({ kind: step.kind, value });
    }
  }
  // The rest must fit translateZ, rotateX, rotateY, rotateZ in that order. A depth and a turn about z commute (both
  // keep the z axis), so those two may come in any order.
  const rank = { tz: 0, rx: 1, ry: 2, rz: 3 } as const;
  const onlyZ = turns.every((turn) => turn.kind === "rz" || turn.kind === "tz");
  if (!onlyZ) {
    for (let i = 1; i < turns.length; i++)
      if (rank[(turns[i] as { kind: "tz" }).kind] < rank[(turns[i - 1] as { kind: "tz" }).kind]) return { raw: text };
  }
  const fields: Transform = {};
  const sum = (kind: keyof typeof rank) =>
    turns.filter((turn) => turn.kind === kind).reduce((total, turn) => total + turn.value, 0);
  const rz = sum("rz");
  if (rz) fields.rotate = normalizeDegrees(rz);
  if (sum("rx")) fields.rotateX = round(sum("rx"));
  if (sum("ry")) fields.rotateY = round(sum("ry"));
  if (sum("tz")) fields.depth = sum("tz");
  if (fx) fields.flipX = true;
  if (fy) fields.flipY = true;
  const transform = normalizeTransform(fields);
  return { ...(transform ? { transform } : {}), ...(raw ? { raw } : {}) };
}

/** An angle kept in -180 to 180 for z (a full turn is the same picture), exact otherwise. */
function normalizeDegrees(angle: number): number {
  const wrapped = ((((angle + 180) % 360) + 360) % 360) - 180;
  return round(wrapped === -180 && angle > 0 ? 180 : wrapped);
}

/** "50% 50%", "center", "left top", "0.5 0.5"-like CSS origins as fractions. Null for lengths (they need a size). */
export function parseOrigin(css: string | undefined): [number, number] | null {
  const words: Record<string, number> = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 };
  const parts = (css ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length || parts.length > 3) return null;
  // A z offset ("50% 50% 0") is only accepted when it is zero.
  if (parts.length === 3 && cssLength(parts[2] as string) !== 0) return null;
  const read = (part: string | undefined): number | null => {
    if (part === undefined) return 0.5;
    if (part in words) return words[part] as number;
    const match = /^(-?\d*\.?\d+)%$/.exec(part);
    return match ? Number(match[1]) / 100 : null;
  };
  let [a, b] = parts;
  if (a === "top" || a === "bottom" || ((b === "left" || b === "right") && !(a === "left" || a === "right"))) {
    [a, b] = [b, a];
  }
  const x = read(a);
  const y = read(b);
  return x === null || y === null ? null : [round(x), round(y)];
}

/**
 * A layer's transform as it draws: its fields, or a legacy `styles.transform` the fields can say (written before
 * the fields existed and not yet moved over).
 */
export function readTransform(node: Pick<NodeData, "styles" | "transform">): Transform {
  if (node.transform) return node.transform;
  if (!node.styles.transform) return {};
  return parseTransform(node.styles.transform).transform ?? {};
}

/** Whether a layer draws through anything beyond a flat turn: a tilt, a depth, or raw CSS. */
export function needsProjection(node: Pick<NodeData, "styles" | "transform"> | undefined): boolean {
  if (!node) return false;
  if (has3d(node.transform)) return true;
  const raw = rawTransform(node);
  if (!raw || raw === "none") return false;
  const parsed = parseTransform(raw);
  return parsed.raw !== undefined || has3d(parsed.transform);
}

/** Each field between two transforms, for smart animate: turns go field by field, so flips take the short way. */
export function mixTransform(from: Transform | undefined, to: Transform | undefined, t: number): Transform | undefined {
  const a = { ...TRANSFORM_DEFAULTS, ...from };
  const b = { ...TRANSFORM_DEFAULTS, ...to };
  const lerp = (x: number, y: number) => x + (y - x) * t;
  const mixed: Transform = {
    rotate: lerp(a.rotate, b.rotate),
    rotateX: lerp(a.rotateX, b.rotateX),
    rotateY: lerp(a.rotateY, b.rotateY),
    depth: lerp(a.depth, b.depth),
    origin: [lerp(a.origin[0], b.origin[0]), lerp(a.origin[1], b.origin[1])],
    backface: t < 0.5 ? a.backface : b.backface,
    flipX: t < 0.5 ? a.flipX : b.flipX,
    flipY: t < 0.5 ? a.flipY : b.flipY,
  };
  return normalizeTransform(mixed);
}

/**
 * Fields set over others, one by one (an instance's over its main's), defaults kept: a field set to its default
 * undoes the one under it. Invalid fields are dropped. Undefined when neither has anything.
 */
export function mergeTransform(
  base: Transform | undefined,
  over: Record<string, unknown> | undefined,
): Transform | undefined {
  if (!over) return base;
  return normalizeTransform({ ...base, ...over }, true);
}

export function mergeScene(base: Scene3d | undefined, over: Record<string, unknown> | undefined): Scene3d | undefined {
  if (!over) return base;
  return normalizeScene3d({ ...base, ...over }, true);
}

/** The CSS properties the fields stand for: written as CSS (update_styles, HTML, paste), they move into the fields. */
export const TRANSFORM_CSS = [
  "transform",
  "transformOrigin",
  "backfaceVisibility",
  "perspective",
  "perspectiveOrigin",
  "transformStyle",
] as const;

type CssInput = Record<string, string | number | null | undefined>;

/**
 * Splits a style write into what stays CSS and what the fields take. A transform string replaces the turns, depth
 * and flips whole (null resets them); what it says beyond them stays as raw CSS. An origin given as fractions or
 * keywords becomes the origin field. On frames, the camera properties become scene3d. Anything the fields can't say
 * (an origin in px, a perspective in em) stays CSS.
 */
export function liftTransformStyles(
  input: CssInput,
  frame: boolean,
): { styles: CssInput; transform?: TransformPatch; scene?: ScenePatch } {
  const styles: CssInput = { ...input };
  let transform: TransformPatch | undefined;
  let scene: ScenePatch | undefined;
  const text = (value: unknown) => (value === null || value === undefined ? "" : String(value).trim());
  if ("transform" in input) {
    const parsed = parseTransform(text(input.transform));
    transform = {};
    for (const key of ["rotate", "rotateX", "rotateY", "depth", "flipX", "flipY"] as const)
      (transform as Record<string, unknown>)[key] = parsed.transform?.[key] ?? null;
    styles.transform = parsed.raw ?? null;
  }
  if ("transformOrigin" in input) {
    const value = text(input.transformOrigin);
    const origin = value ? parseOrigin(value) : null;
    if (!value || origin) {
      transform = { ...transform, origin };
      styles.transformOrigin = null;
    }
  }
  if ("backfaceVisibility" in input) {
    const value = text(input.backfaceVisibility);
    if (!value || value === "hidden" || value === "visible") {
      transform = { ...transform, backface: value === "hidden" ? "hidden" : null };
      styles.backfaceVisibility = null;
    }
  }
  if (frame) {
    if ("perspective" in input) {
      const raw = input.perspective;
      const value = typeof raw === "number" ? raw : text(raw) === "none" || !text(raw) ? 0 : cssLength(text(raw));
      if (value !== null && value >= 0) {
        scene = { ...scene, perspective: value || null };
        styles.perspective = null;
      }
    }
    if ("perspectiveOrigin" in input) {
      const value = text(input.perspectiveOrigin);
      const origin = value ? parseOrigin(value) : null;
      if (!value || origin) {
        scene = { ...scene, perspectiveOrigin: origin };
        styles.perspectiveOrigin = null;
      }
    }
    if ("transformStyle" in input) {
      const value = text(input.transformStyle);
      if (!value || value === "flat" || value === "preserve-3d") {
        scene = { ...scene, mode: value === "preserve-3d" ? "preserve" : null };
        styles.transformStyle = null;
      }
    }
  }
  return { styles, ...(transform ? { transform } : {}), ...(scene ? { scene } : {}) };
}

/** Whether a style map holds CSS the fields would take (a node written before they existed). */
export function hasLiftableStyles(styles: Styles, frame: boolean): boolean {
  for (const key of TRANSFORM_CSS) {
    const value = styles[key];
    if (value === undefined || value === "") continue;
    const lifted = liftTransformStyles({ [key]: value }, frame);
    if (lifted.styles[key] !== value) return true;
  }
  return false;
}

/**
 * Every function of the fixed order, even at rest: two of these interpolate function by function in CSS (and the
 * Web Animations API), so a turn goes the way its numbers say and a flip passes through zero width, never through
 * a matrix decomposition that would spin it.
 */
export function tweenFunctions(transform: Transform | undefined): string {
  const t = { ...TRANSFORM_DEFAULTS, ...transform };
  return `translateZ(${num(t.depth)}px) rotateX(${num(t.rotateX)}deg) rotateY(${num(t.rotateY)}deg) rotate(${num(t.rotate)}deg) scale(${t.flipX ? -1 : 1}, ${t.flipY ? -1 : 1})`;
}
