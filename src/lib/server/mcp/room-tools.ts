import {
  type CanvasDoc,
  type ComponentInfo,
  checkScenePatch,
  checkTransformPatch,
  cleanTokenName,
  componentCode,
  createComponent,
  createInstance,
  describeEmbed,
  htmlToSpecs,
  iconSpec,
  insertDetached,
  instanceCount,
  isBooleanOp,
  isTokenType,
  isVirtualId,
  libraries,
  listComponents,
  type NodeData,
  type NodeSpec,
  normalizeRuns,
  normalizeShaderFill,
  normalizeVideoFill,
  PATH_SEP,
  type Placement,
  px,
  Refusal,
  renameLayer,
  resetOverrides,
  responsiveCode,
  type ScenePatch,
  type ShaderFill,
  type StyleInput,
  setInstanceProperty,
  setSlot,
  setVariant,
  stylesheetsIn,
  swapInstance,
  type TextRun,
  type Token,
  type TokenType,
  type TransformPatch,
  type VideoFill,
  variantInfo,
  withFrameMetadata,
} from "@straye/doc";
import { animationTools } from "./animation-tools";
import { breakpointTools } from "./breakpoint-tools";
import { embedTools } from "./embed-tools";
import { resolveIcon } from "./icon-tools";
import { absoluteAssetUrls, computedStyles, jsxFor } from "./jsx";
import { colorFragments, glob, isColor, parseColor, propMatches, sameColor } from "./match";
import { prototypeTools } from "./prototype-tools";
import { type Content, data, fileHeader, nodeNotFound, ToolError, type ToolResult, text } from "./results";
import { seoTools } from "./seo-tools";

// The node, page and token tools, run against a file's live docs: its shell and one page at a time, in Convex
// (paged-mcp.ts, convex/docOps.ts). Pure functions of a CanvasDoc, so they are tested against a real Y.Doc. Each tool's
// arguments, result shape and error wording are kept stable, since agents read and match on them. A page's root,
// the parent of its artboards, has the id `root_node_<pageId>`.

export type RoomCall = {
  tool: string;
  args: Record<string, unknown>;
  file: { id: string; name: string };
  /** Where the key's owner is looking in this file, or null when they are elsewhere. */
  focus: { pageId: string | null; selection: string[] } | null;
  /** The app's origin, for file URLs. */
  origin: string;
};

/** What the MCP tool call still has to do after the docs answer: draw nodes, or read an image fill. */
export type RenderJob =
  | { kind: "screenshot"; nodeId: string; scale: 1 | 2; time?: number }
  | { kind: "export"; items: ExportItem[]; errors: { nodeId: string; error: string }[] }
  | { kind: "pdf"; nodeIds: string[]; name: string }
  | { kind: "fill"; nodeId: string; url: string }
  // set_page_seo with a frame for the social image: the page's other fields are written, then this renders the frame.
  | { kind: "socialImage"; pageId: string; sourceId: string; alt?: string };

export type ExportItem = {
  nodeId: string;
  name: string;
  format: string;
  scale: string;
  svg?: string;
  /** Video exports (mp4, webm, gif): seconds, 1 to 300 (10 by default). */
  durationSeconds?: number;
  /** MP4 frames are drawn over the page's colour (the canvas grey when the page has none). */
  background?: string;
};

export type RoomOutcome = {
  header: Content;
  result?: ToolResult;
  job?: RenderJob;
  /** Artboards the agent read or wrote, for the working indicator. */
  touched: string[];
  /** Artboards to release (finish_working_on_nodes), or all of them. */
  release?: string[] | "all";
  /** True when the doc changed. */
  wrote?: boolean;
};

export type RoomDeps = {
  /** Stores a data: URL image with the file and returns its URL. */
  storeDataUrl?: (dataUrl: string) => Promise<string>;
  /** A text layer's glyphs as a path in its own box (its fonts loaded in the Worker), for boolean_nodes. */
  outlineText?: (
    doc: CanvasDoc,
    id: string,
  ) => Promise<{
    d: string;
    fill: string;
    box: { x: number; y: number; width: number; height: number };
    layers?: { d: string; fill: string }[];
  }>;
};

const ROOT = "root_node_";
export const rootId = (pageId: string) => `${ROOT}${pageId}`;
const rootPage = (id: string) => (id.startsWith(ROOT) ? id.slice(ROOT.length) : null);

const COMPONENT: Record<NodeData["type"], string> = {
  frame: "Frame",
  rectangle: "Rectangle",
  text: "Text",
  svg: "SVG",
  shape: "Shape",
};
/**
 * The `component` type results report for a node, with Component, ComponentSet and Instance for the component
 * model (components.ts), and Boolean for a live boolean group (an SVG node with children).
 */
export const component = (node: NodeData) =>
  node.component
    ? "Component"
    : node.componentSet
      ? "ComponentSet"
      : node.instance
        ? "Instance"
        : node.boolean
          ? "Boolean"
          : (COMPONENT[node.type] ?? "Frame");

export type CommentNode = { id: string; name: string; component: string } | null;

/**
 * What the comment tools need from the doc (their threads live in Convex): the pages in order with their names,
 * and the node each pin sits on (id, name, component). A node that is gone reads as null.
 */
export function commentContext(
  doc: CanvasDoc,
  nodeIds: string[],
): { pages: { id: string; name: string }[]; nodes: Record<string, CommentNode>; touched: string[] } {
  const pages = doc.pages().map((page) => ({ id: page.id, name: page.name }));
  const nodes: Record<string, CommentNode> = {};
  for (const id of new Set(nodeIds)) {
    const page = rootPage(id);
    if (page) {
      nodes[id] = doc.page(page) ? { id, name: "(page root)", component: "PageRoot" } : null;
      continue;
    }
    const node = doc.node(id);
    nodes[id] = node ? { id: node.id, name: node.name, component: component(node) } : null;
  }
  // Reading a thread reads the node it is pinned to, so the agent shows as working there.
  return {
    pages,
    nodes,
    touched: indicators(
      doc,
      Object.keys(nodes).filter((id) => nodes[id] && !rootPage(id)),
    ),
  };
}

const TYPE_ORDER: TokenType[] = [
  "color",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "opacity",
  "breakpoint",
  "container",
  "spacing",
  "radius",
];

// ---- Shared readings ----

/** The header's contentHash: 32-bit FNV-1a over the tokens, so an agent can tell when someone else changed them. */
export function tokensHash(tokens: Token[]): string {
  let h = 2166136261;
  const mix = (c: number) => {
    h = Math.imul(h ^ c, 16777619);
  };
  const str = (s: string) => {
    for (let i = 0; i < s.length; i++) mix(s.charCodeAt(i));
  };
  for (const token of [...tokens].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    mix(1);
    str(token.type);
    mix(31);
    str(token.name);
    mix(31);
    str(token.description);
    mix(31);
    str(JSON.stringify(token.light));
    mix(31);
    str(JSON.stringify(token.dark));
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function size(node: NodeData): { width: number | null; height: number | null } {
  return { width: px(node.styles.width) || null, height: px(node.styles.height) || null };
}

type Pos = { worldX: number | null; worldY: number | null; x: number | null; y: number | null };

/**
 * Where a node is, when its styles say so without layout: artboards by left and top, placed children by their
 * offsets. Anything flex places reads as null, since it has no position until layout measures it.
 */
export function position(doc: CanvasDoc, id: string): Pos {
  const node = doc.node(id);
  if (!node) return { worldX: null, worldY: null, x: null, y: null };
  if (node.parentId === null) {
    const x = px(node.styles.left) ?? 0;
    const y = px(node.styles.top) ?? 0;
    return { worldX: x, worldY: y, x, y };
  }
  if (node.styles.position !== "absolute") return { worldX: null, worldY: null, x: null, y: null };
  const x = px(node.styles.left);
  const y = px(node.styles.top);
  const parent = position(doc, node.parentId);
  return {
    x,
    y,
    worldX: x !== null && parent.worldX !== null ? parent.worldX + x : null,
    worldY: y !== null && parent.worldY !== null ? parent.worldY + y : null,
  };
}

/** The artboard holding a node (a top-level frame), or null when it is an artboard or loose on the page. */
function artboardOf(doc: CanvasDoc, id: string): string | null {
  const node = doc.node(id);
  if (!node || node.parentId === null) return null;
  const top = doc.topLevelOf(id);
  return doc.isArtboard(top) ? top : null;
}

/** The artboard to show the working indicator on: the node itself when it is one. */
function indicatorFor(doc: CanvasDoc, id: string): string | null {
  if (!doc.has(id)) return null;
  if (doc.isArtboard(id)) return id;
  return artboardOf(doc, id);
}

export function indicators(doc: CanvasDoc, ids: string[]): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    const board = indicatorFor(doc, id);
    if (board && !doc.node(board)?.hidden) out.add(board);
  }
  return [...out];
}

function pageOf(doc: CanvasDoc, call: RoomCall, pageId?: unknown): string {
  if (typeof pageId === "string" && pageId) {
    if (!doc.page(pageId))
      throw new ToolError(
        `Page not found: "${pageId}". Use get_basic_info to list the pages in the currently open file.`,
      );
    return pageId;
  }
  const focused = call.focus?.pageId;
  if (focused && doc.page(focused)) return focused;
  const first = doc.pages()[0];
  if (!first) throw new ToolError("This file has no pages yet. Open it in Nollie once, then try again.");
  return first.id;
}

function requireNode(doc: CanvasDoc, id: string, message = nodeNotFound(id)): NodeData {
  const node = doc.node(id);
  if (!node) throw new ToolError(message);
  return node;
}

const short = (id: string) => `Node not found: ${id}`;

function childIdsOf(doc: CanvasDoc, id: string): string[] {
  const page = rootPage(id);
  return page ? doc.childIds(null, page) : doc.childIds(id);
}

