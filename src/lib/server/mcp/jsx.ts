import {
  type AnimationOutput,
  animationLonghands,
  type CanvasDoc,
  mediaStack,
  type NodeData,
  nodeStyles,
  PrototypeCode,
  runsJsx,
  type Styles,
  shaderElementJsx,
  splitsFills,
  textLinkWriter,
  toJsx,
  toTailwindJsx,
  withShaderImports,
} from "@straye/doc";
import { assetBase } from "../assets";

// get_jsx and get_computed_styles, by these rules: styles are resolved to literal values, every element
// is border-box, defaults are dropped, the root loses its place on the canvas, and the output is wrapped in
// parentheses when it spans lines. Tailwind mode uses @straye/doc's converter, shared with "Copy as Tailwind".

/** var(--token) references resolved to the token's light value, following aliases. */
export function resolveTokens(value: string, tokens: Record<string, string>, depth = 0): string {
  if (depth > 8 || !value.includes("var(")) return value;
  const next = value.replace(
    /var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g,
    (whole, name: string, fallback?: string) => {
      const token = tokens[name];
      if (token !== undefined) return token;
      return fallback?.trim() || whole;
    },
  );
  return next === value ? next : resolveTokens(next, tokens, depth + 1);
}

/**
 * Uploads are stored with absolute URLs (convex/lib/assets.ts assetUrl), but a URL written as a bare /assets/<key>
 * path only resolves on the Convex site. get_jsx, get_computed_styles and a page's head hand styles and tags to code
 * outside Straye, so such paths get the deployment's asset base (`base`, assetBase() by default).
 */
