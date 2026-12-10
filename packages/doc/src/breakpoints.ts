import * as Y from "yjs";
import {
  applyStyles,
  type Expansion,
  flattenOverrides,
  isVirtualId,
  type OverrideValue,
  overrideFieldKey,
  PATH_SEP,
  PLACEMENT_PROPS,
  readOverrides,
  splitVirtualId,
  styleField,
  underKey,
  walkLinked,
} from "./components";
import { px } from "./css";
import type { CanvasDoc } from "./doc";
import { inheritInteractions } from "./prototype-model";
import { retextRuns, type TextRun } from "./rich-text";
import { mergeScene, mergeTransform } from "./transform";
import type { NodeData, Styles } from "./types";

/** The end of a text override's flat key ("<layer>|text"). */
const TEXT_FIELD = overrideFieldKey("", "text");

// Responsive breakpoints, Framer's model on the component machinery. A page design (a top-level frame, the base)
// can have breakpoints: top-level frames that draw the base's layers live at their own width, like an instance
// draws its main. Each stores only what differs (overrides keyed by the base's layer ids, any style, visibility,
// text), so editing the base changes every breakpoint.
//
// A frame has two widths. Its design width is the frame's width on the canvas, what the layout is drawn at. Its
// range starts at "from" (a min-width, breakpointFrom on the frame) and runs up to the next frame's from: a base
// designed at 1440 applies from 1200 up, a tablet designed at 768 from 768 to 1199, a phone below 768. Narrower
// breakpoints inherit every change from the ones between them and the base (and wider ones from the narrower ones,
// for a mobile-first base), which is how max-width media queries cascade, so code with media queries draws exactly
// what the canvas shows at every width.

export const BREAKPOINT_PRESETS = [
  { name: "Desktop", width: 1440, from: 1200 },
  { name: "Laptop", width: 1024, from: 1024 },
  { name: "Tablet", width: 768, from: 768 },
  { name: "Phone", width: 390, from: 0 },
] as const;

/** Where a base design's range starts by default: desktops and laptops, whatever width it is designed at. */
export const BASE_FROM = 1200;

/** Why a change to the structure inside a breakpoint was refused. */
export const BREAKPOINT_LAYERS =
  "Layers in a breakpoint come from its base design. Add, move or delete layers on the base; in a breakpoint you can change their styles, text and visibility.";

/** What a breakpoint never takes from the frames it inherits: its place on the canvas and its width. */
const OWN_PROPS = new Set([...PLACEMENT_PROPS, "width"]);

function inheritable(styles: Styles): Styles {
  const out: Styles = {};
  for (const [prop, value] of Object.entries(styles)) if (!OWN_PROPS.has(prop)) out[prop] = value;
  return out;
}

/** A frame of a responsive design: the base or one of its breakpoints, with the screens it covers. */
export type BreakpointFrame = {
  id: string;
  name: string;
  /** The width it is designed at: the frame's width on the canvas. */
  width: number;
  /** Where its range starts, as stored (a min-width). */
  from: number;
  base: boolean;
  /** The screens it covers: from minWidth (0 for the narrowest) up to maxWidth (null for the widest). */
  minWidth: number;
  maxWidth: number | null;
  /** Its media query in code, or null for the base, whose styles apply everywhere else. */
  media: string | null;
};

const DEFAULT_WIDTH = 1440;

function widthOf(node: NodeData | null): number {
  return px(node?.styles.width) ?? DEFAULT_WIDTH;
}

/**
 * Where a frame's range starts. Frames made before ranges existed have none stored: a breakpoint starts at its
 * design width, as it did then, and a base at 1200, or its own width when it is narrower.
 */
export function fromOf(node: NodeData | null): number {
  if (!node) return 0;
  if (typeof node.breakpointFrom === "number") return node.breakpointFrom;
  const width = widthOf(node);
  return node.breakpoint ? width : Math.min(BASE_FROM, width);
}

