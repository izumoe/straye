import { type Animation, copyAnimations, readAnimations } from "./animation";
import { type Embed, isEmbedValue } from "./embed";
import { inheritInteractions, qualifyInteractions } from "./prototype-model";
import { normalizeRuns, retextRuns, richRuns, runsText, type TextRun } from "./rich-text";
import type { ShaderFill } from "./shader";
import { mergeScene, mergeTransform } from "./transform";
import type { InstanceData, LibraryCopy, NodeData, Override, Styles } from "./types";
import { cloneVectorNetwork } from "./vector-network";
import type { VideoFill } from "./video";

const isShaderValue = (value: unknown): value is ShaderFill =>
  !!value && typeof value === "object" && typeof (value as ShaderFill).shader === "string";

const isVideoValue = (value: unknown): value is VideoFill =>
  !!value && typeof value === "object" && typeof (value as VideoFill).src === "string";

// Same order as doc.ts's byIndex, kept here so this module doesn't import the doc (which imports it).
const byIndex = (a: NodeData, b: NodeData) =>
  a.index < b.index ? -1 : a.index > b.index ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

// Components, Figma's model adapted to HTML and flex.
//   - A main component is a frame with a `component` def. Its subtree is the component.
//   - An instance is a frame with `instance` data and no stored children. Reads expand it: its children are the
//     main's layers, live, under virtual ids "<instanceId>;<mainLayerId>". Through a nested instance the path grows
//     one segment per instance boundary ("<instanceId>;<nestedInstanceId>;<layerId>"), never per frame, so a layer
//     keeps its id when the main moves it into another frame.
//   - Overrides are a diff keyed by that path without the instance's own id, stored on the outermost instance (the
//     one whose id starts the virtual id). They survive edits to the main, and two people overriding different
//     properties of one layer at once both keep theirs, because each property is its own key in a Y.Map.
//   - The instance's own style map holds overrides of the main's root, plus its own placement (left, top, flex
//     child settings), which never come from the main.
//   - Libraries: another file's published components, copied into this one (see LibraryCopy). A component ref is
//     the main's node id, or "<libraryFileId>:<nodeId>" for a library's.
// Everything here is pure: reads go through a Scope, so the doc, the editor's cache and library copies share it.

/** Joins the segments of a virtual id and of an override key. */
export const PATH_SEP = ";";
/** Separates a layer's key from the property in the flat Y.Map that stores overrides ("<key>|text"). */
export const FIELD_SEP = "|";
const STYLE_FIELD = "s.";
/** Semantics overrides (semantics.ts) are stored one field per key too: "<key>|h.href". */
const SEMANTIC_FIELD = "h.";
/** Transform and camera overrides (transform.ts), one field per key: "<key>|t.rotateX", "<key>|3.perspective". */
export const TRANSFORM_FIELD = "t.";
export const SCENE_FIELD = "3.";

export function isVirtualId(id: string): boolean {
  return id.includes(PATH_SEP);
}

/** The outermost instance a virtual id belongs to, and the override key of the layer inside it. */
export function splitVirtualId(id: string): { instanceId: string; key: string } {
  const at = id.indexOf(PATH_SEP);
  if (at === -1) return { instanceId: id, key: "" };
  return { instanceId: id.slice(0, at), key: id.slice(at + 1) };
}

/** A component ref as its library (null for this file) and the main's node id. */
export function parseRef(ref: string): { library: string | null; id: string } {
  const at = ref.lastIndexOf(":");
  return at === -1 ? { library: null, id: ref } : { library: ref.slice(0, at), id: ref.slice(at + 1) };
}

/** A ref read inside a library copy points into that library; outside it, it needs the library's prefix. */
export function qualifyRef(ref: string, library: string | null): string {
  return library && !ref.includes(":") ? `${library}:${ref}` : ref;
}

/**
 * Style properties that place a node in its parent rather than shape it. An instance takes none of these from its
 * main (the main sits in its own parent, often the canvas); they come from the instance's own style map.
 */
