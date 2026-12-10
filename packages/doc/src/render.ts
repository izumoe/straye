import { MOTION_RULES, withAnimationStyles } from "./animation";
import { camelToKebab, splitTopLevel } from "./css";
import type { CanvasDoc } from "./doc";
import { embedLayerStyle, embedPosterTime } from "./embed";
import { mediaStack, splitsFills } from "./fills";
import { escapeAttr, escapeStyleText } from "./html";
import { nodeRuns } from "./rich-text";
import { runsCanvasHtml } from "./rich-text-code";
import { shaderDraw } from "./shader";
import { sanitizeSvg } from "./svg-sanitize";
import { preserves3d, withTransformCss } from "./transform";
import type { NodeData, Styles, ThemeMode } from "./types";
import { playableClip, videoLayerStyle } from "./video";

// How a node renders as DOM, shared by the editor's canvas (src/editor/canvas/node-view.tsx) and the server's render
// page, which Browser Rendering screenshots for the MCP tools. One set of rules, so a screenshot or an export
// shows exactly what the canvas does.

/** The inline style a node renders with. Top-level nodes sit at their place on the canvas. */
export function renderStyle(node: NodeData): Styles {
  // Fills stacked above a shader or video draw on its overlay (fills.ts); the node keeps the ones under them all.
  // Its transform and camera compile in (transform.ts); a frame keeping nested layers 3D drops what would flatten it.
  // Its animations compile to the animation longhands, gated by trigger (animation.ts).
  const own = withAnimationStyles(
    withTransformCss(node, splitsFills(node) ? mediaStack(node).below : node.styles),
    node.animation,
    true,
  );
  const style: Styles = { boxSizing: "border-box", ...own };
  if (node.parentId === null) {
    style.position = "absolute";
    style.left ??= "0";
    style.top ??= "0";
    // A top-level node has no parent to wrap against: a text box with no width, or anything hugging its content
    // (Fit), is as wide as its content. Left to fit-content, it would shrink to fit the world, which has no width,
    // and wrap its text at every word.
    if ((node.type === "text" && !node.styles.width) || node.styles.width === "fit-content")
      style.width = "max-content";
  } else if (node.type !== "text" && !style.position) {
    // Frames are the containing block for their placed children.
    style.position = "relative";
  }
  if (node.type === "text") {
    style.whiteSpace ??= "pre-wrap";
    style.overflowWrap ??= "break-word";
    if (node.styles.position === "absolute" && !node.styles.width) style.width = "max-content";
  }
  // A shader fill draws on a layer at z-index -1 (SHADER_LAYER_STYLE): isolated, the node keeps it above its own
  // background and below its children.
  // A video fill and an embed draw on the same kind of layer (video.ts, embed.ts).
  // Not on a frame keeping nested layers 3D: isolation would flatten them, and it draws no fills (transform.ts).
  if ((node.shader || node.video || node.embed) && node.type !== "text" && !preserves3d(node))
    style.isolation = "isolate";
  if (node.hidden) style.display = "none";
  return style;
}

/** The canvas a shader fill draws on: the node's padding box, under its children, rounded with it. */
export const SHADER_LAYER_STYLE: Styles = {
  position: "absolute",
  inset: "0",
  width: "100%",
  height: "100%",
  zIndex: "-1",
  borderRadius: "inherit",
  pointerEvents: "none",
  display: "block",
};

/** var(--token) references replaced by the tokens' values (tokens may point at other tokens). */
export function resolveTokenRefs(value: string, tokens: Record<string, string>): string {
  let current = value;
  for (let depth = 0; depth < 6 && current.includes("var("); depth++) {
    const next = current.replace(
      /var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g,
      (whole, name: string, fallback?: string) => tokens[name] ?? fallback?.trim() ?? whole,
    );
    if (next === current) break;
    current = next;
  }
  return current;
}

/** The first picture among a node's fills, which image-filter shaders draw. */
export function fillImageUrl(styles: Styles): string | undefined {
  return /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(styles.backgroundImage ?? styles.background ?? "")?.[1];
}

/** A shader-filled node's fills, split around the shader: the node's own and the shader's overlay (null when none). */
export function shaderFillSplit(node: NodeData): { below: Styles; above: Styles | null } {
  const stack = mediaStack(node);
  return { below: stack.below, above: stack.layers.find((layer) => layer.kind === "shader")?.overlay ?? null };
}

/** The overlay over a shader or video layer: the fills stacked above it, on the same box. */
export function shaderOverlayStyle(above: Styles): Styles {
  return { ...SHADER_LAYER_STYLE, ...above };
}

/**
 * A node's shader and video layers bottom first, each followed by the overlay of the fills stacked over it (fills.ts),
 * so the DOM order is the stack order: later layers paint over earlier ones at the same z-index.
 */