/** The base a top-level frame belongs to: its own id, or its base's when it is a breakpoint. */
export function baseOf(doc: CanvasDoc, frameId: string): string {
  return doc.rawNode(frameId)?.breakpoint?.baseId ?? frameId;
}

/**
 * The frames of a responsive design, widest range first, each with the screens it covers and its media query.
 * Takes the base or any of its breakpoints; a frame without breakpoints is a design of one frame.
 */
export function breakpointFrames(doc: CanvasDoc, frameId: string): BreakpointFrame[] {
  const baseId = baseOf(doc, frameId);
  const base = doc.rawNode(baseId);
  if (!base) return [];
  const baseFrom = fromOf(base);
  const list = [
    { id: baseId, name: base.name, width: widthOf(base), from: baseFrom, base: true },
    ...doc.breakpointIds(baseId).map((id) => {
      const node = doc.rawNode(id) as NodeData;
      return { id, name: node.name, width: widthOf(node), from: fromOf(node), base: false };
    }),
  ].sort((a, b) => b.from - a.from || Number(b.base) - Number(a.base) || (a.id < b.id ? -1 : 1));
  return list.map((frame, i) => {
    const wider = list[i - 1];
    const narrower = list[i + 1];
    const media = frame.base
      ? null
      : frame.from < baseFrom
        ? `(width < ${wider?.from ?? baseFrom}px)`
        : `(width >= ${frame.from}px)`;
    return { ...frame, minWidth: narrower ? frame.from : 0, maxWidth: wider ? wider.from - 1 : null, media };
  });
}

/** A frame's range for people: "768 to 1199", "1200 and up", "Up to 767". */
export function rangeLabel(frame: Pick<BreakpointFrame, "minWidth" | "maxWidth">): string {
  if (frame.maxWidth === null) return `${frame.minWidth} and up`;
  if (frame.minWidth === 0) return `Up to ${frame.maxWidth}`;
  return `${frame.minWidth} to ${frame.maxWidth}`;
}

/** The frame whose layout a screen `width` px wide shows. */
export function frameForWidth(frames: BreakpointFrame[], width: number): BreakpointFrame | null {
  return frames.find((frame) => width >= frame.minWidth) ?? frames[frames.length - 1] ?? null;
}

/** Phone sized: a layout this wide or narrower is drawn for phones. */
export const PHONE_MAX_WIDTH = 480;

/**
 * How a page shows on screens narrower than its narrowest layout when that layout isn't a phone layout: at its design
 * width, scaled down to fit the screen like a desktop page zoomed out, since reflowing a fixed desktop layout into a
 * phone's width squeezes it out of shape. `width` is that layout's design width; `until` is where a wider frame takes
 * over (null when the narrowest layout is the only one, or the widest). Null when the narrowest layout is phone sized
 * (it reflows, narrowing to the screen) or has no fixed width.
 */
export function screenFit(
  doc: CanvasDoc,
  frameId: string,
): { frameId: string; width: number; until: number | null } | null {
  const frames = breakpointFrames(doc, frameId);
  const narrowest = frames[frames.length - 1];
  if (!narrowest) return null;
  const width = px(doc.rawNode(narrowest.id)?.styles.width);
  if (width === null || width <= PHONE_MAX_WIDTH) return null;
  return { frameId: narrowest.id, width, until: narrowest.maxWidth === null ? null : narrowest.maxWidth + 1 };
}

/** The breakpoints a breakpoint inherits, nearest the base first (those whose ranges lie between it and the base). */
export function inheritChain(doc: CanvasDoc, raw: NodeData): NodeData[] {
  const baseId = raw.breakpoint?.baseId;
  if (!baseId) return [];
  const baseFrom = fromOf(doc.rawNode(baseId));
  const from = fromOf(raw);
  const narrower = from < baseFrom;
  return doc
    .breakpointIds(baseId)
    .filter((id) => id !== raw.id)
    .map((id) => doc.rawNode(id) as NodeData)
    .filter((node) => {
      const f = fromOf(node);
      return narrower ? f > from && f < baseFrom : f < from && f > baseFrom;
    })
    .sort((a, b) => (narrower ? fromOf(b) - fromOf(a) : fromOf(a) - fromOf(b)));
}