export function absoluteAssetUrls(value: string, base = assetBase()): string {
  if (!base.startsWith("http")) return value;
  // In url(), as a quoted string (a shader's image prop) and as an attribute value.
  return value.replace(/(url\(\s*["']?|["'])\/assets\//g, `$1${base.replace(/\/$/, "")}/`);
}

/** What get_computed_styles reports: the node's styles with tokens resolved, plus what text renders with. */
export function computedStyles(doc: CanvasDoc, node: NodeData): Styles {
  const tokens = doc.tokenDeclarations("light");
  const out: Styles = {};
  // The transform and camera fields compile in as the CSS they render (@straye/doc transform.ts).
  for (const [prop, value] of Object.entries(nodeStyles(node))) {
    if (node.parentId === null && (prop === "left" || prop === "top")) continue;
    out[prop] = resolveTokens(value, tokens);
  }
  if (node.type === "text") out.whiteSpace ??= "pre-wrap";
  if (node.shader && node.type !== "text") {
    // The fill draws on a layer at z-index -1, which these keep under the children (see @straye/doc render.ts).
    out.isolation = "isolate";
    if (node.parentId !== null) out.position ??= "relative";
    // Not CSS: the shader fill itself, as write_html's data-shader attribute takes it, tokens as written.
    out.shader = JSON.stringify(node.shader);
  }
  if (node.video && node.type !== "text") {
    // The video draws on the same kind of layer (@straye/doc video.ts).
    out.isolation = "isolate";
    if (node.parentId !== null) out.position ??= "relative";
    // Not CSS: the video fill, as write_html's data-video attribute and update_styles' video take it.
    out.video = JSON.stringify(node.video);
  }
  if (node.embed && node.type !== "text") {
    // An embed draws on the same kind of layer (@straye/doc embed.ts).
    out.isolation = "isolate";
    if (node.parentId !== null) out.position ??= "relative";
    // Not CSS: the embed, as write_html's data-rive attribute and place_rive take it.
    out.embed = JSON.stringify(node.embed);
  }
  if (node.hidden) out.display = "none";
  // Not CSS: the structured fields, as update_styles and set_transform_3d take them.
  if (node.transform && Object.keys(node.transform).length) out.transform3d = JSON.stringify(node.transform);
  if (node.scene3d && Object.keys(node.scene3d).length) out.scene3d = JSON.stringify(node.scene3d);
  // Animations render as the animation longhands (@straye/doc animation.ts); the list itself, as set_animation
  // takes it, comes along as JSON.
  if (node.animation?.length) {
    Object.assign(out, animationLonghands(node.animation));
    out.animations = JSON.stringify(node.animation);
  }
  // Not CSS: formatted text (@straye/doc rich-text.ts), the runs with what each sets over these styles and their
  // links, tokens resolved, in the form set_text_content takes them.
  if (node.runs)
    out.runs = JSON.stringify(
      node.runs.map((run) =>
        run.styles
          ? {
              ...run,
              styles: Object.fromEntries(
                Object.entries(run.styles).map(([prop, value]) => [prop, resolveTokens(value, tokens)]),
              ),
            }
          : run,
      ),
    );
  return out;
}

const DEFAULTS: Record<string, string[]> = {
  alignItems: ["stretch", "normal"],
  display: ["block"],
  flexDirection: ["row"],
  flexGrow: ["0"],
  fontWeight: ["400", "normal"],
  justifyContent: ["start", "flex-start", "normal"],
  rotate: ["0deg", "0"],
  textAlign: ["left", "start"],
};
const ZERO_DROPPED = /^(borderRadius|border\w*Radius|gap|rowGap|columnGap|padding\w*)$/;

function dropDefaults(styles: Styles): Styles {
  const out: Styles = {};
  for (const [prop, value] of Object.entries(styles)) {
    if (DEFAULTS[prop]?.includes(value)) continue;
    if (ZERO_DROPPED.test(prop) && /^0(px)?$/.test(value)) continue;
    out[prop] = value;
  }
  return out;
}

const quote = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

function styleProp(styles: Styles): string {
  const entries = Object.entries(styles).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length) return "";
  const body = entries
    .map(([prop, value]) => `${/^[a-zA-Z_$][\w$]*$/.test(prop) ? prop : quote(prop)}: ${quote(value)}`)
    .join(", ");
  return ` style={{ ${body} }}`;
}

function jsxText(value: string): string {
  return value
    .split("\n")
    .map((line) => line.replace(/[{}<>]/g, (char) => `{'${char}'}`).replace(/ {2,}/g, (spaces) => `{'${spaces}'}`))
    .join("<br />");
}

function hasText(doc: CanvasDoc, id: string): boolean {
  return doc.subtreeIds(id).some((nodeId) => doc.node(nodeId)?.type === "text");
}

function sizesFromParent(doc: CanvasDoc, id: string): boolean {
  return doc.childIds(id).some((child) => {
    const styles = doc.node(child)?.styles ?? {};
    return (
      /%$/.test(styles.width ?? "") ||
      /%$/.test(styles.height ?? "") ||
      Number(styles.flexGrow ?? 0) > 0 ||
      /^\d/.test(styles.flex ?? "") ||
      styles.alignSelf === "stretch"
    );
  });
}

function element(doc: CanvasDoc, id: string, depth: number, root: boolean, proto: PrototypeCode): string {
  const node = doc.requireNode(id);
  if (node.hidden) return "";
  const done = (out: string) => proto.decorate(out, node);
  const pad = "  ".repeat(depth);
  const resolved = computedStyles(doc, node);
  // The shader is code of its own (the shaders-react element below, with an overlay for fills stacked above it).
  let styles = splitsFills(node) ? mediaStack(node, resolved).below : { ...resolved };
  delete styles.shader;
  delete styles.video;
  delete styles.embed;
  delete styles.runs;
  delete styles.transform3d;
  delete styles.scene3d;
  // The animation list as JSON is for get_computed_styles; the code plays its longhands (or Motion, animation-code.ts).
  delete styles.animations;
  if (root) {
    const placesChildren = doc.childIds(id).some((child) => doc.node(child)?.styles.position === "absolute");
    for (const prop of ["top", "left", "right", "bottom", "inset"]) delete styles[prop];
    if (styles.position === "absolute" || styles.position === "fixed" || node.parentId === null) delete styles.position;
    if (placesChildren) styles.position = "relative";
    if (doc.isArtboard(id) && !sizesFromParent(doc, id)) {
      delete styles.width;
      delete styles.height;
    }
    if (hasText(doc, id)) {
      Object.assign(styles, {
        WebkitFontSmoothing: "antialiased",
        MozOsxFontSmoothing: "grayscale",
        fontSynthesis: "none",
        overflowWrap: "anywhere",
      });
    }
  }
  if (node.type === "text" && !/ {2}|\n/.test(node.text ?? "")) delete styles.whiteSpace;
  styles = dropDefaults({ boxSizing: "border-box", ...proto.styles(node, styles) });
  const style = styleProp(styles);

  if (node.type === "svg") {
    return toJsx(doc, [id], { header: false })
      .split("\n")
      .map((line) => pad + line)
      .join("\n");
  }
  if (node.type === "text") {
    // Formatted text: spans with each run's styles, tokens resolved, and inline links (@straye/doc rich-text.ts).
    const tokens = doc.tokenDeclarations("light");
    const body = node.runs
      ? runsJsx(node.runs, textLinkWriter(doc, proto.semantic, id), (run) =>
          styleProp(
            Object.fromEntries(Object.entries(run).map(([prop, value]) => [prop, resolveTokens(value, tokens)])),
          ),
        )
      : jsxText(node.text ?? "");
    return done(`${pad}<div${style}>\n${pad}  ${body}\n${pad}</div>`);
  }
  const children = [
    shaderElementJsx(doc, node, depth + 1, resolved),
    ...doc.childIds(id).map((child) => element(doc, child, depth + 1, false, proto)),
  ].filter(Boolean);
  if (!children.length) return done(`${pad}<div${style} />`);
  return done(`${pad}<div${style}>\n${children.join("\n")}\n${pad}</div>`);
}

/** Wrapping: one multi-line root in parentheses, several roots in a fragment. */
function wrap(parts: string[]): string {
  const roots = parts.filter(Boolean);
  if (roots.length === 0) return "";
  if (roots.length > 1) return `<>\n${roots.join("\n")}\n</>`;
  const only = roots[0] as string;
  return only.includes("\n") ? `(\n${only}\n  )` : only.trim();
}

export function jsxFor(
  doc: CanvasDoc,
  id: string,
  format: "tailwind" | "inline-styles",
  animation: AnimationOutput = "css",
): string {
  const node = doc.requireNode(id);
  if (node.hidden) return "";
  // Shader fills are @paper-design/shaders-react components and embeds draw with RiveEmbed: their imports (and that
  // component) go above the markup.
  const head = withShaderImports(doc, [id], "");
  if (format === "tailwind") {
    // Prototype links and hover classes stay in; its notes don't (get_interactions reads those), so one root stays one.
    let animationHeader = "";
    const full = toTailwindJsx(doc, [id], {
      header: false,
      animation,
      animationHeader: (header) => {
        animationHeader = header;
      },
    });
    const out = head && full.startsWith(head) ? full.slice(head.length) : full;
    return (
      head +
      (animationHeader ? `${animationHeader}\n\n` : "") +
      wrap([
        out
          .split("\n")
          .map((line) => `    ${line}`)
          .join("\n"),
      ])
    );
  }
  const proto = new PrototypeCode(doc, "inline", [id], { animation });
  // The markup first: writing it is what tells the animation code which keyframes it plays.
  const markup = wrap([element(doc, id, 2, true, proto)]);
  const animationHeader = proto.animation.header();
  return head + (animationHeader ? `${animationHeader}\n\n` : "") + markup;
}