function fillLayersMarkup(node: NodeData, tokens: Record<string, string>): string {
  return mediaStack(node)
    .layers.map(({ kind, overlay }) => {
      const layer = kind === "shader" ? shaderLayerMarkup(node, tokens) : videoLayerMarkup(node);
      const over = overlay
        ? `<div data-${kind}-overlay style="${escapeAttr(inline(shaderOverlayStyle(overlay)))}"></div>`
        : "";
      return layer + over;
    })
    .join("");
}

function shaderLayerMarkup(node: NodeData, tokens: Record<string, string>): string {
  if (!node.shader || node.type === "text") return "";
  const draw = shaderDraw(node.shader, (css) => resolveTokenRefs(css, tokens), fillImageUrl(node.styles));
  if (!draw) return "";
  return `<canvas data-shader-layer data-shader="${escapeAttr(JSON.stringify(draw))}" style="${escapeAttr(inline(SHADER_LAYER_STYLE))}"></canvas>`;
}

/**
 * A video fill on the render page (MCP screenshots and exports, server thumbnails): the poster, a still that always
 * draws, or the clip held at its export frame when there is no poster. The canvas plays it instead (VideoLayer).
 */
function videoLayerMarkup(node: NodeData): string {
  if (!node.video || node.type === "text") return "";
  const video = node.video;
  const style = escapeAttr(inline(videoLayerStyle(video)));
  // A clip headless Chromium can play, with how it plays, for MCP video exports to step through
  // (src/lib/server/mcp/video.ts); stills keep the poster.
  const playable = playableClip(video);
  const clip = playable
    ? ` data-video-clip="${escapeAttr(JSON.stringify({ src: playable, start: video.start, speed: video.speed, loop: video.loop, duration: video.duration ?? null }))}"`
    : "";
  if (video.poster) return `<img data-video-layer${clip} alt="" src="${escapeAttr(video.poster)}" style="${style}">`;
  const at = video.frame ?? video.start;
  return `<video data-video-layer${clip} muted playsinline preload="auto" src="${escapeAttr(`${playable ?? video.src}#t=${at}`)}" style="${style}"></video>`;
}

/**
 * An embed on the render page: a canvas carrying the embed (data-rive, with its poster time), which the server draws
 * by putting the pinned runtime in the page (src/lib/server/mcp/embeds.ts). The canvas plays it instead (RiveLayer).
 */
export function embedLayerMarkup(node: NodeData): string {
  if (!node.embed || node.type === "text") return "";
  const data = { ...node.embed, posterTime: embedPosterTime(node.embed) };
  return `<canvas data-embed-layer data-${node.embed.kind}="${escapeAttr(JSON.stringify(data))}" style="${escapeAttr(inline(embedLayerStyle()))}"></canvas>`;
}

export { sanitizeSvg };

/** The canvas world's base type and colour, which nodes inherit (src/editor/canvas/canvas.tsx). */
export const WORLD_STYLE: Styles = {
  fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
  fontSize: "16px",
  lineHeight: "normal",
  letterSpacing: "normal",
  color: "#000000",
};

const inline = (styles: Styles) =>
  Object.entries(styles)
    .map(([prop, value]) => `${prop.startsWith("--") ? prop : camelToKebab(prop)}: ${value}`)
    .join("; ");

/** A font-family list with `fallback` families after the first, so glyphs the first lacks come from them. */
export function withFallback(family: string, fallback: string[]): string {
  if (!fallback.length) return family;
  const quoted = fallback.map((name) => `"${name}"`).join(", ");
  const [first, ...rest] = splitTopLevel(family, ",");
  return [first?.trim(), quoted, ...rest.map((part) => part.trim())].filter(Boolean).join(", ");
}

function nodeMarkup(
  doc: CanvasDoc,
  id: string,
  overrides: Record<string, Styles>,
  fallback: string[] = [],
  tokens: Record<string, string> = {},
): string {
  const node = doc.node(id);
  if (!node) return "";
  const scoped = node.themeMode ? doc.tokenDeclarations(node.themeMode) : null;
  const activeTokens = scoped ?? tokens;
  const style = { ...renderStyle(node), ...(scoped ?? {}), ...(overrides[id] ?? {}) };
  if (style.fontFamily && fallback.length) style.fontFamily = withFallback(style.fontFamily, fallback);
  const attrs = `data-node-id="${escapeAttr(id)}" style="${escapeAttr(inline(style))}"`;
  if (node.type === "svg") return `<div class="straye-svg" ${attrs}>${sanitizeSvg(node.svg ?? "")}</div>`;
  if (node.type === "text") {
    // Runs draw as spans in their own type (rich-text.ts); empty text keeps its line with a zero-width space.
    const body = node.text ? runsCanvasHtml(nodeRuns(node), (family) => withFallback(family, fallback)) : "​";
    return `<div ${attrs}>${body}</div>`;
  }
  return `<div ${attrs}>${preserves3d(node) ? "" : fillLayersMarkup(node, activeTokens) + embedLayerMarkup(node)}${doc
    .childIds(id)
    .map((child) => nodeMarkup(doc, child, overrides, fallback, activeTokens))
    .join("")}</div>`;
}