export const PLACEMENT_PROPS = new Set([
  "position",
  "left",
  "top",
  "right",
  "bottom",
  "inset",
  "flexGrow",
  "flexShrink",
  "flexBasis",
  "flex",
  "alignSelf",
  "order",
  "zIndex",
  // Where it sits in a grid parent.
  "gridColumn",
  "gridRow",
  "gridArea",
  "gridColumnStart",
  "gridColumnEnd",
  "gridRowStart",
  "gridRowEnd",
  "justifySelf",
  "placeSelf",
]);

export function stripPlacement(styles: Styles): Styles {
  const out: Styles = {};
  for (const [prop, value] of Object.entries(styles)) if (!PLACEMENT_PROPS.has(prop)) out[prop] = value;
  return out;
}

/** Applies a style diff: "" removes the property. */
export function applyStyles(base: Styles, diff: Styles | undefined): Styles {
  if (!diff) return base;
  const out = { ...base };
  for (const [prop, value] of Object.entries(diff)) {
    if (value === "") delete out[prop];
    else out[prop] = value;
  }
  return out;
}

/** Where nodes are read from: this file (library null) or a library copy. */
export interface Scope {
  library: string | null;
  node(id: string): NodeData | null;
  children(id: string): string[];
}

export interface ComponentSource {
  doc: Scope;
  library(fileId: string): Scope | null;
  /**
   * Per-page rooms (shell.ts): a main of this file that sits on another page, read from the shell's index of mains.
   * Its scope's library is null, like the doc's, so refs inside it stay this file's. Absent for a whole-file doc.
   */
  elsewhere?(id: string): { scope: Scope; pageId: string } | null;
}

const libraryScopes = new WeakMap<Pick<LibraryCopy, "nodes">, Scope>();

/** A library copy as a Scope, indexed once per copy. */
export function libraryScope(copy: LibraryCopy): Scope {
  return nodesScope(copy, copy.fileId);
}

/**
 * Any list of stored nodes as a Scope for `library` (null: this file's), indexed once per list: a library copy, or
 * one of the shell's entries for a main on another page.
 */
export function nodesScope(copy: Pick<LibraryCopy, "nodes">, library: string | null): Scope {
  const cached = libraryScopes.get(copy);
  if (cached) return cached;
  const nodes = new Map<string, NodeData>();
  const groups = new Map<string, NodeData[]>();
  for (const node of copy.nodes) {
    nodes.set(node.id, node);
    if (!node.parentId) continue;
    const list = groups.get(node.parentId) ?? [];
    list.push(node);
    groups.set(node.parentId, list);
  }
  const children = new Map<string, string[]>();
  for (const [parent, list] of groups)
    children.set(
      parent,
      list.sort(byIndex).map((node) => node.id),
    );
  const scope: Scope = {
    library,
    node: (id) => nodes.get(id) ?? null,
    children: (id) => children.get(id) ?? [],
  };
  libraryScopes.set(copy, scope);
  return scope;
}

/** Finds a ref's main. Records what it read in `deps`, so caches know when to expand again. */
export function findMain(
  source: ComponentSource,
  ref: string,
  deps?: Set<string>,
): { scope: Scope; node: NodeData; ref: string } | null {
  const { library, id } = parseRef(ref);
  let scope: Scope | null = source.doc;
  if (library) {
    deps?.add(`lib:${library}`);
    scope = source.library(library);
  } else {
    deps?.add(id);
    // Not on this page: a main on another page, through the shell (per-page rooms only).
    const found = !source.doc.node(id) && source.elsewhere ? source.elsewhere(id) : null;
    if (found) {
      deps?.add(`page:${found.pageId}`);
      scope = found.scope;
    }
  }
  const node = scope?.node(id);
  if (!scope || !node?.component) return null;
  return { scope, node, ref };
}

// ---- Expanding an instance ----

export type Expansion = {
  /** The instance itself, styled from its main. */
  root: NodeData;
  /** Every layer inside it, by virtual id. */
  nodes: Map<string, NodeData>;
  /** Children in paint order, for the root and every virtual frame. */
  children: Map<string, string[]>;
  /** What the expansion read: node ids of this file, and "lib:<fileId>" for libraries. */
  deps: Set<string>;
  /** Nested instances' style diffs over their main's root, for copying them out as instances. */
  diffs: Map<string, Styles>;
  /** Layers an override changed, so boolean groups over them are worked out again (boolean.ts). */
  overridden: Set<string>;
};

