import * as Y from "yjs";
import { flattenOverrides } from "./components";
import { type CanvasDoc, readNode, type YNode } from "./doc";
import { pageMap } from "./page-meta";
import { PROTOTYPE_KEYS } from "./prototype-model";
import { applyRuns, nodeRuns, splitEnd, yTextFrom } from "./rich-text";
import type { LibraryCopy, NodeData, Page, TextStyleDef, Token } from "./types";

// A version of a file as plain data: what the room writes to R2 for version history, what the editor previews,
// and what a restore brings back. Plain JSON rather than a Yjs update, so a snapshot carries no edit history and
// reads the same whatever the doc's internals do later. Nodes are as stored: an instance or a breakpoint keeps only its
// overrides.

export type Snapshot = {
  format: 1;
  pages: Page[];
  nodes: NodeData[];
  tokens: Token[];
  /** The libraries the file has (components.ts). Absent in snapshots from before components. */
  libraries?: LibraryCopy[];
  /** The shared keyframes (keyframes.ts). Absent when the file has none, and in snapshots from before animation. */
  keyframes?: { name: string; css: string }[];
  /** Saved reusable text styles (doc.ts textStylesMap). Absent when none. */
  textStyles?: TextStyleDef[];
};

export function toSnapshot(doc: CanvasDoc): Snapshot {
  const snapshot: Snapshot = { format: 1, pages: doc.pages(), nodes: doc.allNodes(), tokens: doc.tokens() };
  const libraries = Array.from(doc.librariesMap.values());
  if (libraries.length) snapshot.libraries = structuredClone(libraries);
  const keyframes = doc.keyframes();
  if (keyframes.length) snapshot.keyframes = keyframes;
  const textStyles = doc.textStyles();
  if (textStyles.length) snapshot.textStyles = textStyles;
  return snapshot;
}

/**
 * `JSON.stringify(toSnapshot(doc))` as UTF-8 bytes, written one node at a time. The same text, but a big file never
 * holds every node as a plain object and the whole string (UTF-16 once it has one non-ASCII character) at once: for
 * a file of 22,000 nodes that was about 20 MB on top of a doc already filling most of the room's 128 MB isolate.
 */
export function snapshotBytes(doc: CanvasDoc): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  let pending: string[] = [];
  let pendingLength = 0;
  let total = 0;
  const flush = () => {
    if (!pending.length) return;
    const bytes = encoder.encode(pending.join(""));
    parts.push(bytes);
    total += bytes.byteLength;
    pending = [];
    pendingLength = 0;
  };
  const write = (text: string) => {
    pending.push(text);
    pendingLength += text.length;
    if (pendingLength >= 256 * 1024) flush();
  };
  write(`{"format":1,"pages":${JSON.stringify(doc.pages())},"nodes":[`);
  let first = true;
  for (const [id, map] of doc.nodesMap.entries()) {
    write(first ? JSON.stringify(readNode(id, map)) : `,${JSON.stringify(readNode(id, map))}`);
    first = false;
  }
  write(`],"tokens":${JSON.stringify(doc.tokens())}`);
  if (doc.librariesMap.size) write(`,"libraries":${JSON.stringify(Array.from(doc.librariesMap.values()))}`);
  const keyframes = doc.keyframes();
  if (keyframes.length) write(`,"keyframes":${JSON.stringify(keyframes)}`);
  const textStyles = doc.textStyles();
  if (textStyles.length) write(`,"textStyles":${JSON.stringify(textStyles)}`);
  write("}");
  flush();
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function isSnapshot(value: unknown): value is Snapshot {
  const snapshot = value as Partial<Snapshot> | null;
  return (
    !!snapshot &&
    snapshot.format === 1 &&
    Array.isArray(snapshot.pages) &&
    Array.isArray(snapshot.nodes) &&
    Array.isArray(snapshot.tokens)
  );
}

/** The Yjs map an instance's or a breakpoint's overrides are stored in (they never have both). */
function overridesMap(node: NodeData): Y.Map<unknown> {
  const map = new Y.Map<unknown>();
  const overrides = node.instance?.overrides ?? node.breakpoint?.overrides ?? {};
  for (const [key, value] of Object.entries(flattenOverrides(overrides))) map.set(key, value);
  return map;
}