/**
 * One subtree's markup, drawn in place at 0,0 (thumbnails, like the Assets tab's). `root` styles its top node on
 * top of that, like the width a breakpoint preview draws it at. `tokens` resolve token colours in shader fills.
 */
export function renderNodeMarkup(
  doc: CanvasDoc,
  id: string,
  root: Styles = {},
  tokens: Record<string, string> = {},
): string {
  return nodeMarkup(doc, id, { [id]: { position: "relative", left: "0", top: "0", ...root } }, [], tokens);
}

/** Every font family a set of subtrees asks for, first names only ("Geist" from "Geist, sans-serif"). */
export function fontFamilies(doc: CanvasDoc, ids: string[], mode: ThemeMode = "light"): string[] {
  const tokens = doc.tokenDeclarations(mode);
  const families = new Set<string>();
  const add = (value: string | undefined) => {
    if (!value) return;
    const resolved = value.replace(/var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)/g, (_, name: string) => tokens[name] ?? "");
    const first = resolved
      .split(",")[0]
      ?.trim()
      .replace(/^["']|["']$/g, "");
    if (first && !/^(inherit|initial|unset|system-ui|sans-serif|serif|monospace|ui-[\w-]+)$/i.test(first))
      families.add(first);
  };
  for (const id of ids)
    for (const nodeId of doc.subtreeIds(id)) {
      const node = doc.node(nodeId);
      add(node?.styles.fontFamily);
      // A run in a family of its own needs that family loaded too.
      for (const run of node?.runs ?? []) add(run.styles?.fontFamily);
    }
  return [...families];
}

/**
 * The canvas's motion stylesheet: the trigger and pause rules, then every shared keyframes rule and the presets
 * (animation.ts, keyframes.ts). The editor puts it in one <style data-straye-keyframes>, and so does the render page.
 */
export function keyframesStylesheet(doc: CanvasDoc): string {
  return `${MOTION_RULES}\n${doc.keyframesCss()}`.replace(/<\//g, "<\\/");
}

/**
 * A standalone HTML page that draws top-level nodes the way the canvas does: tokens as CSS variables, the world's
 * base type, Google Fonts for the families used, and each node at the top left of the page unless `keepPlace`.
 * `origin` makes relative URLs load from the app (uploads have absolute URLs already).
 */
export function renderDocumentHtml(
  doc: CanvasDoc,
  topIds: string[],
  options: {
    mode?: ThemeMode;
    origin?: string;
    keepPlace?: boolean;
    background?: string;
    /** The stylesheet URL for a font family, or null for one every browser has (or `fontFaces` defines). */
    fontUrl?: (family: string) => string | null;
    /** @font-face rules for fonts that come from no stylesheet, like a team's uploads. */
    fontFaces?: string;
    /**
     * Families tried after each node's own font for glyphs it lacks (symbols like ▲, ✓ or →), loaded like the
     * others. Without them a server browser falls back to whatever its system has, often a serif.
     */
    fallbackFamilies?: string[];
  } = {},
): string {
  const mode = options.mode ?? "light";
  const overrides: Record<string, Styles> = {};
  if (!options.keepPlace) for (const id of topIds) overrides[id] = { left: "0px", top: "0px" };
  const tokens = Object.entries(doc.tokenDeclarations(mode))
    .map(([name, value]) => `${name}: ${value};`)
    .join(" ");
  const fontUrl =
    options.fontUrl ??
    ((family: string) => `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}`);
  const fallback = options.fallbackFamilies ?? [];
  const fonts = ["Inter", ...fontFamilies(doc, topIds, mode), ...fallback]
    .map((family) => fontUrl(family))
    .filter((url): url is string => !!url)
    .map((url) => `<link rel="stylesheet" href="${escapeAttr(url.replace(/&display=\w+/, "&display=block"))}">`)
    .join("");
  const base = options.origin ? `<base href="${escapeAttr(options.origin.replace(/\/?$/, "/"))}">` : "";
  const declarations = doc.tokenDeclarations(mode);
  const body = topIds.map((id) => nodeMarkup(doc, id, overrides, fallback, declarations)).join("");
  const world = { ...WORLD_STYLE, fontFamily: withFallback(WORLD_STYLE.fontFamily as string, fallback) };
  return `<!doctype html><html><head><meta charset="utf-8">${base}${fonts}<style>
${(options.fontFaces ?? "").replace(/<\//g, "<\\/")}
html, body { margin: 0; padding: 0; background: ${escapeStyleText(options.background ?? "transparent")}; }
#world, .world { position: relative; ${escapeStyleText(inline(world))}; ${escapeStyleText(tokens)} }
.straye-svg > svg { display: block; width: 100%; height: 100%; }
</style><style data-straye-keyframes>
${keyframesStylesheet(doc)}
</style></head><body><div id="world">${body}</div></body></html>`;
}