/**
 * One instance boundary on the way down: its overrides, the current layer's key relative to it, and the instance
 * itself (`owner`), whose own children fill slots. The outermost level's owner is the instance stored in this file,
 * so what it puts in its slots are real nodes; deeper owners are nested instances inside a main, whose slot content
 * is part of that main and draws as virtual layers.
 */
type Level = {
  overrides: Record<string, Override>;
  key: string;
  library: string | null;
  owner: SlotOwner;
};

type SlotOwner = { id: string; scope: Scope; real: boolean; instanceVid: string; levels: Level[] };

const MAX_DEPTH = 32;

function applyOverride(node: NodeData, override: Override | undefined) {
  if (!override) return;
  if (override.styles) node.styles = applyStyles(node.styles, override.styles);
  if (node.type === "text") {
    // Formatted words win; plain words keep the formatting of the text they replace (rich-text.ts).
    if (override.runs) {
      node.text = runsText(override.runs);
      const rich = richRuns(override.runs);
      if (rich) node.runs = rich;
      else delete node.runs;
    } else if (override.text !== undefined) {
      const rich = node.runs ? richRuns(retextRuns(node.runs, override.text)) : undefined;
      node.text = override.text;
      if (rich) node.runs = rich;
      else delete node.runs;
    }
  }
  if (override.svg !== undefined && node.type === "svg") node.svg = override.svg;
  if (override.hidden !== undefined) node.hidden = override.hidden;
  if (override.name !== undefined) node.name = override.name;
  if (override.shader === false) delete node.shader;
  else if (override.shader && node.type !== "text") node.shader = override.shader;
  if (override.video === false) delete node.video;
  else if (override.video && node.type !== "text") node.video = override.video;
  if (override.embed === false) delete node.embed;
  else if (override.embed && node.type !== "text") node.embed = override.embed;
  if (override.semantics) node.semantics = { ...node.semantics, ...override.semantics };
  if (override.transform) setOrDelete(node, "transform", mergeTransform(node.transform, override.transform));
  if (override.scene3d) setOrDelete(node, "scene3d", mergeScene(node.scene3d, override.scene3d));
  if (override.animation) setOrDelete(node, "animation", override.animation.length ? override.animation : undefined);
}

/** The animations an instance's root plays: its own list (empty takes the main's off), else the main's. */
function rootAnimation(instance: NodeData, main: NodeData): Animation[] | undefined {
  const list = instance.animation ?? main.animation;
  return list?.length ? list : undefined;
}

function setOrDelete<K extends "transform" | "scene3d" | "animation">(
  node: NodeData,
  key: K,
  value: NodeData[K] | undefined,
) {
  if (value) node[key] = value;
  else delete node[key];
}

/** The video an instance's root draws: its own, none when it took the main's off, else the main's. */
function rootVideo(instance: NodeData, main: NodeData): NodeData["video"] {
  return instance.video ?? (instance.instance?.noVideo ? undefined : main.video);
}

/** The embed an instance's root draws: its own, none when it took the main's off, else the main's. */
function rootEmbed(instance: NodeData, main: NodeData): NodeData["embed"] {
  return instance.embed ?? (instance.instance?.noEmbed ? undefined : main.embed);
}

/** The shader an instance's root draws: its own, none when it took the main's off, else the main's. */
function rootShader(instance: NodeData, main: NodeData): NodeData["shader"] {
  return instance.shader ?? (instance.instance?.noShader ? undefined : main.shader);
}

/** A layer as reads show it: one an instance placed in a slot has that slot (a virtual id) as its parent. */
export function presented(node: NodeData): NodeData {
  return node.slotOf !== undefined && node.parentId
    ? { ...node, parentId: `${node.parentId}${PATH_SEP}${node.slotOf}` }
    : node;
}

/** The layers an instance placed in one slot, in order (`children` are the instance's stored children). */
export function slotContent(scope: Scope, ownerId: string, key: string): string[] {
  return scope.children(ownerId).filter((id) => scope.node(id)?.slotOf === key);
}