/**
 * Sets where a frame's range starts (the base or a breakpoint). Two frames of one design can't start at the same
 * width.
 */
export function setBreakpointFrom(doc: CanvasDoc, frameId: string, from: number): void {
  const value = Math.round(from);
  if (!Number.isFinite(value) || value < 0 || value > 7680) throw new Error("A range starts between 0 and 7680 px.");
  const frames = breakpointFrames(doc, frameId);
  if (!frames.some((frame) => frame.id === frameId))
    throw new Error("Only a page design and its breakpoints have ranges.");
  if (frames.some((frame) => frame.id !== frameId && frame.from === value))
    throw new Error(`Another frame of this design already starts at ${value} px.`);
  // An unchanged value writes nothing, so a field committing twice (Enter, then blur) leaves one undo step.
  if (doc.rawNode(frameId)?.breakpointFrom === value) return;
  doc.transact(() => doc.ynode(frameId).set("breakpointFrom", value));
}
/**
 * Where a frame joining a design (a duplicated or pasted breakpoint) starts its range: where it started before when
 * that is free, else at its own width, else at the free width nearest below it (or above). Two frames of one design
 * never share a from, so their ranges never overlap.
 */
export function freeFrom(doc: CanvasDoc, baseId: string, wanted: number | undefined, width: number): number {
  const taken = new Set(breakpointFrames(doc, baseId).map((frame) => frame.from));
  const own = Math.min(Math.max(Math.round(width), 0), 7680);
  for (const candidate of [wanted, own]) if (typeof candidate === "number" && !taken.has(candidate)) return candidate;
  for (let step = 1; step <= 7680; step++) {
    if (own - step >= 0 && !taken.has(own - step)) return own - step;
    if (own + step <= 7680 && !taken.has(own + step)) return own + step;
  }
  return own;
}

/** A breakpoint's root styles before its own: the base's, then each inherited breakpoint's, without placement. */
export function inheritedRootStyles(doc: CanvasDoc, raw: NodeData): Styles {
  const base = doc.rawNode(raw.breakpoint?.baseId ?? "");
  let styles = inheritable(base?.styles ?? {});
  for (const node of inheritChain(doc, raw)) styles = applyStyles(styles, inheritable(node.styles));
  return styles;
}

/** Whether a node can be a base design: a top-level frame that is neither a breakpoint nor an instance. */
export function canHaveBreakpoints(node: NodeData | null): boolean {
  return !!node && node.type === "frame" && node.parentId === null && !node.breakpoint && !node.instance;
}

/**
 * A breakpoint's layers: the base's, with the overrides of every breakpoint it inherits and then its own. A
 * breakpoint whose base is gone draws an empty frame.
 */