function cap<T>(list: T[], limit: number, what: string) {
  return list.length > limit
    ? {
        items: list.slice(0, limit),
        truncated: true as const,
        truncatedMessage: `Showing first ${limit} of ${list.length} ${what}`,
      }
    : { items: list, truncated: undefined, truncatedMessage: undefined };
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function tokenList(doc: CanvasDoc): Token[] {
  const order = (type: TokenType) => TYPE_ORDER.indexOf(type);
  // Stable within a type: tokens keep the order the doc lists them in.
  return doc
    .tokens()
    .map((token, i) => ({ token, i }))
    .sort((a, b) => order(a.token.type) - order(b.token.type) || a.i - b.i)
    .map(({ token }) => token);
}

// ---- Tools ----

export type Handler = (doc: CanvasDoc, call: RoomCall, deps: RoomDeps) => Promise<Omit<RoomOutcome, "header">>;

export const ok = (value: unknown, extra: Omit<RoomOutcome, "header" | "result"> = { touched: [] }) => ({
  result: { content: [data(value)] },
  ...extra,
});

function basicInfo(doc: CanvasDoc, call: RoomCall, pageId: string) {
  const page = doc.page(pageId);
  if (!page)
    throw new ToolError(
      `Page not found: "${pageId}". Use get_basic_info to list the pages in the currently open file.`,
    );
  const tops = doc.childIds(null, pageId);
  const nodeCount = tops.reduce((sum, id) => sum + doc.subtreeIds(id).length, 0) + 1;
  const boards = tops.filter((id) => doc.isArtboard(id));
  const listed = cap(boards, 100, "artboards");
  const active = call.focus?.pageId && doc.page(call.focus.pageId) ? call.focus.pageId : null;
  const families = new Set<string>();
  const tokens = doc.tokenDeclarations("light");
  for (const node of doc.allNodes()) {
    const raw = node.styles.fontFamily;
    if (!raw) continue;
    const resolved = raw.replace(/var\(\s*(--[\w-]+)[^)]*\)/g, (_, name: string) => tokens[name] ?? "");
    const first = resolved
      .split(",")[0]
      ?.trim()
      .replace(/^["']|["']$/g, "");
    if (first) families.add(first);
  }
  return {
    fileName: call.file.name,
    pageName: page.name,
    pageId: page.id,
    url: `${call.origin}/file/${call.file.id}`,
    rootNodeId: rootId(page.id),
    nodeCount,
    artboardCount: boards.length,
    artboards: listed.items.map((id) => {
      const node = doc.requireNode(id);
      const where = position(doc, id);
      return {
        id,
        name: node.name,
        childCount: doc.childIds(id).length,
        ...size(node),
        worldX: where.worldX,
        worldY: where.worldY,
      };
    }),
    pages: doc
      .pages()
      .map((each, i) => ({ id: each.id, name: each.name, isActive: active ? each.id === active : i === 0 })),
    ...(listed.truncated
      ? { truncated: true, truncatedMessage: `Showing first 100 of ${boards.length} artboards` }
      : {}),
    fontFamilies: [...families],
    tokens: { items: tokenList(doc).map((token) => ({ name: `--${token.name}`, value: token.light })) },
  };
}

export { basicInfo };

function nodeInfo(doc: CanvasDoc, id: string) {
  const node = requireNode(doc, id);
  const children = doc.childIds(id);
  const listed = cap(children, 100, "child IDs");
  return {
    id,
    name: node.name,
    component: component(node),
    ...size(node),
    ...position(doc, id),
    isVisible: !node.hidden,
    isLocked: node.locked,
    parentId: node.parentId ?? rootId(node.pageId),
    childIds: listed.items,
    childCount: children.length,
    artboardId: artboardOf(doc, id),
    textContent: node.type === "text" ? (node.text ?? "") : null,
    ...componentInfo(doc, node),
    ...(node.boolean ? { booleanOperation: node.boolean.op } : {}),
    // 3D (@straye/doc transform.ts): the layer's transform fields and a frame's camera.
    ...(node.transform && Object.keys(node.transform).length ? { transform: node.transform } : {}),
    ...(node.scene3d && Object.keys(node.scene3d).length ? { scene3d: node.scene3d } : {}),
    // The animations it plays (@straye/doc animation.ts), as set_animation takes them.
    ...(node.animation?.length ? { animation: node.animation } : {}),
    // Its Rive embed (@straye/doc embed.ts), as place_rive and set_embed_inputs take it.
    ...(node.embed ? { embed: node.embed, embedSummary: describeEmbed(node.embed) } : {}),
    ...(listed.truncated ? { truncated: true, truncatedMessage: listed.truncatedMessage } : {}),
  };
}

/** What get_node_info adds for components: the main an instance draws, its overrides, where a layer comes from. */
function componentInfo(doc: CanvasDoc, node: NodeData): Record<string, unknown> {
  if (node.instance) {
    const main = mainSummary(doc, node.instance.componentId);
    return {
      componentId: node.instance.componentId,
      componentName: main?.name ?? null,
      ...(node.instance.missing ? { componentMissing: true } : {}),
      overrideCount: Object.keys(node.instance.overrides).length,
      ...(node.source ? { insideInstanceId: node.source.instanceId } : {}),
    };
  }
  if (node.component)
    return {
      instanceCount: instanceCount(doc, node.id),
      ...(node.component.description ? { description: node.component.description } : {}),
      ...(node.component.variant ? { variant: node.component.variant } : {}),
    };
  if (node.breakpoint)
    return { breakpointOf: node.breakpoint.baseId, ...(node.breakpoint.missing ? { baseMissing: true } : {}) };
  if (node.source?.breakpoint) return { insideBreakpointId: node.source.instanceId, baseLayerId: node.source.key };
  const slot = node.slot ? { slot: { name: node.slot.name } } : {};
  if (node.source) return { insideInstanceId: node.source.instanceId, mainLayerId: node.source.mainId, ...slot };
  if (node.parentId === null && doc.breakpointIds(node.id).length) return { breakpoints: doc.breakpointIds(node.id) };
  if (node.slotOf !== undefined && node.parentId) return { inSlot: node.parentId };
  return slot;
}

function summaryLine(node: NodeData, level: number): string {
  const { width, height } = size(node);
  const w = width ? String(Math.round(width)) : "?";
  const h = height ? String(Math.round(height)) : "?";
  const textPart = node.type === "text" && node.text ? ` "${node.text.slice(0, 60)}"` : "";
  const instancePart = node.instance
    ? ` → ${node.instance.missing ? "missing component" : node.instance.componentId}`
    : "";
  const slotPart = node.slot ? " [slot]" : "";
  const breakpointPart = node.breakpoint ? ` [breakpoint of ${node.breakpoint.baseId}]` : "";
  return `${"  ".repeat(level)}${component(node)} "${node.name}" (${node.id}) ${w}×${h}${textPart}${instancePart}${slotPart}${breakpointPart}${node.hidden ? " [hidden]" : ""}`;
}

function treeSummary(doc: CanvasDoc, rootIdArg: string, depth: number) {
  const lines: string[] = [];
  let budget = 1000;
  let truncated = false;
  const visit = (id: string, level: number) => {
    if (budget <= 0) {
      truncated = true;
      return;
    }
    const node = doc.node(id);
    if (!node) return;
    budget--;
    lines.push(summaryLine(node, level));
    const children = doc.childIds(id);
    if (!children.length) return;
    if (level >= depth) {
      lines.push(`${"  ".repeat(level)}  ... ${children.length} children`);
      return;
    }
    for (const child of children) visit(child, level + 1);
  };
  const page = rootPage(rootIdArg);
  if (page) {
    const pageInfo = doc.page(page);
    if (!pageInfo) throw new ToolError(`Page root not found: "${rootIdArg}".`);
    lines.push(`PageRoot "${pageInfo.name}" (${rootIdArg}) ?×?`);
    for (const child of doc.childIds(null, page)) {
      if (depth <= 0) break;
      visit(child, 1);
    }
  } else visit(rootIdArg, 0);
  return { lines, truncated };
}

// ---- 3D fields (set_transform_3d, update_styles' transform and scene3d) ----

/** Fields given as an object or as JSON, checked whole. */
function fieldsArg<T>(value: unknown, check: (input: unknown) => T, name: string): T {
  try {
    return check(typeof value === "string" ? JSON.parse(value) : value);
  } catch (error) {
    throw new ToolError(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function jsonPatch<T>(text: string, check: (input: unknown) => T, example: string): T {
  try {
    return check(JSON.parse(text));
  } catch (error) {
    throw new ToolError(
      `Give the 3D fields as JSON, like ${example}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// ---- update_styles: which styles do nothing where they are (inert styles, reported back to the agent) ----

const FLEX = new Set(["flex", "inline-flex"]);
const FLEX_OR_GRID = new Set(["flex", "inline-flex", "grid", "inline-grid"]);
const GRID = new Set(["grid", "inline-grid"]);
const isZero = (value: string | undefined) => value !== undefined && /^0(\.0+)?(px)?$/.test(value.trim());

export function inertStyles(styles: Record<string, string>, parentDisplay: string, isText: boolean): string[] {
  const out: string[] = [];
  const own = styles.display ?? (isText ? "inline-block" : "block");
  const positioned = styles.position === "absolute" || styles.position === "fixed";
  const drop = (prop: string) => {
    if (prop in styles) out.push(prop);
  };
  if (!FLEX.has(parentDisplay)) {
    for (const prop of ["flexGrow", "flexBasis", "flex"]) drop(prop);
    if (isZero(styles.flexShrink)) drop("flexShrink");
  }
  if (!FLEX_OR_GRID.has(parentDisplay)) {
    for (const prop of ["alignSelf", "order", "zIndex"]) drop(prop);
    if (isZero(styles.minWidth)) drop("minWidth");
    if (isZero(styles.minHeight)) drop("minHeight");
  }
  if (!GRID.has(parentDisplay)) {
    for (const prop of [
      "gridColumn",
      "gridRow",
      "gridArea",
      "gridColumnStart",
      "gridColumnEnd",
      "gridRowStart",
      "gridRowEnd",
    ])
      drop(prop);
  }
  if (FLEX.has(parentDisplay)) drop("justifySelf");
  if (positioned) {
    drop("alignSelf");
    drop("justifySelf");
  }
  if (!FLEX.has(own)) {
    drop("flexDirection");
    drop("flexWrap");
  }
  if (!FLEX_OR_GRID.has(own) && !isText) {
    drop("justifyContent");
    drop("alignItems");
  }
  if (!FLEX_OR_GRID.has(own)) for (const prop of ["gap", "rowGap", "columnGap"]) drop(prop);
  if (
    styles.position === "relative" &&
    !["top", "right", "bottom", "left", "inset", "insetBlock", "insetInline"].some((prop) => prop in styles)
  )
    drop("position");
  if (
    "verticalAlign" in styles &&
    !(["inline", "inline-block", "table-cell"].includes(own) && !FLEX_OR_GRID.has(parentDisplay) && !positioned)
  )
    drop("verticalAlign");
  return [...new Set(out)];
}

function parentDisplay(doc: CanvasDoc, node: NodeData): string {
  if (!node.parentId) return "block";
  return doc.node(node.parentId)?.styles.display ?? "block";
}

// ---- write_html: images and clones ----

/** A data: URL image, as agents paste them into markup and styles. */
export const DATA_URL = /data:image\/(?:png|jpe?g|webp|gif|avif|svg\+xml)(?:;[\w=-]+)*;base64,[A-Za-z0-9+/=\s]+/g;
/** Image sources in markup: `<img src>` values and `url(...)` references (background images, inline styles). */
const IMG_SRC = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))/gi;
/**
 * URLs the server can fetch or already holds: web URLs, data: URLs, uploaded assets, and in-document `#id`
 * references (SVG gradients and masks). Anything else, such as a file:// path or another app's URL scheme, points
 * somewhere the remote server can't reach.
 */
const REACHABLE = /^(?:https?:|data:|\/api\/assets\/|#)/i;

function unreachableImage(text: string): string | undefined {
  for (const pattern of [IMG_SRC, CSS_URL])
    for (const match of text.matchAll(pattern)) {
      const url = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (url && !REACHABLE.test(url)) return url;
    }
  return undefined;
}

function refuseUnreachable(text: string) {
  const url = unreachableImage(text);
  if (url === undefined) return;
  const shown = url.length > 60 ? `${url.slice(0, 60)}…` : url;
  throw new ToolError(
    `The Nollie MCP server can't reach the image ${shown}: only https URLs and data: URLs work. ` +
      "Pass the image as an https URL or a data: URL instead.",
  );
}

async function prepareHtml(html: string, deps: RoomDeps): Promise<string> {
  refuseUnreachable(html);
  const found = html.match(DATA_URL);
  if (!found || !deps.storeDataUrl) return html;
  let out = html;
  for (const dataUrl of new Set(found)) {
    const url = await deps.storeDataUrl(dataUrl.replace(/\s+/g, ""));
    out = out.split(dataUrl).join(url);
  }
  return out;
}

async function prepareStyles(styles: StyleInput, deps: RoomDeps): Promise<StyleInput> {
  const out: StyleInput = {};
  for (const [prop, value] of Object.entries(styles)) {
    out[prop] = typeof value === "string" ? await prepareHtml(value, deps) : value;
  }
  return out;
}

function createdEntry(doc: CanvasDoc, id: string) {
  const node = doc.node(id);
  const where = position(doc, id);
  return { id, name: node?.name ?? "", component: node ? component(node) : "", ...where };
}

// ---- Tokens ----

function tokenValue(value: unknown): string {
  return typeof value === "number" ? String(value) : String(value ?? "").trim();
}

function validTokenValue(type: TokenType, value: string): boolean {
  if (!value) return false;
  if (/^var\(--[\w-]+\)$/.test(value)) return true;
  if (type === "color") return isColor(value) || /^(oklch|oklab|lab|lch|color|color-mix)\(/i.test(value);
  if (type === "fontWeight") return /^\d{1,4}$/.test(value) || /^(normal|bold|lighter|bolder)$/i.test(value);
  if (type === "opacity") return /^(0|1|0?\.\d+|\d{1,3}%)$/.test(value);
  return true;
}

function circular(doc: CanvasDoc, name: string, value: string): boolean {
  const seen = new Set([name]);
  let current = value;
  for (let i = 0; i < 16; i++) {
    const ref = /^var\(--([\w-]+)\)$/.exec(current)?.[1];
    if (!ref) return false;
    if (seen.has(ref)) return true;
    seen.add(ref);
    const next = doc.token(ref);
    if (!next) return false;
    current = next.light;
  }
  return true;
}

// ---- Export scales ----

export function parseScale(scale: string): { kind: "x" | "w" | "h" | "p"; value: number } | null {
  const match = /^(\d+(?:\.\d+)?)(x|w|h|p)$/.exec(scale);
  if (!match) return null;
  return { kind: match[2] as "x" | "w" | "h" | "p", value: Number(match[1]) };
}

// ---- The handlers ----

const handlers: Record<string, Handler> = {
  async get_basic_info(doc, call) {
    return ok(basicInfo(doc, call, pageOf(doc, call, call.args.pageId)));
  },

  async open_file(doc, call) {
    return ok(basicInfo(doc, call, pageOf(doc, call, call.args.pageId)));
  },

  async get_selection(doc, call) {
    const ids = (call.focus?.selection ?? []).filter((id) => doc.has(id));
    const listed = cap(ids, 100, "selected nodes");
    return ok(
      {
        selectedNodes: listed.items.map((id) => {
          const node = doc.requireNode(id);
          const board = artboardOf(doc, id);
          return {
            id,
            name: node.name,
            component: component(node),
            ...size(node),
            ...position(doc, id),
            artboardId: board,
            artboardName: board ? (doc.node(board)?.name ?? null) : null,
            parentId: node.parentId ?? rootId(node.pageId),
            childCount: doc.childIds(id).length,
          };
        }),
        count: ids.length,
        ...(listed.truncated ? { truncated: true, truncatedMessage: listed.truncatedMessage } : {}),
      },
      { touched: indicators(doc, ids) },
    );
  },

  async get_node_info(doc, call) {
    const id = String(call.args.nodeId ?? "");
    const page = rootPage(id);
    if (page) {
      const info = doc.page(page);
      if (!info) throw new ToolError(nodeNotFound(id));
      const children = doc.childIds(null, page);
      return ok({
        id,
        name: info.name,
        component: "PageRoot",
        width: null,
        height: null,
        worldX: null,
        worldY: null,
        x: null,
        y: null,
        isVisible: true,
        isLocked: false,
        parentId: null,
        childIds: children.slice(0, 100),
        childCount: children.length,
        artboardId: null,
        textContent: null,
      });
    }
    return ok(nodeInfo(doc, id), { touched: indicators(doc, [id]) });
  },

  async get_children(doc, call) {
    const id = String(call.args.nodeId ?? "");
    if (!rootPage(id) || !doc.page(rootPage(id) as string)) {
      if (!doc.has(id))
        throw new ToolError(
          `Node not found: "${id}". The node may have been deleted, the ID is incorrect, or it exists in a different file. Use get_tree_summary or get_selection to discover valid node IDs.`,
        );
    }
    const children = childIdsOf(doc, id);
    const listed = cap(children, 100, "children");
    return ok(
      {
        children: listed.items.map((child) => {
          const node = doc.requireNode(child);
          return {
            id: child,
            name: node.name,
            component: component(node),
            childCount: doc.childIds(child).length,
            ...position(doc, child),
          };
        }),
        count: children.length,
        ...(listed.truncated ? { truncated: true, truncatedMessage: listed.truncatedMessage } : {}),
      },
      { touched: indicators(doc, [id]) },
    );
  },

  async get_tree_summary(doc, call) {
    const id = String(call.args.nodeId ?? "");
    const rawDepth = typeof call.args.depth === "number" ? call.args.depth : 3;
    const depth = Math.min(Math.max(Math.round(rawDepth), 1), 10);
    if (!rootPage(id) && !doc.has(id))
      throw new ToolError(
        `Node not found: "${id}". The node may have been deleted, the ID is incorrect, or it exists in a different file. Use get_selection to find selected nodes, or get_children on an artboard to explore the hierarchy.`,
      );
    const { lines, truncated } = treeSummary(doc, id, depth);
    return ok(
      {
        summary: lines.join("\n"),
        nodeId: id,
        depth,
        ...(truncated ? { truncated: true, truncatedMessage: "Output truncated at 1000 nodes" } : {}),
      },
      { touched: indicators(doc, [id]) },
    );
  },

  async set_transform_3d(doc, call) {
    const ids = strings(call.args.nodeIds);
    if (!ids.length) throw new ToolError("No nodeIds provided");
    const transform =
      call.args.transform === undefined ? undefined : fieldsArg(call.args.transform, checkTransformPatch, "transform");
    const scene =
      call.args.scene3d === undefined ? undefined : fieldsArg(call.args.scene3d, checkScenePatch, "scene3d");
    if (!transform && !scene) throw new ToolError("Give transform fields, scene3d fields, or both.");
    const relative = call.args.relative === true;
    const updates: { nodeId: string; transform: Record<string, unknown>; scene3d?: Record<string, unknown> }[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    for (const nodeId of ids) {
      const node = doc.node(nodeId);
      if (!node || rootPage(nodeId)) {
        errors.push({ nodeId, error: short(nodeId) });
        continue;
      }
      if (scene && node.type !== "frame") {
        errors.push({ nodeId, error: "Only frames take scene3d: put the camera on the frame holding the layers." });
        continue;
      }
      if (transform) doc.setTransform([nodeId], transform, { relative });
      if (scene) doc.setScene3d([nodeId], scene);
      const after = doc.requireNode(nodeId);
      updates.push({
        nodeId,
        transform: { ...after.transform },
        ...(after.type === "frame" ? { scene3d: { ...after.scene3d } } : {}),
      });
    }
    const done = updates.map((update) => update.nodeId);
    return ok(
      { updates, ...(errors.length ? { errors } : {}) },
      { touched: indicators(doc, done), wrote: done.length > 0 },
    );
  },

  async get_computed_styles(doc, call) {
    const ids = strings(call.args.nodeIds);
    const styles: Record<string, Record<string, string> | null> = {};
    for (const id of ids) {
      const node = doc.node(id);
      styles[id] = node
        ? Object.fromEntries(
            Object.entries(computedStyles(doc, node)).map(([prop, value]) => [prop, absoluteAssetUrls(value)]),
          )
        : null;
    }
    return ok({ styles }, { touched: indicators(doc, ids) });
  },

  async get_jsx(doc, call) {
    const id = String(call.args.nodeId ?? "");
    if (!doc.has(id)) throw new ToolError(short(id));
    const format = call.args.format === "inline-styles" ? "inline-styles" : "tailwind";
    const animation = call.args.animationOutput === "motion" ? "motion" : "css";
    let out: string;
    try {
      // A frame with breakpoints, asked for responsive code, is one component with media queries (Tailwind's
      // responsive variants, or a stylesheet for inline styles). A design with components comes out as React
      // function components, one per main, used by its instances.
      const responsive =
        call.args.responsive === true
          ? responsiveCode(doc, [id], format === "tailwind" ? "tailwind" : "react", { animation })
          : null;
      out =
        responsive ??
        componentCode(doc, [id], format === "tailwind" ? "tailwind" : "inline", { animation }) ??
        jsxFor(doc, id, format, animation);
      // With metadata, the code is a page module carrying its page's head (@straye/doc seo.ts).
      const metadata = call.args.metadata;
      if (metadata === "next" || metadata === "tanstack")
        out = withFrameMetadata(doc, doc.topLevelOf(id), out, metadata);
    } catch (error) {
      throw new ToolError(`JSX generation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { result: { content: [text(absoluteAssetUrls(out))] }, touched: indicators(doc, [id]) };
  },

  async find_nodes(doc, call) {
    const filters = Array.isArray(call.args.filters)
      ? (call.args.filters as { styleName?: unknown; styleValue?: unknown }[]).map((filter) => ({
          styleName: typeof filter.styleName === "string" ? filter.styleName : undefined,
          styleValue: typeof filter.styleValue === "string" ? filter.styleValue : undefined,
        }))
      : [];
    const textValue = typeof call.args.textValue === "string" ? call.args.textValue : undefined;
    if (!filters.length && textValue === undefined)
      throw new ToolError("Pass filters, textValue, or both, to say what to look for.");
    let scope: string[];
    if (typeof call.args.nodeId === "string" && call.args.nodeId) {
      const id = call.args.nodeId;
      const page = rootPage(id);
      if (page) scope = doc.childIds(null, page).flatMap((top) => doc.subtreeIds(top));
      else if (doc.has(id)) scope = doc.subtreeIds(id);
      else
        throw new ToolError(
          `Node not found: "${id}". Use get_tree_summary or get_children to discover valid node IDs.`,
        );
    } else if (typeof call.args.pageId === "string" && call.args.pageId) {
      const page = pageOf(doc, call, call.args.pageId);
      scope = doc.childIds(null, page).flatMap((top) => doc.subtreeIds(top));
    } else {
      scope = doc.pages().flatMap((page) => doc.childIds(null, page.id).flatMap((top) => doc.subtreeIds(top)));
    }
    const tokens = doc.tokenDeclarations("light");
    const textTest = textValue !== undefined ? glob(textValue) : null;
    const found: { id: string; name: string; component: string; matched: Record<string, string>[] }[] = [];
    let truncated = false;
    for (const id of scope) {
      const node = doc.node(id);
      if (!node) continue;
      const matched: Record<string, string>[] = [];
      let every = true;
      for (const filter of filters) {
        const hit = matchFilter(node.styles, filter, tokens);
        if (!hit) {
          every = false;
          break;
        }
        matched.push(hit);
      }
      if (!every) continue;
      if (textTest) {
        if (node.type !== "text" || !textTest(node.text ?? "")) continue;
        matched.push({ textValue: node.text ?? "" });
      }
      if (found.length === 200) {
        truncated = true;
        break;
      }
      found.push({ id, name: node.name, component: component(node), matched });
    }
    return ok(
      {
        nodes: found,
        count: found.length,
        ...(truncated
          ? { truncated: true, truncatedMessage: "Stopped at the first 200 matches; narrow your filters to see more." }
          : {}),
      },
      {
        touched: indicators(
          doc,
          found.map((node) => node.id),
        ),
      },
    );
  },

  async get_tokens(doc, call) {
    const types = strings(call.args.types);
    const test = typeof call.args.namePattern === "string" ? glob(call.args.namePattern) : null;
    const tokens = tokenList(doc).filter(
      (token) => (!types.length || types.includes(token.type)) && (!test || test(`--${token.name}`)),
    );
    if (call.args.format === "css" || call.args.format === "tailwind") {
      const block = (selector: string, pick: (token: Token) => string, list: Token[]) =>
        `${selector} {\n${list.map((token) => `  --${token.name}: ${pick(token)};`).join("\n")}\n}\n`;
      if (call.args.format === "tailwind")
        return { result: { content: [text(block("@theme", (token) => token.light, tokens))] }, touched: [] };
      const darks = tokens.filter((token) => token.dark !== token.light);
      const css =
        block(":root", (token) => token.light, tokens) +
        (darks.length ? `\n${block('[data-theme="dark"]', (token) => token.dark, darks)}` : "");
      return { result: { content: [text(css)] }, touched: [] };
    }
    return ok({
      tokens: tokens.map((token) => ({
        name: `--${token.name}`,
        type: token.type,
        value: token.light,
        // Straye tokens carry a value per theme; the dark one shows when it differs.
        ...(token.dark !== token.light ? { darkValue: token.dark } : {}),
        ...(token.description ? { description: token.description } : {}),
      })),
    });
  },

  async create_tokens(doc, call) {
    const input = Array.isArray(call.args.tokens) ? (call.args.tokens as Record<string, unknown>[]) : [];
    const results: Record<string, unknown>[] = [];
    let wrote = false;
    for (const entry of input) {
      const name = cleanTokenName(String(entry.name ?? ""));
      const type = String(entry.type ?? "");
      const value = tokenValue(entry.value);
      if (!name || !isTokenType(type)) {
        results.push({ result: "error", message: `Invalid token type "${type}".` });
        continue;
      }
      if (!validTokenValue(type, value)) {
        results.push({ result: "error", message: `Invalid value "${value}" for token type "${type}".` });
        continue;
      }
      if (circular(doc, name, value)) {
        results.push({ result: "error", message: `Circular token reference "${value}".` });
        continue;
      }
      // Straye tokens have a value per theme: darkValue, when given, is the dark one.
      const dark = entry.darkValue === undefined ? value : tokenValue(entry.darkValue);
      if (!validTokenValue(type, dark)) {
        results.push({ result: "error", message: `Invalid darkValue "${dark}" for token type "${type}".` });
        continue;
      }
      if (circular(doc, name, dark)) {
        results.push({ result: "error", message: `Circular token reference "${dark}".` });
        continue;
      }
      const existing = doc.token(name);
      if (existing) {
        if (existing.type === type && existing.light === value && existing.dark === dark)
          results.push({ name: `--${name}`, result: "created" });
        else
          results.push({
            result: "error",
            message: `A token named "--${name}" already exists. Use set_tokens to change it.`,
          });
        continue;
      }
      doc.createTokens([
        {
          name,
          type,
          light: value,
          dark,
          description: typeof entry.description === "string" ? entry.description : "",
        },
      ]);
      wrote = true;
      results.push({ name: `--${name}`, result: "created" });
    }
    return ok({ tokens: results, count: results.length }, { touched: [], wrote });
  },

  async set_tokens(doc, call) {
    const input = Array.isArray(call.args.tokens) ? (call.args.tokens as Record<string, unknown>[]) : [];
    const results: Record<string, unknown>[] = [];
    let wrote = false;
    for (const entry of input) {
      const raw = String(entry.name ?? "");
      const name = cleanTokenName(raw);
      const token = doc.token(name);
      if (!token) {
        results.push({ result: "error", message: `Token not found: "${raw}". No token has that CSS variable name.` });
        continue;
      }
      if (entry.delete === true) {
        doc.setTokens([{ name, delete: true }]);
        wrote = true;
        results.push({ name: raw, result: "deleted" });
        continue;
      }
      const value = entry.value === undefined ? undefined : tokenValue(entry.value);
      if (value !== undefined && !validTokenValue(token.type, value)) {
        results.push({ result: "error", message: `Invalid value "${value}" for token type "${token.type}".` });
        continue;
      }
      if (value !== undefined && circular(doc, name, value)) {
        results.push({ result: "error", message: `Circular token reference "${value}".` });
        continue;
      }
      const dark = entry.darkValue === undefined ? undefined : tokenValue(entry.darkValue);
      if (dark !== undefined && !validTokenValue(token.type, dark)) {
        results.push({ result: "error", message: `Invalid darkValue "${dark}" for token type "${token.type}".` });
        continue;
      }
      if (dark !== undefined && circular(doc, name, dark)) {
        results.push({ result: "error", message: `Circular token reference "${dark}".` });
        continue;
      }
      // value moves both themes while they match; once the dark theme differs, value is the light one alone.
      const themed = dark !== undefined || token.dark !== token.light;
      try {
        doc.setTokens([
          {
            name,
            ...(typeof entry.newName === "string" ? { rename: entry.newName } : {}),
            ...(value !== undefined ? (themed ? { light: value } : { value }) : {}),
            ...(dark !== undefined ? { dark } : {}),
            ...(typeof entry.description === "string" ? { description: entry.description } : {}),
          },
        ]);
        wrote = true;
        results.push({ name: typeof entry.newName === "string" ? entry.newName : raw, result: "updated" });
      } catch (error) {
        results.push({ result: "error", message: error instanceof Error ? error.message : String(error) });
      }
    }
    return ok({ tokens: results, count: results.length }, { touched: [], wrote });
  },

  async create_page(doc, call) {
    const pageId = doc.createPage(typeof call.args.name === "string" ? call.args.name : undefined);
    return ok({ pageId, name: doc.page(pageId)?.name }, { touched: [], wrote: true });
  },

  async rename_pages(doc, call) {
    const input = Array.isArray(call.args.updates) ? (call.args.updates as { pageId?: unknown; name?: unknown }[]) : [];
    if (!input.length) throw new ToolError("No updates provided");
    const updates: { pageId: string; name: string }[] = [];
    const errors: { pageId: string; error: string }[] = [];
    for (const update of input) {
      const pageId = String(update.pageId ?? "");
      if (!doc.page(pageId)) {
        errors.push({ pageId, error: `Page not found: ${pageId}` });
        continue;
      }
      doc.renamePage(pageId, String(update.name ?? ""));
      updates.push({ pageId, name: doc.page(pageId)?.name ?? "" });
    }
    return ok({ updates, ...(errors.length ? { errors } : {}) }, { touched: [], wrote: updates.length > 0 });
  },

  async create_artboard(doc, call, deps) {
    const pageId = pageOf(doc, call, call.args.pageId);
    const input = (call.args.styles ?? {}) as StyleInput;
    const styles = await prepareStyles({ ...input }, deps);
    // Artboards are always placed by the server, never by the caller; width and height fall back to a desktop frame.
    delete styles.left;
    delete styles.top;
    const measure = (value: StyleInput[string], fallback: number) =>
      typeof value === "number" ? value : typeof value === "string" && value.trim() ? (px(value) ?? value) : fallback;
    styles.width = measure(styles.width, 1440);
    styles.height = measure(styles.height, 900);
    const id = doc.createArtboard(pageId, {
      name: typeof call.args.name === "string" && call.args.name.trim() ? call.args.name : "Artboard",
      styles,
    });
    const node = doc.requireNode(id);
    const where = position(doc, id);
    return ok(
      { id, name: node.name, worldX: where.worldX, worldY: where.worldY, ...size(node) },
      { touched: [id], wrote: true },
    );
  },

  async write_html(doc, call, deps) {
    const target = String(call.args.targetNodeId ?? "");
    const mode = call.args.mode === "replace" ? "replace" : "insert-children";
    const page = rootPage(target);
    if (page) {
      if (!doc.page(page)) throw new ToolError(short(target));
      if (mode === "replace") throw new ToolError("Cannot replace a page root node");
    } else {
      const node = doc.node(target);
      if (!node) throw new ToolError(short(target));
      instanceRefusal(doc, node, mode === "replace" ? "replace" : "write into");
      if (mode === "insert-children" && node.type !== "frame")
        throw new ToolError(`Node "${node.name}" (${component(node)}) cannot have children`);
    }
    const html = await prepareHtml(String(call.args.html ?? ""), deps);
    let specs: NodeSpec[];
    try {
      specs = htmlToSpecs(html, { clone: (id) => (doc.has(id) ? doc.toSpec(id) : null) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ToolError(message.startsWith("Node not found") ? message : `HTML parsing failed: ${message}`);
    }
    if (!specs.length) throw new ToolError("HTML produced no design nodes");
    const before = mode === "replace" ? indicators(doc, [target]) : [];
    // @keyframes in a <style> become the file's shared keyframes (@straye/doc keyframes.ts), for the animations the
    // markup's inline `animation` styles play (those lift into each layer's animation field as it is created).
    const keyframes = doc.importKeyframes(stylesheetsIn(html));
    const roots = page ? doc.writeHtml(specs, { pageId: page }) : doc.writeHtml(specs, { parentId: target }, mode);
    // Keyframes whose name the file already used for others came in under a free one, which these layers play.
    doc.renameImportedAnimations(roots, keyframes.renamed);
    const created = roots.flatMap((id) => doc.subtreeIds(id));
    return ok(
      {
        createdNodes: created.map((id) => createdEntry(doc, id)),
        ...(keyframes.imported.length ? { keyframes: keyframes.imported } : {}),
        ...(Object.keys(keyframes.renamed).length ? { keyframesRenamed: keyframes.renamed } : {}),
        ...(keyframes.skipped.length ? { keyframesSkipped: keyframes.skipped } : {}),
      },
      { touched: [...new Set([...before, ...indicators(doc, roots)])], wrote: true },
    );
  },

  async update_styles(doc, call, deps) {
    const input = Array.isArray(call.args.updates)
      ? (call.args.updates as { nodeIds?: unknown; styles?: unknown }[])
      : [];
    if (!input.length) throw new ToolError("No updates provided");
    const updates: { nodeId: string; ignoredStyles?: string[] }[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    const done: string[] = [];
    for (const update of input) {
      // "shader" isn't CSS: it sets or clears the shader fill (the JSON get_computed_styles reports under "shader").
      const {
        shader: shaderInput,
        video: videoInput,
        scene3d: sceneInput,
        ...css
      } = (update.styles ?? {}) as StyleInput;
      // transform is CSS ("rotateY(30deg)"), or its fields as JSON ({"rotateY":30}), merged into what the layer has.
      // scene3d is a frame's camera as JSON ({"perspective":800,"mode":"preserve"}). @straye/doc transform.ts.
      let transformPatch: TransformPatch | undefined;
      if (typeof css.transform === "string" && css.transform.trim().startsWith("{")) {
        transformPatch = jsonPatch(css.transform, checkTransformPatch, '{"rotateX":20,"rotateY":-30,"depth":40}');
        delete css.transform;
      }
      const scenePatch =
        sceneInput === null || sceneInput === ""
          ? ({ perspective: null, perspectiveOrigin: null, mode: null } as ScenePatch)
          : sceneInput !== undefined
            ? jsonPatch(String(sceneInput), checkScenePatch, '{"perspective":800,"mode":"preserve"}')
            : undefined;
      // "video" isn't CSS either: it sets or clears the video fill (get_computed_styles reports it under "video").
      let video: VideoFill | null | undefined;
      if (videoInput === null || videoInput === "") video = null;
      else if (videoInput !== undefined) {
        try {
          video = normalizeVideoFill(typeof videoInput === "string" ? JSON.parse(videoInput) : videoInput);
        } catch (error) {
          throw new ToolError(
            `The video style must be a video fill as JSON, like {"src":"https://example.com/clip.mp4","fit":"cover","loop":true}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      let shader: ShaderFill | null | undefined;
      if (shaderInput === null || shaderInput === "") shader = null;
      else if (shaderInput !== undefined) {
        try {
          shader = normalizeShaderFill(typeof shaderInput === "string" ? JSON.parse(shaderInput) : shaderInput);
        } catch (error) {
          throw new ToolError(
            `The shader style must be a shader fill as JSON, like {"shader":"mesh-gradient","params":{"speed":1}}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      const styles = await prepareStyles(css, deps);
      for (const nodeId of strings(update.nodeIds)) {
        if (rootPage(nodeId)) {
          errors.push({ nodeId, error: "Cannot update styles on a page root node" });
          continue;
        }
        const node = doc.node(nodeId);
        if (!node) {
          errors.push({ nodeId, error: short(nodeId) });
          continue;
        }
        // Checked before anything is written, so a refused layer is left as it was.
        if (scenePatch && node.type !== "frame") {
          errors.push({ nodeId, error: "Only frames take scene3d: put the camera on the frame holding the layers." });
          continue;
        }
        const unplayed = doc.updateStyles(nodeId, styles);
        if (transformPatch) doc.setTransform([nodeId], transformPatch);
        if (scenePatch) doc.setScene3d([nodeId], scenePatch);
        if (shader !== undefined) {
          if (node.type === "text" && shader) {
            errors.push({ nodeId, error: "Text layers can't take a shader fill; put it on a frame behind the text." });
            continue;
          }
          doc.setShader([nodeId], shader);
        }
        if (video !== undefined) {
          if (video && node.type !== "frame" && node.type !== "rectangle") {
            errors.push({ nodeId, error: "Only frames and rectangles take a video fill." });
            continue;
          }
          doc.setVideo([nodeId], video);
        }
        const after = doc.requireNode(nodeId);
        const inert = inertStyles(after.styles, parentDisplay(doc, after), after.type === "text");
        // Inert styles are dropped, the stored ones included; only those the caller just set are reported.
        if (inert.length) doc.updateStyles(nodeId, Object.fromEntries(inert.map((prop) => [prop, null])));
        const ignored = [...inert.filter((prop) => prop in styles), ...unplayed];
        updates.push({ nodeId, ...(ignored.length ? { ignoredStyles: ignored } : {}) });
        done.push(nodeId);
      }
    }
    return ok(
      { updates, ...(errors.length ? { errors } : {}) },
      { touched: indicators(doc, done), wrote: done.length > 0 },
    );
  },

  async set_text_content(doc, call) {
    const input = Array.isArray(call.args.updates)
      ? (call.args.updates as { nodeId?: unknown; textContent?: unknown; runs?: unknown }[])
      : [];
    if (!input.length) throw new ToolError("No updates provided");
    const updates: { nodeId: string; textContent: string; runs?: number }[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    for (const update of input) {
      const nodeId = String(update.nodeId ?? "");
      const node = doc.node(nodeId);
      if (!node) {
        errors.push({ nodeId, error: short(nodeId) });
        continue;
      }
      if (node.type !== "text") {
        errors.push({ nodeId, error: `Node "${node.name}" is a ${component(node)}, not a Text node` });
        continue;
      }
      // The rich form: runs of words with their own styles and links (@straye/doc rich-text.ts). Plain text keeps
      // the formatting of words that stay and gives new words the first run's.
      let runs: TextRun[] | null = null;
      if (update.runs !== undefined) {
        try {
          runs = normalizeRuns(update.runs);
        } catch (error) {
          errors.push({ nodeId, error: error instanceof Error ? error.message : String(error) });
          continue;
        }
      }
      const next = runs ? runs.map((run) => run.text).join("") : String(update.textContent ?? "");
      const oldLabel = (node.text ?? "").replace(/\s+/g, " ").trim().slice(0, 50);
      if (runs) doc.setRichText(nodeId, runs);
      else doc.setText(nodeId, next);
      // A layer still named after its words follows the new words, as in the editor.
      if (!node.source && (node.name === "Text" || node.name === oldLabel)) doc.rename(nodeId, next);
      updates.push({ nodeId, textContent: next, ...(runs ? { runs: runs.length } : {}) });
    }
    return ok(
      { updates, ...(errors.length ? { errors } : {}) },
      {
        touched: indicators(
          doc,
          updates.map((update) => update.nodeId),
        ),
        wrote: updates.length > 0,
      },
    );
  },

  async rename_nodes(doc, call) {
    const input = Array.isArray(call.args.updates) ? (call.args.updates as { nodeId?: unknown; name?: unknown }[]) : [];
    if (!input.length) throw new ToolError("No updates provided");
    const updates: { nodeId: string; name: string }[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    for (const update of input) {
      const nodeId = String(update.nodeId ?? "");
      if (!doc.has(nodeId)) {
        errors.push({ nodeId, error: short(nodeId) });
        continue;
      }
      renameLayer(doc, nodeId, String(update.name ?? ""));
      updates.push({ nodeId, name: doc.node(nodeId)?.name ?? "" });
    }
    return ok(
      { updates, ...(errors.length ? { errors } : {}) },
      {
        touched: indicators(
          doc,
          updates.map((update) => update.nodeId),
        ),
        wrote: updates.length > 0,
      },
    );
  },

  async duplicate_nodes(doc, call) {
    const input = Array.isArray(call.args.nodes) ? (call.args.nodes as { id?: unknown; parentId?: unknown }[]) : [];
    if (!input.length) throw new ToolError("No node IDs provided");
    const items = input.map((item) => ({
      id: String(item.id ?? ""),
      parentId: typeof item.parentId === "string" ? item.parentId : undefined,
    }));
    for (const item of items) {
      if (rootPage(item.id)) throw new ToolError("Cannot duplicate a page root node");
      if (!doc.has(item.id)) throw new ToolError(short(item.id));
      if (isVirtualId(item.id))
        throw new ToolError(
          "Cannot duplicate a layer inside an instance: its layers come from the main component. Duplicate the instance, or detach_instance first.",
        );
      if (item.parentId && !rootPage(item.parentId)) {
        const parent = doc.node(item.parentId);
        if (!parent) throw new ToolError(`Target parent not found: ${item.parentId}`);
        if (parent.type !== "frame")
          throw new ToolError(`Target parent "${parent.name}" (${component(parent)}) cannot have children`);
      }
    }
    const duplicated: Record<string, unknown>[] = [];
    for (const item of items) {
      let copy: string;
      const targetPage = item.parentId ? rootPage(item.parentId) : null;
      if (targetPage) {
        const spec = doc.toSpec(item.id);
        const spot = doc.findEmptySpot(targetPage);
        spec.styles = { ...spec.styles, left: spot.left, top: spot.top };
        delete spec.styles.position;
        copy = doc.insertSpecs([spec], { parentId: null, pageId: targetPage })[0] as string;
      } else {
        copy = doc.duplicateNodes([item.id], item.parentId ? { parentId: item.parentId } : {}).ids[0] as string;
      }
      const from = doc.subtreeIds(item.id);
      const to = doc.subtreeIds(copy);
      const descendantIdMap: Record<string, string> = {};
      from.slice(1).forEach((original, i) => {
        const clone = to[i + 1];
        if (clone) descendantIdMap[original] = clone;
      });
      const node = doc.requireNode(copy);
      duplicated.push({
        sourceId: item.id,
        newId: copy,
        name: node.name,
        component: component(node),
        ...position(doc, copy),
        descendantIdMap,
      });
    }
    return ok(
      { duplicatedNodes: duplicated },
      {
        touched: indicators(
          doc,
          duplicated.map((entry) => entry.newId as string),
        ),
        wrote: true,
      },
    );
  },

  async move_nodes(doc, call) {
    const input = Array.isArray(call.args.moves) ? (call.args.moves as Record<string, unknown>[]) : [];
    const moves: { nodeId: string; parentId: string; index: number }[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    const affected = new Map<string, { parentId: string | null; pageId: string }>();
    const parentKey = (parentId: string | null, pageId: string) => parentId ?? rootId(pageId);
    for (const move of input) {
      const nodeId = String(move.nodeId ?? "");
      try {
        if (rootPage(nodeId)) throw new ToolError("Cannot move a page root node");
        const node = doc.node(nodeId);
        if (!node) throw new ToolError(short(nodeId));
        let placement: Placement;
        const sibling =
          typeof move.before === "string" ? move.before : typeof move.after === "string" ? move.after : null;
        if (sibling !== null) {
          if (sibling === nodeId) throw new ToolError("Sibling cannot be the moved node itself");
          if (rootPage(sibling)) throw new ToolError(`Sibling "${sibling}" has no parent (is it the root?)`);
          const other = doc.node(sibling);
          if (!other) throw new ToolError(`Sibling not found: ${sibling}`);
          const list = doc.childIds(other.parentId, other.pageId).filter((id) => id !== nodeId);
          const at = list.indexOf(sibling) + (typeof move.after === "string" ? 1 : 0);
          if (other.parentId && (other.parentId === nodeId || doc.isAncestor(nodeId, other.parentId)))
            throw new ToolError("Cannot move node under itself or one of its descendants");
          placement = { parentId: other.parentId, pageId: other.pageId, index: at };
        } else {
          const rawParent = String(move.parentId ?? "");
          const index = typeof move.index === "number" ? Math.max(0, Math.floor(move.index)) : undefined;
          const page = rawParent === "root" ? node.pageId : rootPage(rawParent);
          if (page) {
            if (!doc.page(page)) throw new ToolError(`Target parent not found: ${rawParent}`);
            placement = { parentId: null, pageId: page, index };
          } else {
            const parent = doc.node(rawParent);
            if (!parent) throw new ToolError(`Target parent not found: ${rawParent}`);
            if (parent.type !== "frame" && !parent.boolean)
              throw new ToolError(`Target parent "${parent.name}" (${component(parent)}) cannot have children`);
            if (rawParent === nodeId || doc.isAncestor(nodeId, rawParent))
              throw new ToolError("Cannot move node under itself or one of its descendants");
            placement = { parentId: rawParent, index };
          }
        }
        const fromKey = parentKey(node.parentId, node.pageId);
        const beforeOrder = doc.childIds(node.parentId, node.pageId).join(",");
        // A node leaving the page root keeps its place on screen only if it was placed; flex children just reorder.
        doc.moveNodes([nodeId], placement);
        const after = doc.requireNode(nodeId);
        const toKey = parentKey(after.parentId, after.pageId);
        const changed = fromKey !== toKey || beforeOrder !== doc.childIds(after.parentId, after.pageId).join(",");
        if (changed) {
          affected.set(fromKey, { parentId: node.parentId, pageId: node.pageId });
          affected.set(toKey, { parentId: after.parentId, pageId: after.pageId });
        }
        moves.push({ nodeId, parentId: toKey, index: doc.siblingIds(nodeId).indexOf(nodeId) });
      } catch (error) {
        errors.push({ nodeId, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const affectedParents = [...affected.entries()].map(([key, where]) => ({
      parentId: key,
      childIds: doc.childIds(where.parentId, where.pageId),
    }));
    return ok(
      {
        moves,
        ...(affectedParents.length ? { affectedParents } : {}),
        ...(errors.length ? { errors } : {}),
      },
      {
        touched: indicators(
          doc,
          moves.map((move) => move.nodeId),
        ),
        wrote: moves.length > 0,
      },
    );
  },

  async delete_nodes(doc, call) {
    const ids = strings(call.args.nodeIds);
    for (const id of ids) {
      if (rootPage(id)) throw new ToolError("Cannot delete a page root node");
      if (!doc.has(id)) throw new ToolError(short(id));
      if (isVirtualId(id))
        throw new ToolError(
          `Cannot delete "${doc.node(id)?.name}": it is a layer inside an instance, and its layers come from the main component. Hide it with set_instance_overrides ({ hidden: true }), delete it from the main, or detach_instance first.`,
        );
    }
    const touched = indicators(doc, ids).filter((board) => !ids.includes(board));
    doc.deleteNodes(ids);
    return ok({ deletedNodeIds: ids }, { touched, wrote: ids.length > 0 });
  },

  /**
   * Beyond the 35 core tools: boolean operations for agents. Makes a live boolean group of sibling layers (or
   * switches the operation of boolean groups), or flattens groups and shapes into one path.
   */
  async boolean_nodes(doc, call, deps) {
    const ids = strings(call.args.nodeIds);
    const operation = String(call.args.operation ?? "");
    if (!ids.length) throw new ToolError("No node IDs provided");
    if (operation !== "flatten" && !isBooleanOp(operation))
      throw new ToolError(`Unknown operation "${operation}". Use union, subtract, intersect, exclude or flatten.`);
    for (const id of ids) {
      if (rootPage(id)) throw new ToolError("Cannot combine a page root node");
      if (!doc.has(id)) throw new ToolError(short(id));
    }
    const name = typeof call.args.name === "string" && call.args.name.trim() ? call.args.name : undefined;
    // What would refuse the operation is checked before any text is outlined, so a refusal changes nothing.
    const pages = new Set(ids.map((id) => doc.node(id)?.pageId));
    if (pages.size > 1) throw new ToolError("Boolean layers need to be on the same page.");
    if (operation !== "flatten" && doc.roots(ids).length < 2 && !ids.every((id) => doc.node(id)?.boolean))
      throw new ToolError("A boolean needs at least two layers.");
    // Text is outlined first, from its fonts loaded here, as the editor does: its glyphs become a path in its place.
    const outlines = new Map<string, Awaited<ReturnType<NonNullable<RoomDeps["outlineText"]>>>>();
    for (const id of doc.roots(ids)) {
      if (doc.node(id)?.type !== "text") continue;
      if (!deps.outlineText) throw new ToolError(`"${doc.node(id)?.name}" is text, and text can't be outlined here.`);
      try {
        outlines.set(id, await deps.outlineText(doc, id));
      } catch (error) {
        throw new ToolError(error instanceof Error ? error.message : String(error));
      }
    }
    let made: string[] = [];
    try {
      doc.transact(() => {
        const operands = ids.map((id) => {
          const outline = outlines.get(id);
          if (!outline) return id;
          // Runs in several colours (@straye/doc rich-text.ts) keep them: a path per colour in one SVG.
          return outline.layers
            ? doc.replaceWithPaths(id, outline.layers, { place: outline.box })
            : doc.replaceWithPath(id, outline.d, { fill: outline.fill, place: outline.box });
        });
        // One text alone flattens to its outline.
        if (operation === "flatten" && operands.length === 1 && outlines.size === 1) made = operands;
        else if (operation === "flatten") made = doc.flattenNodes(operands);
        else if (operands.every((id) => doc.node(id)?.boolean)) {
          doc.setBooleanOp(operands, operation);
          made = operands;
        } else made = [doc.booleanNodes(operands, operation, { name })];
        if (name && operation === "flatten") for (const id of made) doc.rename(id, name);
      });
    } catch (error) {
      throw new ToolError(error instanceof Error ? error.message : String(error));
    }
    const nodes = made.map((id) => {
      const node = requireNode(doc, id);
      return {
        id,
        name: node.name,
        component: component(node),
        ...(node.boolean ? { booleanOperation: node.boolean.op, childIds: doc.childIds(id) } : {}),
        ...size(node),
        parentId: node.parentId ?? rootId(node.pageId),
      };
    });
    return ok({ nodes }, { touched: indicators(doc, made), wrote: true });
  },

  async finish_working_on_nodes(doc, call) {
    const ids = strings(call.args.nodeIds);
    const release = ids.length ? [...new Set(ids.map((id) => indicatorFor(doc, id) ?? id))] : ("all" as const);
    return { result: { content: [text("OK")] }, touched: [], release };
  },

  async get_screenshot(doc, call) {
    const id = String(call.args.nodeId ?? "");
    if (rootPage(id))
      throw new ToolError(
        "Cannot screenshot a page root node. Screenshot an artboard instead; use get_basic_info to list the artboards on the page.",
      );
    requireNode(doc, id);
    const scale = typeof call.args.scale === "number" && call.args.scale >= 2 ? 2 : 1;
    // A moment of the animations (ms): every one seeks there, rather than to its poster time.
    const time =
      typeof call.args.time === "number" && Number.isFinite(call.args.time) ? Math.max(0, call.args.time) : undefined;
    return {
      job: { kind: "screenshot", nodeId: id, scale, ...(time !== undefined ? { time } : {}) },
      touched: indicators(doc, [id]),
    };
  },

  async get_fill_image(doc, call) {
    const id = String(call.args.nodeId ?? "");
    const node = requireNode(doc, id);
    if (node.type === "svg")
      return {
        result: { content: [text(`Node "${id}" is an SVG, not an image fill. Use get_jsx to read the drawing.`)] },
        touched: [],
      };
    const url = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(node.styles.backgroundImage ?? "")?.[1];
    if (!url)
      return { result: { content: [text(`Node "${id}" exists but does not have an image fill.`)] }, touched: [] };
    return { job: { kind: "fill", nodeId: id, url }, touched: indicators(doc, [id]) };
  },

  async export(doc, call) {
    const nodes = call.args.nodes;
    const items: ExportItem[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    if (nodes === "nodes-with-exports-only") {
      const page = pageOf(doc, call, call.args.pageId);
      for (const top of doc.childIds(null, page)) {
        for (const id of doc.subtreeIds(top)) {
          const settings = exportSettings(doc, id);
          for (const setting of settings) items.push({ nodeId: id, name: doc.requireNode(id).name, ...setting });
        }
      }
      if (!items.length)
        throw new ToolError(
          "Nothing found to export. Add export settings to nodes first or ask the agent to export specific elements.",
        );
    } else if (nodes && typeof nodes === "object") {
      for (const [nodeId, overrides] of Object.entries(nodes as Record<string, unknown>)) {
        const node = doc.node(nodeId);
        if (!node) {
          errors.push({ nodeId, error: nodeNotFound(nodeId) });
          continue;
        }
        const video = call.args.type === "video";
        const list =
          Array.isArray(overrides) && overrides.length
            ? (overrides as { format?: string; scale?: string; durationSeconds?: number }[])
            : null;
        const settings: { format: string; scale: string; durationSeconds?: number }[] = list
          ? list.map((entry) => ({
              format: String(entry.format ?? (video ? "mp4" : "png")),
              scale: String(entry.scale ?? "1x"),
              ...(typeof entry.durationSeconds === "number" ? { durationSeconds: entry.durationSeconds } : {}),
            }))
          : video
            ? [{ format: "mp4", scale: "1x" }]
            : exportSettings(doc, nodeId).length
              ? exportSettings(doc, nodeId)
              : [{ format: "png", scale: "2x" }];
        for (const setting of settings) {
          if (setting.format === "svg") {
            if (node.type !== "svg" || !node.svg) {
              errors.push({ nodeId, error: "SVG export is not supported for this node, try a raster format instead." });
              continue;
            }
            items.push({ nodeId, name: node.name, ...setting, svg: node.svg });
            continue;
          }
          items.push({ nodeId, name: node.name, ...setting });
        }
      }
    } else throw new ToolError('Pass nodes: a record of node IDs to export, or "nodes-with-exports-only".');
    // Video exports take mp4, webm or gif; an image format asked for as a video (or the reverse) is a mistake to report.
    const isVideo = (format: string) => format === "mp4" || format === "webm" || format === "gif";
    for (const item of items.splice(0)) {
      if (call.args.type === "video" && !isVideo(item.format))
        errors.push({ nodeId: item.nodeId, error: `Video exports are mp4, webm or gif, not ${item.format}.` });
      else if (call.args.type !== "video" && isVideo(item.format))
        errors.push({ nodeId: item.nodeId, error: `Export ${item.format} with type "video".` });
      else if (isVideo(item.format)) {
        const pageId = doc.node(item.nodeId)?.pageId ?? "";
        items.push({ ...item, background: doc.page(pageId)?.background || "#F4F4F5" });
      } else items.push(item);
    }
    return {
      job: { kind: "export", items, errors },
      touched: indicators(
        doc,
        items.map((item) => item.nodeId),
      ),
    };
  },

  async export_combined_pdf(doc, call) {
    const ids = strings(call.args.nodeIds);
    for (const id of ids) requireNode(doc, id);
    const name = ids.length === 1 ? doc.requireNode(ids[0] as string).name : call.file.name;
    return { job: { kind: "pdf", nodeIds: ids, name }, touched: indicators(doc, ids) };
  },
};

/** A node's saved export settings, when the editor has stored some on it (the `exports` field). */
function exportSettings(doc: CanvasDoc, id: string): { format: string; scale: string }[] {
  const raw = doc.nodesMap.get(id)?.get("exports");
  const list =
    raw && typeof (raw as { toJSON?: () => unknown }).toJSON === "function"
      ? (raw as { toJSON: () => unknown }).toJSON()
      : raw;
  if (!Array.isArray(list)) return [];
  return list
    .filter((entry): entry is { format: string; scale?: unknown } => !!entry && typeof entry.format === "string")
    .map((entry) => ({
      format: entry.format,
      scale: typeof entry.scale === "string" ? entry.scale : typeof entry.scale === "number" ? `${entry.scale}x` : "1x",
    }));
}

function matchFilter(
  styles: Record<string, string>,
  filter: { styleName?: string; styleValue?: string },
  tokens: Record<string, string>,
): Record<string, string> | null {
  const query = filter.styleValue?.trim();
  const tokenQuery = query ? /^(?:var\(\s*)?(--[\w-]+|--[\w*-]+)\s*\)?$/.exec(query)?.[1] : undefined;
  for (const [prop, value] of Object.entries(styles)) {
    if (filter.styleName && !propMatches(filter.styleName, prop)) continue;
    if (!query) return { styleName: prop, styleValue: value };
    if (tokenQuery) {
      const test = glob(tokenQuery);
      const ref = Array.from(value.matchAll(/var\(\s*(--[\w-]+)/g), (m) => m[1] as string).find((name) => test(name));
      if (ref) return { styleName: prop, styleValue: `var(${ref})` };
      continue;
    }
    if (parseColor(query)) {
      const literal = colorFragments(value).find((fragment) => sameColor(fragment, query));
      if (literal) return { styleName: prop, styleValue: literal };
      const ref = Array.from(value.matchAll(/var\(\s*(--[\w-]+)/g), (m) => m[1] as string).find((name) => {
        const resolved = tokens[name];
        return resolved !== undefined && sameColor(resolved, query);
      });
      if (ref) return { styleName: prop, styleValue: `var(${ref})` };
      continue;
    }
    if (glob(query)(value)) return { styleName: prop, styleValue: value };
  }
  return null;
}

// ---- Components (beyond the 35 core tools; @straye/doc components.ts) ----

/** A component's name, description and where it lives, for results. */
function mainSummary(doc: CanvasDoc, ref: string) {
  return listComponents(doc).find((info) => info.ref === ref) ?? null;
}

/** write_html can't change an instance's layers: they are the main's. The message says what to do instead. */
function instanceRefusal(doc: CanvasDoc, node: NodeData, action: "write into" | "replace") {
  if (action === "replace" && node.instance && !node.source) return;
  // A slot takes the instance's own layers.
  if (action === "write into" && node.source && node.slot && !node.instance) return;
  const owner = node.instance && !node.source ? node : node.source ? doc.node(node.source.instanceId) : null;
  if (!owner?.instance) return;
  const main = mainSummary(doc, owner.instance.componentId);
  const what = node.source ? "a layer inside an instance" : "an instance";
  const of = main ? `"${main.name}"` : "a missing component";
  const where = main?.library ? ` from the library ${doc.librariesMap.get(main.library)?.name ?? main.library}` : "";
  const mainId = main && !main.library ? ` (${main.id})` : "";
  throw new ToolError(
    `Cannot ${action} "${node.name}": it is ${what} of ${of}${where}, and its layers come from its main component${mainId}. Edit the main with write_html to change every instance, use set_instance_overrides to change this one, or detach_instance first.`,
  );
}

/** A layer of an instance by its id inside the instance ("<instanceId>;<layer>") or by the main's layer id. */
function layerOf(doc: CanvasDoc, instanceId: string, nodeId: string): string {
  const inside = nodeId === instanceId || nodeId.startsWith(`${instanceId}${PATH_SEP}`);
  const id = inside ? nodeId : `${instanceId}${PATH_SEP}${nodeId}`;
  if (!doc.has(id))
    throw new ToolError(
      `Layer not found in instance ${instanceId}: ${nodeId}. Use get_tree_summary on the instance to list its layers.`,
    );
  return id;
}

function findInDoc(doc: CanvasDoc, info: ComponentInfo): NodeData | null {
  // A main on another page is read from the shell's index of mains.
  if (!info.library) return doc.rawNode(info.id) ?? doc.shell?.main(info.id)?.scope.node(info.id) ?? null;
  return doc.librariesMap.get(info.library)?.nodes.find((node) => node.id === info.id) ?? null;
}

function componentEntry(doc: CanvasDoc, info: ComponentInfo) {
  const def = findInDoc(doc, info)?.component;
  const variants = variantInfo(doc, info.ref);
  const copy = info.library ? doc.librariesMap.get(info.library) : null;
  return {
    componentId: info.ref,
    name: info.name,
    ...(info.description ? { description: info.description } : {}),
    ...(copy
      ? { library: { fileId: copy.fileId, name: copy.name, version: copy.version } }
      : { pageId: info.pageId, instanceCount: instanceCount(doc, info.ref) }),
    ...(info.setName ? { componentSet: info.setName, variant: info.variant ?? {} } : {}),
    ...(variants ? { variantProperties: variants.properties } : {}),
    properties: (def?.properties ?? []).map((prop) => ({ name: prop.name, type: prop.type, layerIds: prop.targets })),
    slots: slotsOf(doc, info),
  };
}

/** A component's slots: frames instances can fill, by the id write_html and create_instance take inside one. */
function slotsOf(doc: CanvasDoc, info: ComponentInfo): { id: string; name: string }[] {
  const nodes = info.library ? (doc.librariesMap.get(info.library)?.nodes ?? []) : null;
  const byParent = new Map<string, NodeData[]>();
  for (const node of nodes ?? [])
    if (node.parentId) byParent.set(node.parentId, [...(byParent.get(node.parentId) ?? []), node]);
  // A main on another page: its layers come from the shell's index of mains.
  const elsewhere = !nodes && !doc.rawNode(info.id) ? (doc.shell?.main(info.id)?.scope ?? null) : null;
  const children = (id: string) =>
    nodes
      ? (byParent.get(id) ?? [])
      : elsewhere
        ? elsewhere.children(id).map((child) => elsewhere.node(child) as NodeData)
        : doc.rawChildIds(id).map((child) => doc.rawNode(child) as NodeData);
  const out: { id: string; name: string }[] = [];
  const walk = (id: string) => {
    for (const child of children(id)) {
      if (!child || child.instance || child.slotOf !== undefined) continue;
      if (child.slot) out.push({ id: child.id, name: child.slot.name });
      walk(child.id);
    }
  };
  walk(info.id);
  return out;
}

function instanceEntry(doc: CanvasDoc, id: string) {
  const node = doc.requireNode(id);
  return {
    id,
    name: node.name,
    component: component(node),
    componentId: node.instance?.componentId ?? null,
    ...size(node),
    ...position(doc, id),
    parentId: node.parentId ?? rootId(node.pageId),
    childIds: doc.childIds(id).slice(0, 100),
  };
}

const componentTools: Record<string, Handler> = {
  async list_components(doc, call) {
    const all = listComponents(doc, { libraries: call.args.includeLibraries !== false });
    const query = typeof call.args.query === "string" ? call.args.query.trim().toLowerCase() : "";
    const matched = query
      ? all.filter((info) => `${info.name} ${info.description}`.toLowerCase().includes(query))
      : all;
    const listed = cap(matched, 200, "components");
    return ok({
      components: listed.items.map((info) => componentEntry(doc, info)),
      count: matched.length,
      libraries: libraries(doc).map((copy) => ({ fileId: copy.fileId, name: copy.name, version: copy.version })),
      ...(listed.truncated ? { truncated: true, truncatedMessage: listed.truncatedMessage } : {}),
    });
  },

  async create_component(doc, call) {
    const ids = strings(call.args.nodeIds);
    if (!ids.length) throw new ToolError("Pass nodeIds: the layers to make a component from.");
    for (const id of ids) {
      if (rootPage(id)) throw new ToolError("Cannot make a page root node a component");
      if (!doc.has(id)) throw new ToolError(short(id));
    }
    const name = typeof call.args.name === "string" ? call.args.name : undefined;
    const description = typeof call.args.description === "string" ? call.args.description : undefined;
    const id = createComponent(doc, ids, { ...(name ? { name } : {}), ...(description ? { description } : {}) });
    const node = doc.requireNode(id);
    return ok(
      {
        componentId: id,
        name: node.name,
        component: "Component",
        wrapped: !ids.includes(id),
        ...size(node),
        ...position(doc, id),
      },
      { touched: indicators(doc, [id]), wrote: true },
    );
  },

  async create_instance(doc, call) {
    const ref = String(call.args.componentId ?? "");
    if (!mainSummary(doc, ref))
      throw new ToolError(`Component not found: "${ref}". Use list_components to find component IDs.`);
    const target = String(call.args.parentId ?? "");
    const page = target ? rootPage(target) : pageOf(doc, call, undefined);
    let placement: Placement;
    if (page) {
      if (!doc.page(page)) throw new ToolError(short(target));
      placement = { parentId: null, pageId: page };
    } else {
      const parent = doc.node(target);
      if (!parent) throw new ToolError(`Target parent not found: ${target}`);
      instanceRefusal(doc, parent, "write into");
      if (parent.type !== "frame")
        throw new ToolError(`Target parent "${parent.name}" (${component(parent)}) cannot have children`);
      placement = {
        parentId: target,
        ...(typeof call.args.index === "number" ? { index: Math.max(0, Math.floor(call.args.index)) } : {}),
      };
    }
    const at = {
      ...(typeof call.args.x === "number" ? { left: call.args.x } : {}),
      ...(typeof call.args.y === "number" ? { top: call.args.y } : {}),
    };
    const id =
      call.args.detached === true
        ? insertDetached(doc, ref, placement, at)
        : createInstance(doc, ref, placement, {
            ...at,
            ...(typeof call.args.name === "string" ? { name: call.args.name } : {}),
          });
    return ok(instanceEntry(doc, id), { touched: indicators(doc, [id]), wrote: true });
  },

  async set_instance_overrides(doc, call) {
    const instanceId = String(call.args.instanceId ?? "");
    const node = doc.node(instanceId);
    if (!node) throw new ToolError(short(instanceId));
    if (!node.instance) throw new ToolError(`Node "${node.name}" (${component(node)}) is not an instance`);
    const applied: string[] = [];
    if (call.args.reset === true) {
      resetOverrides(doc, instanceId);
      applied.push("reset");
    }
    const variant = (call.args.variant ?? {}) as Record<string, unknown>;
    for (const [prop, value] of Object.entries(variant)) {
      setVariant(doc, instanceId, prop, String(value));
      applied.push(`variant.${prop}`);
    }
    const properties = (call.args.properties ?? {}) as Record<string, unknown>;
    for (const [prop, value] of Object.entries(properties)) {
      if (typeof value !== "string" && typeof value !== "boolean")
        throw new ToolError(`Property "${prop}" takes a string or a boolean`);
      setInstanceProperty(doc, instanceId, prop, value);
      applied.push(`properties.${prop}`);
    }
    const overrides = Array.isArray(call.args.overrides) ? (call.args.overrides as Record<string, unknown>[]) : [];
    for (const entry of overrides) {
      const layer = layerOf(doc, instanceId, String(entry.nodeId ?? instanceId));
      if (entry.reset === true) resetOverrides(doc, layer);
      if (typeof entry.text === "string") doc.setText(layer, entry.text);
      if (typeof entry.hidden === "boolean") doc.setHidden([layer], entry.hidden);
      if (typeof entry.name === "string") doc.rename(layer, entry.name);
      if (entry.styles && typeof entry.styles === "object") doc.updateStyles(layer, entry.styles as StyleInput);
      if (typeof entry.swapComponentId === "string") {
        if (!mainSummary(doc, entry.swapComponentId))
          throw new ToolError(
            `Component not found: "${entry.swapComponentId}". Use list_components to find component IDs.`,
          );
        swapInstance(doc, layer, entry.swapComponentId);
      }
      applied.push(layer);
    }
    if (!applied.length) throw new ToolError("Nothing to change: pass overrides, properties, variant or reset.");
    const owner = isVirtualId(instanceId) ? (instanceId.split(PATH_SEP)[0] as string) : instanceId;
    return ok(
      {
        instanceId,
        componentId: doc.node(instanceId)?.instance?.componentId ?? null,
        applied,
        overrides: doc.rawNode(owner)?.instance?.overrides ?? {},
      },
      { touched: indicators(doc, [instanceId]), wrote: true },
    );
  },

  async set_slots(doc, call) {
    const input = Array.isArray(call.args.updates)
      ? (call.args.updates as { nodeId?: unknown; isSlot?: unknown; name?: unknown }[])
      : [];
    if (!input.length) throw new ToolError("No updates provided");
    const updates: { nodeId: string; slot: { name: string } | null }[] = [];
    for (const update of input) {
      const nodeId = String(update.nodeId ?? "");
      if (!doc.has(nodeId)) throw new ToolError(short(nodeId));
      setSlot(
        doc,
        [nodeId],
        update.isSlot === false ? null : typeof update.name === "string" ? { name: update.name } : {},
      );
      updates.push({ nodeId, slot: doc.rawNode(nodeId)?.slot ?? null });
    }
    return ok(
      { updates },
      {
        touched: indicators(
          doc,
          updates.map((update) => update.nodeId),
        ),
        wrote: true,
      },
    );
  },

  async detach_instance(doc, call) {
    const ids = strings(call.args.nodeIds);
    if (!ids.length) throw new ToolError("Pass nodeIds: the instances to detach.");
    const detached: { nodeId: string; childIds: string[] }[] = [];
    const errors: { nodeId: string; error: string }[] = [];
    for (const id of ids) {
      const node = doc.node(id);
      if (!node) errors.push({ nodeId: id, error: short(id) });
      else if (!node.instance)
        errors.push({ nodeId: id, error: `Node "${node.name}" (${component(node)}) is not an instance` });
      else if (isVirtualId(id))
        errors.push({ nodeId: id, error: "This instance is inside another instance: detach the outer one first" });
      else {
        doc.detach(id);
        detached.push({ nodeId: id, childIds: doc.childIds(id) });
      }
    }
    return ok(
      { detached, ...(errors.length ? { errors } : {}) },
      {
        touched: indicators(
          doc,
          detached.map((entry) => entry.nodeId),
        ),
        wrote: detached.length > 0,
      },
    );
  },
};

// Prototyping (prototype-tools.ts) and breakpoints (breakpoint-tools.ts), also beyond the 35 core tools.
Object.assign(handlers, componentTools, prototypeTools, breakpointTools);

// The icon library's insert_icon (icon-tools.ts has its definition and search_icons).
const iconTools: Record<string, Handler> = {
  async insert_icon(doc, call) {
    const hit = await resolveIcon(call.args);
    const target = String(call.args.parentId ?? "");
    const page = target ? rootPage(target) : pageOf(doc, call, undefined);
    const x = typeof call.args.x === "number" ? call.args.x : undefined;
    const y = typeof call.args.y === "number" ? call.args.y : undefined;
    const placed: StyleInput = {};
    let placement: Placement;
    if (page) {
      if (!doc.page(page)) throw new ToolError(short(target));
      placement = { parentId: null, pageId: page };
      const spot = x === undefined || y === undefined ? doc.findEmptySpot(page) : null;
      placed.left = x ?? spot?.left ?? 0;
      placed.top = y ?? spot?.top ?? 0;
    } else {
      const parent = doc.node(target);
      if (!parent) throw new ToolError(`Target parent not found: ${target}`);
      instanceRefusal(doc, parent, "write into");
      if (parent.type !== "frame")
        throw new ToolError(`Target parent "${parent.name}" (${component(parent)}) cannot have children`);
      placement = {
        parentId: target,
        ...(typeof call.args.index === "number" ? { index: Math.max(0, Math.floor(call.args.index)) } : {}),
      };
      const flows = /flex|grid/.test(parent.styles.display ?? "");
      if (!flows || x !== undefined || y !== undefined)
        Object.assign(placed, { position: "absolute", left: x ?? 0, top: y ?? 0 });
    }
    const spec = iconSpec({
      ...hit,
      ...(typeof call.args.size === "number" ? { size: call.args.size } : {}),
      ...(typeof call.args.strokeWidth === "number" ? { strokeWidth: call.args.strokeWidth } : {}),
      ...(typeof call.args.color === "string" && call.args.color.trim() ? { color: call.args.color.trim() } : {}),
    });
    if (typeof call.args.layerName === "string" && call.args.layerName.trim()) spec.name = call.args.layerName.trim();
    spec.styles = { ...spec.styles, ...placed };
    const id = doc.createNode(spec, placement);
    const node = doc.requireNode(id);
    return ok(
      {
        id,
        name: node.name,
        component: component(node),
        icon: { set: hit.set, name: hit.name, reactComponent: hit.component },
        ...size(node),
        ...position(doc, id),
        parentId: node.parentId ?? rootId(node.pageId),
      },
      { touched: indicators(doc, [id]), wrote: true },
    );
  },
};

Object.assign(handlers, iconTools);

// SEO, semantic HTML and accessibility (seo-tools.ts), also beyond the 35 core tools.
Object.assign(handlers, seoTools);

// Shared keyframes and layers' animations (animation-tools.ts).
Object.assign(handlers, animationTools);

// Rive embeds (embed-tools.ts).
Object.assign(handlers, embedTools);

/**
 * The most layers one page's doc may hold before tools that add layers are refused. A doc costs about 5 KB a layer
 * in memory, and every server operation on a page loads it whole (convex/docOps.ts) in a Node action with limited
 * memory, as browsers do. 12,000 (about 60 MB) leaves room for one large duplicate on top.
 */
export const ROOM_LAYER_LIMIT = 12_000;

/** Tools that add layers to the room they run in. Moves and duplicates from another page check on arrival. */
export const GROWING_TOOLS = new Set([
  "write_html",
  "duplicate_nodes",
  "create_artboard",
  "create_breakpoint",
  "create_instance",
  "create_component",
  "detach_instance",
  "insert_icon",
  "boolean_nodes",
]);

/** Why this room takes no more layers, or null while it has room. */
export function roomFull(doc: { nodesMap: { size: number }; pageId: string | null }): string | null {
  const layers = doc.nodesMap.size;
  if (layers < ROOM_LAYER_LIMIT) return null;
  const what = doc.pageId ? "page" : "file";
  return `This ${what} holds ${layers.toLocaleString("en-GB")} layers, the most one ${what} can hold (${ROOM_LAYER_LIMIT.toLocaleString("en-GB")}) before it runs out of memory. Put new work on another page (create_page), or delete layers this ${what} no longer needs first.`;
}

/**
 * Runs one room tool. Errors come back as isError results after the file header, like any other result. The
 * header hashes the tokens after the tool runs, so create_tokens and set_tokens report the hash of the tokens they
 * left: an agent that compares hashes to spot someone else's edits must not take its own for one.
 */
export async function runRoomTool(doc: CanvasDoc, call: RoomCall, deps: RoomDeps = {}): Promise<RoomOutcome> {
  const handler = handlers[call.tool];
  const header = () => fileHeader(call.file, tokensHash(doc.tokens()));
  if (!handler)
    return { header: header(), result: { content: [text(`Unknown tool: ${call.tool}`)], isError: true }, touched: [] };
  const full = GROWING_TOOLS.has(call.tool) ? roomFull(doc) : null;
  if (full) return { header: header(), result: { content: [text(full)], isError: true }, touched: [] };
  try {
    const outcome = await handler(doc, call, deps);
    return { header: header(), ...outcome };
  } catch (error) {
    if (error instanceof ToolError || error instanceof Refusal)
      return { header: header(), result: { content: [text(error.message)], isError: true }, touched: [] };
    throw error;
  }
}

export const ROOM_TOOLS = new Set(Object.keys(handlers));