/** Expands an instance stored in this file into its layers. Missing mains and cycles draw an empty frame. */
export function expandInstance(source: ComponentSource, raw: NodeData): Expansion {
  const instance = raw.instance as InstanceData;
  const out: Expansion = {
    root: raw,
    nodes: new Map(),
    children: new Map(),
    deps: new Set([raw.id]),
    diffs: new Map(),
    overridden: new Set(),
  };
  const main = findMain(source, instance.componentId, out.deps);
  if (!main) {
    out.root = { ...raw, styles: applyStyles({}, raw.styles), instance: { ...instance, missing: true } };
    out.children.set(raw.id, []);
    return out;
  }
  out.root = {
    ...raw,
    type: main.node.type,
    styles: applyStyles(stripPlacement(main.node.styles), raw.styles),
    instance: {
      componentId: instance.componentId,
      overrides: instance.overrides,
      ...(instance.noShader ? { noShader: true } : {}),
      ...(instance.noVideo ? { noVideo: true } : {}),
      ...(instance.noEmbed ? { noEmbed: true } : {}),
    },
  };
  const shader = rootShader(raw, main.node);
  if (shader) out.root.shader = shader;
  else delete out.root.shader;
  const video = rootVideo(raw, main.node);
  if (video) out.root.video = video;
  else delete out.root.video;
  const embed = rootEmbed(raw, main.node);
  if (embed) out.root.embed = embed;
  else delete out.root.embed;
  // The instance's HTML is its main's, with what the instance set over it.
  const semantics = { ...main.node.semantics, ...raw.semantics };
  if (Object.keys(semantics).length) out.root.semantics = semantics;
  // Its transform and camera are its main's, with the fields the instance set over them.
  setOrDelete(out.root, "transform", mergeTransform(main.node.transform, raw.transform));
  setOrDelete(out.root, "scene3d", mergeScene(main.node.scene3d, raw.scene3d));
  setOrDelete(out.root, "animation", rootAnimation(raw, main.node));
  if (raw.themeMode) out.root.themeMode = raw.themeMode;
  else if (main.node.themeMode) out.root.themeMode = main.node.themeMode;
  const interactions = inheritInteractions(
    raw.interactions,
    qualifyInteractions(main.node.interactions, main.scope.library),
  );
  if (interactions) out.root.interactions = interactions;
  walkLinked(source, out, raw, main, instance.overrides);
  return out;
}

/**
 * Fills an expansion with `main`'s layers, drawn under `raw` with `overrides` (keyed like an instance's). Instances
 * use it, and so do breakpoints (breakpoints.ts), which draw their base design's layers the same way and mark them
 * with `source.breakpoint`.
 */
export function walkLinked(
  source: ComponentSource,
  out: Expansion,
  raw: NodeData,
  main: { scope: Scope; node: NodeData; ref: string },
  overrides: Record<string, Override>,
  breakpoint = false,
): void {
  const walk = new Walker(source, out, raw.id, raw.pageId, breakpoint);
  walk.visiting.add(main.ref);
  const owner: SlotOwner = { id: raw.id, scope: source.doc, real: true, instanceVid: raw.id, levels: [] };
  out.children.set(
    raw.id,
    walk.children(main.scope, main.node.id, raw.id, raw.id, [{ overrides, key: "", library: null, owner }], 0),
  );
}

class Walker {
  readonly visiting = new Set<string>();
  constructor(
    private source: ComponentSource,
    private out: Expansion,
    private rootId: string,
    private pageId: string,
    private breakpoint = false,
  ) {}

  children(
    scope: Scope,
    sourceParent: string,
    instanceVid: string,
    parentVid: string,
    levels: Level[],
    depth: number,
  ): string[] {
    if (depth > MAX_DEPTH) return [];
    if (scope.library === null) this.out.deps.add(sourceParent);
    const ids: string[] = [];
    for (const childId of scope.children(sourceParent)) {
      const vid = this.layer(scope, childId, instanceVid, parentVid, levels, depth);
      if (vid) ids.push(vid);
    }
    return ids;
  }