export function expandBreakpoint(doc: CanvasDoc, raw: NodeData): Expansion {
  const link = raw.breakpoint as NonNullable<NodeData["breakpoint"]>;
  const out: Expansion = {
    root: raw,
    nodes: new Map(),
    children: new Map(),
    // Breakpoints added, removed or resized change what this one inherits: the store re-expands on "bp:<base>".
    deps: new Set([raw.id, link.baseId, `bp:${link.baseId}`]),
    diffs: new Map(),
    overridden: new Set(),
  };
  const base = doc.rawNode(link.baseId);
  if (!canHaveBreakpoints(base) || !base) {
    out.root = { ...raw, styles: applyStyles({}, raw.styles), breakpoint: { ...link, missing: true } };
    out.children.set(raw.id, []);
    return out;
  }
  const chain = inheritChain(doc, raw);
  const flat: Record<string, OverrideValue> = {};
  for (const node of [...chain, raw]) {
    out.deps.add(node.id);
    const own = flattenOverrides(node.breakpoint?.overrides ?? {});
    // Plain words keep the formatting of the words they replace: a wider breakpoint's formatted words, when it
    // has some, or the wider runs would win over these words.
    for (const [field, value] of Object.entries(own)) {
      if (!field.endsWith(TEXT_FIELD) || typeof value !== "string") continue;
      const runsField = overrideFieldKey(field.slice(0, -TEXT_FIELD.length), "runs");
      const wider = flat[runsField];
      if (!(runsField in own) && Array.isArray(wider)) flat[runsField] = retextRuns(wider as TextRun[], value);
    }
    Object.assign(flat, own);
  }
  out.root = {
    ...raw,
    type: base.type,
    styles: applyStyles(inheritedRootStyles(doc, raw), raw.styles),
    breakpoint: { baseId: link.baseId, overrides: link.overrides },
  };
  const shader = raw.shader ?? base.shader;
  if (shader) out.root.shader = shader;
  const video = raw.video ?? base.video;
  if (video) out.root.video = video;
  const embed = raw.embed ?? base.embed;
  if (embed) out.root.embed = embed;
  // The page's own interactions (an after delay on the base, say) play at every width, like its layers' do.
  const interactions = inheritInteractions(raw.interactions, base.interactions);
  if (interactions) out.root.interactions = interactions;
  // One design is one page: its HTML element and its SEO are the base's, at every width (setPageSeo and
  // setSemantics write a breakpoint's to its base).
  if (base.semantics) out.root.semantics = base.semantics;
  else delete out.root.semantics;
  if (base.seo) out.root.seo = base.seo;
  else delete out.root.seo;
  const themeMode = raw.themeMode ?? base.themeMode;
  if (themeMode) out.root.themeMode = themeMode;
  else delete out.root.themeMode;
  // Its transform and camera are the base's, with the fields this width set over them.
  const transform = mergeTransform(base.transform, raw.transform);
  if (transform) out.root.transform = transform;
  else delete out.root.transform;
  const scene3d = mergeScene(base.scene3d, raw.scene3d);
  if (scene3d) out.root.scene3d = scene3d;
  else delete out.root.scene3d;
  // Its animations are its own list when it set one (an empty one plays none), else the base's.
  const animation = raw.animation ?? base.animation;
  if (animation?.length) out.root.animation = animation;
  else delete out.root.animation;
  walkLinked(
    doc.componentSource,
    out,
    raw,
    { scope: doc.componentSource.doc, node: base, ref: base.id },
    readOverrides(Object.entries(flat)),
    true,
  );
  return out;
}

// ---- Operations ----

/**
 * Adds a breakpoint to a base design (or to the design a breakpoint belongs to), to the right of its frames, top
 * aligned with the base. Returns the new frame's id.
 */