/** A node as the live doc stores it (a Y.Map), for writing a stored node into a doc as it is. */
export function nodeMap(node: NodeData): YNode {
  const map = new Y.Map<unknown>();
  const styles = new Y.Map<string>();
  for (const [prop, value] of Object.entries(node.styles)) styles.set(prop, value);
  map.set("type", node.type);
  map.set("parentId", node.parentId);
  map.set("pageId", node.pageId);
  map.set("index", node.index);
  map.set("name", node.name);
  map.set("styles", styles);
  // Text as the live doc keeps it: a Y.Text with its runs (rich-text.ts).
  if (node.text !== undefined) map.set("text", yTextFrom(nodeRuns(node)));
  const lastBlock = node.runs ? splitEnd(node.runs).end : null;
  if (lastBlock) map.set("lastBlock", { ...lastBlock });
  if (node.svg !== undefined) map.set("svg", node.svg);
  if (node.slotOf !== undefined) map.set("slotOf", node.slotOf);
  if (node.textStyle !== undefined) map.set("textStyle", node.textStyle);
  if (node.themeMode !== undefined) map.set("themeMode", node.themeMode);
  map.set("locked", node.locked);
  map.set("hidden", node.hidden);
  for (const key of OBJECT_KEYS) {
    const value = node[key];
    if (value !== undefined) map.set(key, structuredClone(value));
  }
  if (node.instance) {
    map.set("componentId", node.instance.componentId);
    map.set("overrides", overridesMap(node));
    if (node.instance.noShader && !node.shader) map.set("shader", false);
    if (node.instance.noVideo && !node.video) map.set("video", false);
    if (node.instance.noEmbed && !node.embed) map.set("embed", false);
  }
  // A breakpoint stores its base and its overrides like an instance stores its main (breakpoints.ts).
  if (node.breakpoint) {
    map.set("breakpointOf", node.breakpoint.baseId);
    map.set("overrides", overridesMap(node));
  }
  if (node.breakpointFrom !== undefined) map.set("breakpointFrom", node.breakpointFrom);
  return map;
}

/**
 * A node's fields that are plain objects or lists, stored whole: constraints, layout guides, export settings,
 * component definitions, a boolean group's operation, a shader or video fill, an embed, an icon's origin and the prototype
 * fields.
 */
const OBJECT_KEYS = [
  "constraints",
  "guides",
  "exports",
  "component",
  "componentSet",
  "slot",
  "boolean",
  "vector",
  "shader",
  "video",
  "embed",
  "icon",
  ...PROTOTYPE_KEYS,
  // A layer's HTML (semantics.ts) and a page's SEO (seo.ts).
  "semantics",
  "seo",
  // A layer's transform and a frame's camera (transform.ts).
  "transform",
  "scene3d",
  // A layer's animations (animation.ts); an instance's empty list takes its main's off.
  "animation",
] as const;

const tokenValue = (token: Token) => ({
  type: token.type,
  light: token.light,
  dark: token.dark,
  description: token.description,
});

/** A fresh doc holding a snapshot, for previewing a version without touching the live file. */
export function docFromSnapshot(snapshot: Snapshot): Y.Doc {
  const ydoc = new Y.Doc();
  ydoc.transact(() => {
    ydoc.getArray<Y.Map<string>>("pages").push(snapshot.pages.map(pageMap));
    const nodes = ydoc.getMap<YNode>("nodes");
    for (const node of snapshot.nodes) nodes.set(node.id, nodeMap(node));
    const tokens = ydoc.getMap("tokens");
    for (const token of snapshot.tokens) tokens.set(token.name, tokenValue(token));
    const libraries = ydoc.getMap("libraries");
    for (const copy of snapshot.libraries ?? []) libraries.set(copy.fileId, structuredClone(copy));
    const keyframes = ydoc.getMap("keyframes");
    for (const entry of snapshot.keyframes ?? []) keyframes.set(entry.name, { css: entry.css });
    const textStyles = ydoc.getMap("textStyles");
    for (const entry of snapshot.textStyles ?? []) textStyles.set(entry.name, { ...entry.styles });
  });
  return ydoc;
}

/** A fresh doc holding only `nodes`: one page's doc for per-page rooms (paged.ts), which keeps no pages or tokens. */
export function docFromNodes(nodes: NodeData[]): Y.Doc {
  const ydoc = new Y.Doc();
  ydoc.transact(() => {
    const map = ydoc.getMap<YNode>("nodes");
    for (const node of nodes) map.set(node.id, nodeMap(node));
  });
  return ydoc;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Makes the live doc match a snapshot, as one transaction in the doc's origin. It is an ordinary change: it syncs
 * to everyone in the file and the person who restored can undo it. Only what differs is written, so a node that
 * didn't change keeps its identity (and anyone's selection of it).
 */