  /** One of a main's layers, with its overrides, its own layers below it, and what fills it when it is a slot. */
  private layer(
    scope: Scope,
    childId: string,
    instanceVid: string,
    parentVid: string,
    levels: Level[],
    depth: number,
  ): string | null {
    const child = scope.node(childId);
    if (!child) return null;
    if (scope.library === null) this.out.deps.add(childId);
    const vid = `${instanceVid}${PATH_SEP}${childId}`;
    const keys = levels.map((level) => (level.key ? `${level.key}${PATH_SEP}${childId}` : childId));
    const node: NodeData = {
      id: vid,
      type: child.type,
      parentId: parentVid,
      pageId: this.pageId,
      index: child.index,
      name: child.name,
      styles: { ...child.styles },
      locked: child.locked,
      hidden: child.hidden,
      source: {
        instanceId: this.rootId,
        key: keys[0] as string,
        mainId: childId,
        ...(this.breakpoint ? { breakpoint: true } : {}),
      },
    };
    if (child.text !== undefined) node.text = child.text;
    if (child.runs) node.runs = child.runs;
    if (child.svg !== undefined) node.svg = child.svg;
    if (child.vector) node.vector = cloneVectorNetwork(child.vector);
    if (child.textStyle) node.textStyle = child.textStyle;
    if (child.themeMode) node.themeMode = child.themeMode;
    if (child.constraints) node.constraints = { ...child.constraints };
    if (child.guides) node.guides = child.guides;
    if (child.exports) node.exports = child.exports;
    if (child.slot && !child.instance) node.slot = { ...child.slot };
    if (child.boolean) node.boolean = { ...child.boolean };
    if (child.shader) node.shader = child.shader;
    if (child.interactions) node.interactions = child.interactions;
    if (child.scroll) node.scroll = child.scroll;
    if (child.video) node.video = child.video;
    if (child.embed) node.embed = child.embed;
    if (child.icon) node.icon = child.icon;
    if (child.semantics) node.semantics = { ...child.semantics };
    if (child.transform) node.transform = { ...child.transform };
    if (child.scene3d) node.scene3d = { ...child.scene3d };
    if (child.animation?.length) node.animation = child.animation;
    for (let i = levels.length - 1; i >= 0; i--) applyOverride(node, levels[i]?.overrides[keys[i] as string]);
    if (levels.some((level, i) => level.overrides[keys[i] as string])) this.out.overridden.add(vid);
    this.out.nodes.set(vid, node);

    if (!child.instance) {
      const filled = child.slot ? this.fill(vid, levels, keys, depth) : null;
      this.out.children.set(vid, filled ?? this.children(scope, childId, instanceVid, vid, levels, depth + 1));
      return vid;
    }
    // A nested instance: its own ref, unless an instance further out swapped it.
    let ref = qualifyRef(child.instance.componentId, scope.library);
    const diff: Styles = { ...child.styles };
    for (let i = levels.length - 1; i >= 0; i--) {
      const level = levels[i] as Level;
      const override = level.overrides[keys[i] as string];
      if (override?.swap) ref = qualifyRef(override.swap, level.library);
      Object.assign(diff, override?.styles ?? {});
    }
    this.out.diffs.set(vid, diff);
    const nested = findMain(this.source, ref, this.out.deps);
    const own = qualifyOverrides(child.instance.overrides, scope.library);
    if (!nested || this.visiting.has(nested.ref)) {
      node.styles = applyStyles({}, diff);
      node.instance = { componentId: ref, overrides: own, missing: true, nested: true };
      this.out.children.set(vid, []);
      return vid;
    }
    node.type = nested.node.type;
    node.styles = applyStyles(stripPlacement(nested.node.styles), diff);
    const interactions = inheritInteractions(
      qualifyInteractions(child.interactions, scope.library),
      qualifyInteractions(nested.node.interactions, nested.scope.library),
    );
    if (interactions) node.interactions = interactions;
    if (nested.node.semantics) node.semantics = { ...nested.node.semantics, ...node.semantics };
    if (nested.node.transform) setOrDelete(node, "transform", mergeTransform(nested.node.transform, node.transform));
    if (nested.node.scene3d) setOrDelete(node, "scene3d", mergeScene(nested.node.scene3d, node.scene3d));
    // Its main's shader shows unless the nested instance or an instance further out set or removed one.
    const shaderSet = levels.some((level, i) => level.overrides[keys[i] as string]?.shader !== undefined);
    if (!shaderSet && child.shader === undefined) {
      const shader = rootShader(child, nested.node);
      if (shader) node.shader = shader;
    }
    // Its main's animations play unless the nested instance or an instance further out set its own.
    const animationSet = levels.some((level, i) => level.overrides[keys[i] as string]?.animation !== undefined);
    if (!animationSet) setOrDelete(node, "animation", rootAnimation(child, nested.node));
    // The same for its video.
    const videoSet = levels.some((level, i) => level.overrides[keys[i] as string]?.video !== undefined);
    if (!videoSet && child.video === undefined) {
      const video = rootVideo(child, nested.node);
      if (video) node.video = video;
    }
    // And its embed.
    const embedSet = levels.some((level, i) => level.overrides[keys[i] as string]?.embed !== undefined);
    if (!embedSet && child.embed === undefined) {
      const embed = rootEmbed(child, nested.node);
      if (embed) node.embed = embed;
    }
    node.instance = {
      componentId: ref,
      overrides: mergeNestedOverrides(own, levels, keys),
      nested: true,
    };
    const owner: SlotOwner = { id: childId, scope, real: false, instanceVid, levels };
    const inner: Level[] = levels.map((level, i) => ({ ...level, key: keys[i] as string }));
    inner.push({ overrides: child.instance.overrides, key: "", library: scope.library, owner });
    this.visiting.add(nested.ref);
    this.out.children.set(vid, this.children(nested.scope, nested.node.id, vid, vid, inner, depth + 1));
    this.visiting.delete(nested.ref);
    return vid;
  }