export function createBreakpoint(
  doc: CanvasDoc,
  frameId: string,
  options: { width: number; name?: string; from?: number },
): string {
  const baseId = baseOf(doc, frameId);
  const base = doc.rawNode(baseId);
  if (!canHaveBreakpoints(base) || !base) {
    throw new Error("Breakpoints belong to a page design: a top-level frame that is not an instance.");
  }
  const width = Math.round(options.width);
  if (!Number.isFinite(width) || width < 120 || width > 7680) throw new Error("A breakpoint is 120 to 7680 px wide.");
  const frames = breakpointFrames(doc, baseId);
  const preset = BREAKPOINT_PRESETS.find((candidate) => candidate.width === width);
  // A preset brings its range (a phone covers everything under the next frame); any other width starts its own.
  const from = Math.round(options.from ?? preset?.from ?? width);
  if (!Number.isFinite(from) || from < 0 || from > 7680) throw new Error("A range starts between 0 and 7680 px.");
  if (frames.some((frame) => frame.from === from))
    throw new Error(
      `Another frame of this design already starts at ${from} px. Pass from: the narrowest screen width this breakpoint is for.`,
    );
  const name = options.name?.trim() || preset?.name || `Breakpoint ${width}`;
  let right = Number.NEGATIVE_INFINITY;
  for (const frame of frames) {
    const node = doc.rawNode(frame.id);
    right = Math.max(right, (px(node?.styles.left) ?? 0) + frame.width);
  }
  const top = px(base.styles.top) ?? 0;
  let left = Math.round(right + 80);
  // A frame of another design in the way: start a row of its own, in empty space.
  const blocked = doc.childIds(null, base.pageId).some((id) => {
    if (frames.some((frame) => frame.id === id)) return false;
    const node = doc.rawNode(id);
    const x = px(node?.styles.left) ?? 0;
    const y = px(node?.styles.top) ?? 0;
    const w = px(node?.styles.width) ?? 0;
    // Heights that hug their content aren't known here: count them as tall, so the new frame keeps clear.
    const h = px(node?.styles.height) ?? 2000;
    const baseHeight = px(base.styles.height) ?? 2000;
    return x < left + width && left < x + w && y < top + baseHeight && top < y + h;
  });
  if (blocked) left = doc.findEmptySpot(base.pageId).left;
  return doc.transact(() => {
    // The base keeps the range it had, even if its width changes later.
    if (typeof base.breakpointFrom !== "number") doc.ynode(baseId).set("breakpointFrom", fromOf(base));
    return doc.createNode(
      { type: "frame", name, styles: { left, top, width }, breakpoint: { baseId }, breakpointFrom: from },
      { parentId: null, pageId: base.pageId },
    );
  });
}

/** The frame and override key a layer of a responsive design is stored under ("" for the frame itself). */
export function breakpointKey(doc: CanvasDoc, id: string): { frameId: string; key: string } {
  if (isVirtualId(id)) {
    const { instanceId, key } = splitVirtualId(id);
    if (doc.rawNode(instanceId)?.breakpoint) return { frameId: instanceId, key };
  }
  const top = doc.topLevelOf(id);
  return { frameId: top, key: top === id ? "" : id };
}

/** The same layer in every other frame of its responsive design (the base's own id, or "<breakpoint>;<key>"). */
export function counterpartIds(doc: CanvasDoc, id: string): string[] {
  const { frameId, key } = breakpointKey(doc, id);
  const frames = breakpointFrames(doc, frameId);
  if (frames.length < 2) return [];
  return frames
    .filter((frame) => frame.id !== frameId)
    .map((frame) => (key ? (frame.base ? key : `${frame.id}${PATH_SEP}${key}`) : frame.id))
    .filter((other) => doc.has(other));
}

/**
 * Sets overrides on layers of a breakpoint by their base layer id (or "" for the breakpoint frame): styles, text
 * and visibility. A style value of null or "" removes the override, so the layer shows what it inherits again.
 */
export function setBreakpointOverrides(
  doc: CanvasDoc,
  breakpointId: string,
  entries: {
    layer: string;
    styles?: Record<string, string | number | null>;
    text?: string | null;
    hidden?: boolean | null;
  }[],
): void {
  const raw = doc.rawNode(breakpointId);
  if (!raw?.breakpoint) throw new Error(`${raw?.name ?? breakpointId} is not a breakpoint.`);
  doc.transact(() => {
    for (const entry of entries) {
      const id = entry.layer ? `${breakpointId}${PATH_SEP}${entry.layer}` : breakpointId;
      if (!doc.has(id)) throw new Error(`No layer ${entry.layer} in the base design.`);
      if (entry.styles) {
        const set: Record<string, string | number> = {};
        const cleared: string[] = [];
        for (const [prop, value] of Object.entries(entry.styles)) {
          if (value === null || value === "") cleared.push(prop);
          else set[prop] = value;
        }
        if (Object.keys(set).length) doc.updateStyles(id, set);
        if (cleared.length)
          resetBreakpointOverrides(
            doc,
            id,
            cleared.map((prop) => `styles.${prop}`),
          );
      }
      if (entry.text !== undefined) {
        if (entry.text === null) resetBreakpointOverrides(doc, id, ["text"]);
        else doc.setText(id, entry.text);
      }
      if (entry.hidden !== undefined) {
        if (entry.hidden === null) resetBreakpointOverrides(doc, id, ["hidden"]);
        else doc.setHidden([id], entry.hidden);
      }
    }
  });
}