export function restoreSnapshot(doc: CanvasDoc, snapshot: Snapshot): void {
  doc.transact(() => {
    // Pages: rewritten only when the list itself differs.
    if (!same(doc.pages(), snapshot.pages)) {
      doc.pagesArray.delete(0, doc.pagesArray.length);
      doc.pagesArray.push(snapshot.pages.map(pageMap));
    }

    const wanted = new Map(snapshot.nodes.map((node) => [node.id, node]));
    for (const id of Array.from(doc.nodesMap.keys())) {
      if (!wanted.has(id)) doc.nodesMap.delete(id);
    }
    for (const node of snapshot.nodes) {
      const current = doc.nodesMap.get(node.id);
      if (!current) {
        doc.nodesMap.set(node.id, nodeMap(node));
        continue;
      }
      const now = doc.rawNode(node.id);
      if (!now) continue;
      if (now.type !== node.type) {
        doc.nodesMap.set(node.id, nodeMap(node));
        continue;
      }
      for (const key of ["parentId", "pageId", "index", "name", "locked", "hidden"] as const) {
        if (now[key] !== node[key]) current.set(key, node[key]);
      }
      // Text changes as the smallest edit to its Y.Text, formatting included.
      if (node.type === "text" && (now.text !== node.text || !same(now.runs, node.runs))) {
        const text = current.get("text");
        if (text instanceof Y.Text) applyRuns(text, nodeRuns(node));
        else current.set("text", yTextFrom(nodeRuns(node)));
        const lastBlock = node.runs ? splitEnd(node.runs).end : null;
        if (lastBlock) current.set("lastBlock", { ...lastBlock });
        else current.delete("lastBlock");
      }
      for (const key of ["svg", "slotOf", "textStyle", "themeMode"] as const) {
        if (now[key] === node[key]) continue;
        if (node[key] === undefined) current.delete(key);
        else current.set(key, node[key]);
      }
      for (const key of OBJECT_KEYS) {
        if (same(now[key], node[key])) continue;
        const value = node[key];
        if (value === undefined) current.delete(key);
        else current.set(key, structuredClone(value));
      }
      if (!same(now.instance, node.instance)) {
        if (!node.instance) {
          current.delete("componentId");
          if (!node.breakpoint) current.delete("overrides");
          if (!node.shader) current.delete("shader");
          if (!node.video) current.delete("video");
          if (!node.embed) current.delete("embed");
        } else {
          if (now.instance?.componentId !== node.instance.componentId)
            current.set("componentId", node.instance.componentId);
          if (!same(now.instance?.overrides, node.instance.overrides)) current.set("overrides", overridesMap(node));
          if (!node.shader && !!now.instance?.noShader !== !!node.instance.noShader) {
            if (node.instance.noShader) current.set("shader", false);
            else current.delete("shader");
          }
          if (!node.video && !!now.instance?.noVideo !== !!node.instance.noVideo) {
            if (node.instance.noVideo) current.set("video", false);
            else current.delete("video");
          }
          if (!node.embed && !!now.instance?.noEmbed !== !!node.instance.noEmbed) {
            if (node.instance.noEmbed) current.set("embed", false);
            else current.delete("embed");
          }
        }
      }
      if (!same(now.breakpoint, node.breakpoint)) {
        if (!node.breakpoint) {
          current.delete("breakpointOf");
          if (!node.instance) current.delete("overrides");
        } else {
          if (now.breakpoint?.baseId !== node.breakpoint.baseId) current.set("breakpointOf", node.breakpoint.baseId);
          if (!same(now.breakpoint?.overrides, node.breakpoint.overrides)) current.set("overrides", overridesMap(node));
        }
      }
      if (now.breakpointFrom !== node.breakpointFrom) {
        if (node.breakpointFrom === undefined) current.delete("breakpointFrom");
        else current.set("breakpointFrom", node.breakpointFrom);
      }
      if (!same(now.styles, node.styles)) {
        let styles = current.get("styles") as Y.Map<string> | undefined;
        if (!styles) {
          styles = new Y.Map<string>();
          current.set("styles", styles);
        }
        for (const prop of Array.from(styles.keys())) {
          if (!(prop in node.styles)) styles.delete(prop);
        }
        for (const [prop, value] of Object.entries(node.styles)) {
          if (styles.get(prop) !== value) styles.set(prop, value);
        }
      }
    }

    const tokens = new Map(snapshot.tokens.map((token) => [token.name, token]));
    for (const name of Array.from(doc.tokensMap.keys())) {
      if (!tokens.has(name)) doc.tokensMap.delete(name);
    }
    for (const token of snapshot.tokens) {
      const value = tokenValue(token);
      if (!same(doc.tokensMap.get(token.name), value)) doc.tokensMap.set(token.name, value);
    }

    const libraries = new Map((snapshot.libraries ?? []).map((copy) => [copy.fileId, copy]));
    for (const fileId of Array.from(doc.librariesMap.keys())) {
      if (!libraries.has(fileId)) doc.librariesMap.delete(fileId);
    }
    for (const copy of libraries.values()) {
      const current = doc.librariesMap.get(copy.fileId);
      if (current?.version !== copy.version || !same(current, copy))
        doc.librariesMap.set(copy.fileId, structuredClone(copy));
    }

    const keyframes = new Map((snapshot.keyframes ?? []).map((entry) => [entry.name, entry.css]));
    for (const name of Array.from(doc.keyframesMap.keys())) if (!keyframes.has(name)) doc.keyframesMap.delete(name);
    for (const [name, css] of keyframes)
      if (doc.keyframesMap.get(name)?.css !== css) doc.keyframesMap.set(name, { css });

    const textStyles = new Map((snapshot.textStyles ?? []).map((entry) => [entry.name, entry.styles]));
    for (const name of Array.from(doc.textStylesMap.keys())) if (!textStyles.has(name)) doc.textStylesMap.delete(name);
    for (const [name, styles] of textStyles)
      if (!same(doc.textStylesMap.get(name), styles)) doc.textStylesMap.set(name, { ...styles });
  });
}