  /**
   * A slot's content: the outermost instance that put layers in it wins. The stored instance's own layers are real
   * nodes, returned by id; a nested instance's are its main's layers, drawn virtual like the rest of that main.
   * Null when no instance filled it, so the main's default content shows.
   */
  private fill(vid: string, levels: Level[], keys: string[], depth: number): string[] | null {
    for (let i = 0; i < levels.length; i++) {
      const { owner } = levels[i] as Level;
      const key = keys[i] as string;
      if (owner.scope.library === null) this.out.deps.add(owner.id);
      const content = slotContent(owner.scope, owner.id, key);
      if (!content.length) continue;
      if (owner.real) {
        for (const id of content) this.out.deps.add(id);
        return content;
      }
      return content
        .map((id) => this.layer(owner.scope, id, owner.instanceVid, vid, owner.levels, depth + 1))
        .filter((id): id is string => !!id);
    }
    return null;
  }
}

/** Swap refs inside a library's overrides point into that library; out here they need its prefix. */
function qualifyOverrides(overrides: Record<string, Override>, library: string | null): Record<string, Override> {
  if (!library) return overrides;
  const out: Record<string, Override> = {};
  for (const [key, override] of Object.entries(overrides))
    out[key] = override.swap ? { ...override, swap: qualifyRef(override.swap, library) } : override;
  return out;
}

/**
 * What a nested instance's own layers are overridden with, keyed from it: its own overrides, then those the outer
 * instances store under its path, outer ones winning.
 */
function mergeNestedOverrides(
  own: Record<string, Override>,
  levels: Level[],
  keys: string[],
): Record<string, Override> {
  const out: Record<string, Override> = {};
  const add = (key: string, override: Override, library: string | null) => {
    const current = out[key] ?? {};
    const next: Override = { ...current, ...override };
    if (override.swap) next.swap = qualifyRef(override.swap, library);
    if (current.styles || override.styles) next.styles = { ...current.styles, ...override.styles };
    out[key] = next;
  };
  for (const [key, override] of Object.entries(own)) add(key, override, null);
  for (let i = levels.length - 1; i >= 0; i--) {
    const level = levels[i] as Level;
    const prefix = `${keys[i]}${PATH_SEP}`;
    for (const [key, override] of Object.entries(level.overrides))
      if (key.startsWith(prefix)) add(key.slice(prefix.length), override, level.library);
  }
  return out;
}

// ---- Storing overrides ----

/**
 * Overrides live in one flat Y.Map per instance, one key per layer and property ("<key>|text", "<key>|s.color"),
 * so concurrent edits to different properties merge instead of one replacing the other's whole entry.
 */
export function overrideFieldKey(key: string, field: string): string {
  return `${key}${FIELD_SEP}${field}`;
}