/**
 * Removes a breakpoint's overrides on one layer (and the layers under it), or only `fields` ("text", "hidden",
 * "styles.<prop>"). On the breakpoint frame itself it clears its style overrides but keeps its place and width.
 */
export function resetBreakpointOverrides(doc: CanvasDoc, id: string, fields?: string[]): void {
  const { frameId, key } = breakpointKey(doc, id);
  const raw = doc.rawNode(frameId);
  if (!raw?.breakpoint) throw new Error(`${doc.node(id)?.name ?? id} is not in a breakpoint.`);
  doc.transact(() => {
    if (key) {
      const overrides = doc.overridesY(frameId);
      // Text goes with its formatting (rich-text.ts): resetting "text" resets "runs" too.
      const flats = fields
        ?.flatMap((field) => (field === "text" ? ["text", "runs"] : [field]))
        .map((field) => overrideFieldKey(key, field.startsWith("styles.") ? styleField(field.slice(7)) : field));
      for (const name of Array.from(overrides.keys()))
        if (flats ? flats.includes(name) : underKey(name, key)) overrides.delete(name);
      return;
    }
    const styles = doc.ynode(frameId).get("styles") as Y.Map<string>;
    const props = fields
      ? fields.filter((field) => field.startsWith("styles.")).map((field) => field.slice(7))
      : Array.from(styles.keys());
    for (const prop of props) if (!OWN_PROPS.has(prop)) styles.delete(prop);
    if (!fields || fields.includes("hidden")) doc.ynode(frameId).set("hidden", false);
    if (!fields) {
      const overrides = doc.overridesY(frameId);
      for (const name of Array.from(overrides.keys())) overrides.delete(name);
    }
  });
}

/** Every override a breakpoint stores, as "<layer>" and field ("text", "hidden", "styles.<prop>") with its value. */
export function breakpointOverrideList(
  doc: CanvasDoc,
  breakpointId: string,
): { layer: string; field: string; value: unknown }[] {
  const raw = doc.rawNode(breakpointId);
  if (!raw?.breakpoint) return [];
  const out: { layer: string; field: string; value: unknown }[] = [];
  const base = inheritedRootStyles(doc, raw);
  for (const [prop, value] of Object.entries(raw.styles))
    if (!OWN_PROPS.has(prop) && base[prop] !== value) out.push({ layer: "", field: `styles.${prop}`, value });
  if (raw.hidden) out.push({ layer: "", field: "hidden", value: true });
  for (const [layer, override] of Object.entries(raw.breakpoint.overrides)) {
    for (const [prop, value] of Object.entries(override.styles ?? {}))
      out.push({ layer, field: `styles.${prop}`, value });
    for (const field of ["text", "hidden", "name", "svg"] as const)
      if (override[field] !== undefined) out.push({ layer, field, value: override[field] });
  }
  return out;
}

/** A Yjs map for a new breakpoint's overrides, filled from a spec's (copying a breakpoint keeps them). */
export function overridesMap(overrides: Record<string, unknown> | undefined): Y.Map<unknown> {
  const map = new Y.Map<unknown>();
  for (const [key, value] of Object.entries(flattenOverrides((overrides ?? {}) as never))) map.set(key, value);
  return map;
}