export function styleField(prop: string): string {
  return `${STYLE_FIELD}${prop}`;
}

/** One stored override value: a style or text field, hidden, or a shader fill (false removes the main's). */
export type OverrideValue =
  | string
  | number
  | boolean
  | ShaderFill
  | VideoFill
  | Embed
  | TextRun[]
  | [number, number]
  | Animation[];

export function flattenOverrides(overrides: Record<string, Override>): Record<string, OverrideValue> {
  const out: Record<string, OverrideValue> = {};
  for (const [key, override] of Object.entries(overrides)) {
    for (const [prop, value] of Object.entries(override.styles ?? {}))
      out[overrideFieldKey(key, styleField(prop))] = value;
    for (const field of ["text", "runs", "hidden", "name", "svg", "swap", "shader", "video", "embed"] as const) {
      const value = override[field];
      if (value !== undefined) out[overrideFieldKey(key, field)] = value;
    }
    if (override.animation) out[overrideFieldKey(key, "animation")] = copyAnimations(override.animation);
    for (const [field, value] of Object.entries(override.semantics ?? {}))
      if (value !== undefined) out[overrideFieldKey(key, `${SEMANTIC_FIELD}${field}`)] = value;
    for (const [field, value] of Object.entries(override.transform ?? {}))
      if (value !== undefined) out[overrideFieldKey(key, `${TRANSFORM_FIELD}${field}`)] = value;
    for (const [field, value] of Object.entries(override.scene3d ?? {}))
      if (value !== undefined) out[overrideFieldKey(key, `${SCENE_FIELD}${field}`)] = value;
  }
  return out;
}

export function readOverrides(entries: Iterable<[string, unknown]>): Record<string, Override> {
  const out: Record<string, Override> = {};
  for (const [flat, value] of entries) {
    const at = flat.lastIndexOf(FIELD_SEP);
    if (at === -1) continue;
    const key = flat.slice(0, at);
    const field = flat.slice(at + 1);
    const override = out[key] ?? {};
    if (field.startsWith(STYLE_FIELD) && typeof value === "string") {
      override.styles = { ...override.styles, [field.slice(STYLE_FIELD.length)]: value };
    } else if (field === "hidden" && typeof value === "boolean") override.hidden = value;
    else if ((field === "text" || field === "name" || field === "svg" || field === "swap") && typeof value === "string")
      override[field] = value;
    else if (field === "runs" && Array.isArray(value)) {
      try {
        override.runs = normalizeRuns(value);
      } catch {
        continue;
      }
    } else if (field === "shader" && (value === false || isShaderValue(value))) override.shader = value;
    else if (field === "video" && (value === false || isVideoValue(value))) override.video = value;
    else if (field === "embed" && (value === false || isEmbedValue(value))) override.embed = value;
    else if (field === "animation" && Array.isArray(value)) override.animation = readAnimations(value) ?? [];
    else if (field.startsWith(SEMANTIC_FIELD) && ["string", "number", "boolean"].includes(typeof value))
      override.semantics = { ...override.semantics, [field.slice(SEMANTIC_FIELD.length)]: value };
    else if (field.startsWith(TRANSFORM_FIELD)) {
      const merged = mergeTransform(override.transform, { [field.slice(TRANSFORM_FIELD.length)]: value });
      if (!merged || Object.keys(merged).length === Object.keys(override.transform ?? {}).length) continue;
      override.transform = merged;
    } else if (field.startsWith(SCENE_FIELD)) {
      const merged = mergeScene(override.scene3d, { [field.slice(SCENE_FIELD.length)]: value });
      if (!merged || Object.keys(merged).length === Object.keys(override.scene3d ?? {}).length) continue;
      override.scene3d = merged;
    } else continue;
    out[key] = override;
  }
  return out;
}

/** Whether a flat override key belongs to `key` or to a layer under it (through nested instances). */
export function underKey(flat: string, key: string): boolean {
  return flat.startsWith(`${key}${FIELD_SEP}`) || flat.startsWith(`${key}${PATH_SEP}`);
}

/** The overridden properties of one layer, as "text", "hidden", "name", "svg", "swap", "shader" or "styles.<prop>". */
export function overriddenFields(override: Override | undefined): string[] {
  if (!override) return [];
  const out: string[] = [];
  for (const field of ["text", "hidden", "name", "svg", "swap", "shader", "video", "embed", "animation"] as const)
    if (override[field] !== undefined) out.push(field);
  for (const prop of Object.keys(override.styles ?? {})) out.push(`styles.${prop}`);
  for (const field of Object.keys(override.semantics ?? {})) out.push(`semantics.${field}`);
  for (const field of Object.keys(override.transform ?? {})) out.push(`transform.${field}`);
  for (const field of Object.keys(override.scene3d ?? {})) out.push(`scene3d.${field}`);
  return out;
}

// ---- Matching layers between components ----

/**
 * Each layer of a component by its path of names from the root ("Content/Label", with "#2" for the third layer of
 * one name among its siblings). Switching variants carries overrides across by these paths, as Figma does, since
 * two variants are separate subtrees with their own ids.
 */
export function layerPaths(scope: Scope, rootId: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (parentId: string, prefix: string) => {
    const seen = new Map<string, number>();
    for (const id of scope.children(parentId)) {
      const node = scope.node(id);
      if (!node) continue;
      const count = seen.get(node.name) ?? 0;
      seen.set(node.name, count + 1);
      const path = `${prefix}${node.name.replace(/\//g, "_")}${count ? `#${count}` : ""}`;
      out.set(id, path);
      if (!node.instance) walk(id, `${path}/`);
    }
  };
  walk(rootId, "");
  return out;
}

/** Maps the layers of one component onto another's by their name paths. */
export function matchLayers(from: Scope, fromRoot: string, to: Scope, toRoot: string): Map<string, string> {
  const target = new Map<string, string>();
  for (const [id, path] of layerPaths(to, toRoot)) target.set(path, id);
  const out = new Map<string, string>();
  for (const [id, path] of layerPaths(from, fromRoot)) {
    const match = target.get(path);
    if (match) out.set(id, match);
  }
  return out;
}

/** Re-keys flat overrides onto another component's layers; overrides with no matching layer are dropped. */
export function translateOverrides(
  flat: Iterable<[string, unknown]>,
  mapping: Map<string, string>,
): [string, unknown][] {
  const out: [string, unknown][] = [];
  for (const [key, value] of flat) {
    const end = Math.min(...[key.indexOf(PATH_SEP), key.indexOf(FIELD_SEP)].filter((at) => at !== -1));
    const head = key.slice(0, end);
    const mapped = mapping.get(head);
    if (mapped) out.push([mapped + key.slice(end), value]);
  }
  return out;
}

// ---- Variants ----

/** "Size=Large, State=Hover" as variant values; a plain name is one value of "Property 1". */
export function parseVariantName(name: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of name.split(",")) {
    const [prop, ...rest] = part.split("=");
    if (!rest.length) continue;
    const key = prop?.trim();
    const value = rest.join("=").trim();
    if (key && value) out[key] = value;
  }
  return Object.keys(out).length ? out : { "Property 1": name.trim() || "Default" };
}

export function variantName(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([prop, value]) => `${prop}=${value}`)
    .join(", ");
}

export type VariantProperty = { name: string; options: string[] };

/** A set's variant properties, from its variants' values in their order. */
export function variantProperties(variants: NodeData[]): VariantProperty[] {
  const props = new Map<string, string[]>();
  for (const variant of variants) {
    for (const [name, value] of Object.entries(variant.component?.variant ?? {})) {
      const options = props.get(name) ?? [];
      if (!options.includes(value)) options.push(value);
      props.set(name, options);
    }
  }
  return Array.from(props, ([name, options]) => ({ name, options }));
}

/**
 * The variant to switch to when one property changes: the one with that value whose other values match the
 * current variant's best.
 */
export function pickVariant(variants: NodeData[], current: Record<string, string>, prop: string, value: string) {
  let best: NodeData | null = null;
  let bestScore = -1;
  for (const variant of variants) {
    const values = variant.component?.variant ?? {};
    if (values[prop] !== value) continue;
    let score = 0;
    for (const [name, wanted] of Object.entries(current)) if (name !== prop && values[name] === wanted) score++;
    if (score > bestScore) {
      best = variant;
      bestScore = score;
    }
  }
  return best;
}
