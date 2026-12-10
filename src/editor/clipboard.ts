import {
  type CanvasDoc,
  escapeAttr,
  htmlToSpecs,
  loadShaderLibrary,
  type NodeSpec,
  px,
  type StyleInput,
  splineLink,
  splineLinkProblem,
  stylesheetsIn,
  svgViewBox,
  toHtml,
} from "@straye/doc";
import { zoomToSelection } from "./actions";
import { contentOrigin, flexDrop, frameAt } from "./canvas/layout";
import { splineSpec } from "./embeds/spline-place";
import { FigmaPasteError, hasFigmaPayload } from "./figma/marker";
import { fitWithin } from "./image-fit";
import {
  copiedKeyframesStyle,
  importPastedKeyframes,
  type KeyframesImport,
  skippedKeyframesMessage,
} from "./paste-keyframes";
import { outOfView, recentre } from "./paste-place";
import type { EditorStore } from "./store";
import { lastTextType, newTextStyles } from "./text-memory";

// Copy, cut and paste. Copies carry the nodes twice: as the controller's own specs (exact, for pasting back into Straye) and
// as inline-styled HTML (for code editors, and for any app that pastes inline-styled HTML). Pasting reads, in order: Straye nodes,
// a copy from Figma (figma/), image files, HTML, then plain text (which becomes HTML nodes when it looks like
// markup, else a text node), and lands the result as a normal paste, on top of the selection, or in place of it
// (PasteMode).

const MARKER = "data-straye-clipboard";

/** What a paste reads: the clipboard's HTML, plain text and image files. */
export type ClipboardContent = { html: string; text: string; files: File[] };

/**
 * Normal pastes land where insertSpecs puts them. "over" (Ctrl Shift V, paste on top) lands above the
 * selection at its top left, or where the layers were copied from when nothing is selected. "replace" (Ctrl Shift
 * R, paste to replace) swaps every selected layer for a copy of the clipboard, in its place.
 */
export type PasteMode = "normal" | "over" | "replace";

/**
 * The last copy this tab made, for when the system clipboard can't be read without asking (paste to replace has
 * no paste event, so it reads the clipboard itself).
 */
let lastCopy: ClipboardContent | null = null;

/** The selection as clipboard content (Straye's specs plus HTML), remembered as this tab's last copy. */
function copyPayload(store: EditorStore): { ids: string[]; html: string; text: string } | null {
  const ids = store.doc.roots(store.view.selection);
  if (!ids.length) return null;
  const specs = ids.map((id) => store.doc.toSpec(id));
  const html = toHtml(store.doc, ids);
  // The file's own keyframes the layers play come along, so a paste into another file can play them too.
  const keyframes = copiedKeyframesStyle(store.doc, ids);
  const marked = `<div ${MARKER}="${escapeAttr(JSON.stringify(specs))}"></div>${keyframes}${html}`;
  lastCopy = { html: marked, text: html, files: [] };
  return { ids, html: marked, text: html };
}

function cutNodes(store: EditorStore, ids: string[]) {
  if (store.view.readOnly) return;
  store.checkpoint();
  store.edit((doc) => doc.deleteNodes(ids.filter((id) => !store.isLocked(id))));
  store.checkpoint();
  store.select([]);
}

export function copySelection(store: EditorStore, data: DataTransfer, cut = false): boolean {
  const payload = copyPayload(store);
  if (!payload) return false;
  data.setData("text/html", payload.html);
  data.setData("text/plain", payload.text);
  if (cut) cutNodes(store, payload.ids);
  return true;
}

/**
 * Copy (or cut) without a copy event, from a menu: written to the system clipboard with the async API. If the
 * browser refuses, this tab's last copy still holds it for pasting here.
 */
export async function copyToClipboard(store: EditorStore, cut = false): Promise<void> {
  const payload = copyPayload(store);
  if (!payload) return;
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([payload.html], { type: "text/html" }),
        "text/plain": new Blob([payload.text], { type: "text/plain" }),
      }),
    ]);
  } catch {
    // Pasting in this tab still works from the last copy.
  }
  if (cut) cutNodes(store, payload.ids);
}

function readOwnSpecs(html: string): NodeSpec[] | null {
  const match = new RegExp(`${MARKER}="([^"]*)"`).exec(html);
  if (!match?.[1]) return null;
  try {
    const decoded = match[1]
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
    const specs = JSON.parse(decoded) as NodeSpec[];
    return Array.isArray(specs) ? specs : null;
  } catch {
    return null;
  }
}

export async function pasteFrom(store: EditorStore, data: DataTransfer, mode: PasteMode = "normal"): Promise<void> {
  return pasteContent(
    store,
    { html: data.getData("text/html"), text: data.getData("text/plain"), files: Array.from(data.files) },
    mode,
  );
}

/**
 * Reads the system clipboard without a paste event (the menu's Paste to replace has none), falling back to this tab's last copy
 * when the browser won't hand it over.
 */
export async function readClipboard(): Promise<ClipboardContent | null> {
  try {
    const items = await navigator.clipboard.read();
    const content: ClipboardContent = { html: "", text: "", files: [] };
    for (const item of items) {
      for (const type of item.types) {
        const blob = await item.getType(type);
        if (type === "text/html") content.html ||= await blob.text();
        else if (type === "text/plain") content.text ||= await blob.text();
        else if (type.startsWith("image/")) content.files.push(new File([blob], "Pasted image", { type }));
      }
    }
    if (content.html || content.text || content.files.length) return content;
  } catch {
    // No permission, or no focus: the last copy made here stands in.
  }
  return lastCopy;
}

/** Reads the clipboard itself (no paste event) and pastes it on top of, or in place of, the selection. */
export async function pasteFromClipboard(store: EditorStore, mode: PasteMode) {
  if (store.view.readOnly) return;
  try {
    const content = await readClipboard();
    if (content) await pasteContent(store, content, mode);
    else store.notify?.("Nothing to paste");
  } catch (error) {
    store.onError?.(error);
  }
}

export async function pasteContent(store: EditorStore, content: ClipboardContent, mode: PasteMode = "normal") {
  if (store.view.readOnly) return;
  const { specs, added, own } = await readSpecs(store, content);
  if (!specs.length) return;
  // @keyframes in the HTML's <style> come in with the layers, in the same edit (paste-keyframes.ts).
  const css = stylesheetsIn(content.html || (/^\s*</.test(content.text) ? content.text : ""));
  let report: KeyframesImport | null = null;
  const after = css
    ? (doc: CanvasDoc, ids: string[]) => {
        report = importPastedKeyframes(doc, css);
        // Keyframes that came in under a free name (the file has its own of that name) are what these layers play.
        doc.renameImportedAnimations(ids, report.renamed);
      }
    : undefined;
  if (mode === "over") pasteOver(store, specs, after);
  else if (mode === "replace") pasteToReplace(store, specs, after);
  else insertSpecs(store, specs, undefined, after, { preservePosition: Boolean(own) });
  // Said once the layers are in, so it doesn't run ahead of the insert; a keyframes problem rides along with it
  // rather than replacing it.
  const notice = [added, skippedKeyframesMessage(report)].filter(Boolean).join(". ");
  if (notice) store.notify?.(notice);
}

/**
 * The clipboard as node specs: the controller's own nodes, else Figma's, else images (uploaded), else HTML, else text.
 * `added` is what to say once they are inserted, for a paste that took long enough to need it.
 */
async function readSpecs(
  store: EditorStore,
  content: ClipboardContent,
): Promise<{ specs: NodeSpec[]; added?: string; own?: boolean }> {
  // Shader fills in pasted HTML are checked against the shader library, which loads on first need.
  if (content.html.includes("data-shader") || content.text.includes("data-shader")) await loadShaderLibrary();
  const own = content.html ? readOwnSpecs(content.html) : null;
  if (own) return { specs: own, own: true };
  const figma = hasFigmaPayload(content.html);
  if (figma) {
    try {
      // Loaded on first use: the kiwi decoder and Figma's schema are only needed here.
      const { figmaSpecs } = await import("./figma/paste");
      const specs = await figmaSpecs(store, content.html);
      if (specs.length) return { specs };
      store.notify?.("Nothing in this Figma copy can be pasted here.");
    } catch (error) {
      if (!(error instanceof FigmaPasteError)) throw error;
      store.notify?.(error.message);
    }
  }
  // A Spline link: a code export becomes a frame playing the scene, kept with the file; any other Spline link says
  // what to copy instead (embeds/place.ts).
  const link = content.files.length ? null : splineLink(content.text);
  if (link) {
    const problem = splineLinkProblem(link);
    if (problem) {
      store.notify?.(problem);
      return { specs: [] };
    }
    // Fetching and keeping the scene takes a few seconds: say it is under way, so the paste doesn't look lost.
    store.notify?.("Fetching the Spline scene");
    return { specs: [await splineSpec(store, link.url)], added: "Added the Spline scene" };
  }
  const images = content.files.filter((file) => file.type.startsWith("image/") || isSvgFile(file));
  if (images.length) {
    const room = roomIn(store, insertTarget(store).parentId);
    return { specs: await Promise.all(images.map((file) => imageSpec(store, file, room))) };
  }
  // Figma's HTML is only its payload, nothing to draw: past this point its copy has failed.
  if (content.html.trim() && !figma) {
    const specs = htmlToSpecs(content.html);
    if (specs.length) return { specs };
  }
  const text = content.text;
  if (!text.trim()) return { specs: [] };
  if (/^\s*</.test(text)) {
    const specs = htmlToSpecs(text);
    if (specs.length) return { specs };
  }
  return { specs: [{ type: "text", text, styles: newTextStyles(lastTextType()) }] };
}

/** The specs' own left and top, relative to the group's top left, so they keep their spacing wherever they land. */
function groupOffsets(specs: NodeSpec[]) {
  const lefts = specs.map((spec) => px(String(spec.styles?.left ?? "")) ?? 0);
  const tops = specs.map((spec) => px(String(spec.styles?.top ?? "")) ?? 0);
  const minLeft = Math.min(...lefts);
  const minTop = Math.min(...tops);
  return { lefts, tops, minLeft, minTop };
}

/**
 * Specs laid out for a parent: in a flex flow they lose their position; placed, their group's top left sits at
 * `at` (in the parent's own coordinates, or the page's), each keeping its offset in the group.
 */
function placeSpecs(
  specs: NodeSpec[],
  parentId: string | null,
  flow: boolean,
  at: { left: number; top: number },
): NodeSpec[] {
  const { lefts, tops, minLeft, minTop } = groupOffsets(specs);
  return specs.map((spec, i) => {
    const styles = { ...(spec.styles ?? {}) } as StyleInput;
    if (flow) {
      styles.position = null;
      styles.left = null;
      styles.top = null;
    } else {
      styles.left = Math.round((at.left + ((lefts[i] ?? 0) - minLeft)) * 100) / 100;
      styles.top = Math.round((at.top + ((tops[i] ?? 0) - minTop)) * 100) / 100;
      styles.position = parentId === null ? null : "absolute";
    }
    return { ...spec, styles } as NodeSpec;
  });
}

/**
 * Paste on top: above the top selected layer, with the pasted group's top left on the selection's. Into a flex
 * flow it goes right after that layer. With nothing selected, the layers land where they were copied from.
 */
function pasteOver(store: EditorStore, specs: NodeSpec[], after?: (doc: CanvasDoc, ids: string[]) => void) {
  const ids = store.doc.roots(store.view.selection).filter((id) => store.node(id));
  const first = store.node(ids[0]);
  if (!first) {
    const { minLeft, minTop } = groupOffsets(specs);
    const placed = placeSpecs(specs, null, false, { left: minLeft, top: minTop });
    return commitInsert(store, () =>
      store.edit((doc) => {
        const ids = doc.insertSpecs(placed, { parentId: null, pageId: store.view.pageId });
        after?.(doc, ids);
        return ids;
      }),
    );
  }
  const parentId = first.parentId;
  const siblings = store.childIds(parentId, first.pageId);
  const mine = ids.filter((id) => store.node(id)?.parentId === parentId);
  const index = Math.max(...mine.map((id) => siblings.indexOf(id))) + 1;
  const flow = store.inFlow(first.id);
  const bounds = store.unionRect(mine);
  // One layer: exactly its left and top (its bounds would be off when it is turned); several: their bounds.
  let at = { left: px(first.styles.left) ?? 0, top: px(first.styles.top) ?? 0 };
  const placedAlone = mine.length === 1 && (parentId === null || first.styles.position === "absolute");
  if (bounds && !placedAlone) {
    const origin = parentId ? contentOrigin(store, parentId) : { x: 0, y: 0 };
    if (origin) at = { left: bounds.x - origin.x, top: bounds.y - origin.y };
  }
  const placed = placeSpecs(specs, parentId, flow, at);
  return commitInsert(store, () =>
    store.edit((doc) => {
      const ids = doc.insertSpecs(placed, { parentId, pageId: first.pageId, index });
      after?.(doc, ids);
      return ids;
    }),
  );
}

/**
 * Paste to replace: every selected layer gives way to a copy of the clipboard, at its place in its parent (the
 * same slot in a flex flow, or its left and top when placed). Locked layers stay.
 */
function pasteToReplace(store: EditorStore, specs: NodeSpec[], after?: (doc: CanvasDoc, ids: string[]) => void) {
  const ids = store.doc.roots(store.view.selection).filter((id) => store.node(id) && !store.isLocked(id));
  if (!ids.length) return insertSpecs(store, specs, undefined, after);
  return commitInsert(store, () =>
    store.edit((doc) => {
      const created: string[] = [];
      for (const id of ids) {
        const node = store.node(id);
        if (!node) continue;
        const flow = store.inFlow(id);
        let at = { left: px(node.styles.left) ?? 0, top: px(node.styles.top) ?? 0 };
        if (node.parentId !== null && node.styles.position !== "absolute" && !flow) {
          // A child sitting in a plain frame's normal flow: where it shows, as a placed position.
          const rect = store.rect(id);
          const origin = contentOrigin(store, node.parentId);
          if (rect && origin) at = { left: rect.x - origin.x, top: rect.y - origin.y };
        }
        const placed = placeSpecs(specs, node.parentId, flow, at);
        const index = doc.siblingIds(id).indexOf(id);
        created.push(...doc.insertSpecs(placed, { parentId: node.parentId, pageId: node.pageId, index }));
        doc.deleteNodes([id]);
      }
      after?.(doc, created);
      return created;
    }),
  );
}

/** One undo step, then the new layers selected. */
function commitInsert(store: EditorStore, insert: () => string[] | undefined) {
  store.checkpoint();
  const ids = insert();
  store.checkpoint();
  if (ids?.length) store.select(ids);
}

/**
 * Where pasted nodes go: into the selected frame, next to a selected non-frame, or onto the page centred in view.
 * Placed nodes keep their spacing to each other; nodes pasted into a flex frame join its flow.
 */
function insertTarget(store: EditorStore, at?: { clientX: number; clientY: number }) {
  const selected = store.node(store.view.selection[0]);
  let parentId: string | null = null;
  let index: number | undefined;
  if (at) {
    parentId = frameAt(store, at.clientX, at.clientY, new Set());
    if (parentId && store.isLayoutParent(parentId)) {
      index = flexDrop(store, parentId, store.toWorld(at.clientX, at.clientY), new Set()).index;
    }
  } else if (selected?.type === "frame" && store.view.selection.length === 1) {
    parentId = selected.id;
  } else if (selected) {
    parentId = selected.parentId;
    index = store.childIds(selected.parentId, selected.pageId).indexOf(selected.id) + 1;
  }
  return { parentId, index };
}

export function insertSpecs(
  store: EditorStore,
  specs: NodeSpec[],
  at?: { clientX: number; clientY: number },
  /** Runs in the insert's edit, with the layers it made (a paste's keyframes). */
  after?: (doc: CanvasDoc, ids: string[]) => void,
  options?: { preservePosition?: boolean },
) {
  if (!specs.length || store.view.readOnly) return;
  const { parentId, index } = insertTarget(store, at);

  const flex = parentId !== null && store.isLayoutParent(parentId);
  const placed = specs.map((spec) => ({ ...spec, styles: { ...(spec.styles ?? {}) } as StyleInput }));
  if (!flex) {
    // Keep the group's layout, and put its top-left where it lands.
    const lefts = placed.map((spec) => px(String(spec.styles?.left ?? "")) ?? 0);
    const tops = placed.map((spec) => px(String(spec.styles?.top ?? "")) ?? 0);
    const minLeft = Math.min(...lefts);
    const minTop = Math.min(...tops);
    const widths = placed.map((spec, i) => (lefts[i] ?? 0) - minLeft + (px(String(spec.styles?.width ?? "")) ?? 100));
    const heights = placed.map((spec, i) => (tops[i] ?? 0) - minTop + (px(String(spec.styles?.height ?? "")) ?? 40));
    const groupWidth = Math.max(...widths);
    const groupHeight = Math.max(...heights);
    let origin: { x: number; y: number };
    if (parentId === null) {
      const point = at ? store.toWorld(at.clientX, at.clientY) : viewCenter(store);
      origin = at ? point : { x: point.x - groupWidth / 2, y: point.y - groupHeight / 2 };
    } else {
      const parentRect = store.rect(parentId);
      const hasPosition =
        Boolean(options?.preservePosition) &&
        placed.some(
          (spec) => px(String(spec.styles?.left ?? "")) !== null || px(String(spec.styles?.top ?? "")) !== null,
        );
      const fitsInParent =
        !parentRect ||
        (minLeft < parentRect.width &&
          minLeft + groupWidth > 0 &&
          minTop < parentRect.height &&
          minTop + groupHeight > 0);
      if (at && parentRect) {
        const point = store.toWorld(at.clientX, at.clientY);
        origin = { x: point.x - parentRect.x, y: point.y - parentRect.y };
      } else if (hasPosition && fitsInParent) {
        origin = { x: minLeft, y: minTop };
      } else {
        origin = {
          x: parentRect ? Math.max(0, (parentRect.width - groupWidth) / 2) : 0,
          y: parentRect ? Math.max(0, (parentRect.height - groupHeight) / 2) : 0,
        };
      }
    }
    placed.forEach((spec, i) => {
      spec.styles.left = Math.round((origin.x + ((lefts[i] ?? 0) - minLeft)) * 100) / 100;
      spec.styles.top = Math.round((origin.y + ((tops[i] ?? 0) - minTop)) * 100) / 100;
      spec.styles.position = parentId === null ? null : "absolute";
    });
  } else {
    for (const spec of placed) {
      spec.styles.position = null;
      spec.styles.left = null;
      spec.styles.top = null;
    }
  }
  store.checkpoint();
  const ids = store.edit((doc) => {
    const ids = doc.insertSpecs(placed as NodeSpec[], { parentId, pageId: store.view.pageId, index });
    after?.(doc, ids);
    return ids;
  });
  if (!ids) return store.checkpoint();
  store.select(ids);
  // Placed on the page in the middle of the view: the height guessed above is usually wrong (a pasted page is
  // fit-content), so once it is laid out, centre it by the size it really has and bring it into view.
  if (parentId === null && !at) settleOnPage(store, ids);
  else store.checkpoint();
}

/** After layout: recentres pasted top-level layers on the view (same undo step), and frames them if they spill. */
function settleOnPage(store: EditorStore, ids: string[]) {
  const center = viewCenter(store);
  requestAnimationFrame(() => {
    const rect = store.unionRect(ids);
    if (rect) {
      const { dx, dy } = recentre(rect, center);
      if (dx || dy) {
        store.edit((doc) => {
          for (const id of ids) {
            const node = store.node(id);
            if (!node) continue;
            doc.updateStyles(id, { left: (px(node.styles.left) ?? 0) + dx, top: (px(node.styles.top) ?? 0) + dy });
          }
        });
      }
    }
    store.checkpoint();
    requestAnimationFrame(() => {
      const moved = store.unionRect(ids);
      if (moved && outOfView(moved, visibleWorld(store))) zoomToSelection(store);
    });
  });
}

/** The part of the page the viewport shows, in world units. */
function visibleWorld(store: EditorStore) {
  const box = store.viewport?.getBoundingClientRect();
  if (!box) return { x: 0, y: 0, width: 0, height: 0 };
  const topLeft = store.toWorld(box.left, box.top);
  const zoom = store.view.camera.zoom;
  return { x: topLeft.x, y: topLeft.y, width: box.width / zoom, height: box.height / zoom };
}

function viewCenter(store: EditorStore) {
  const viewport = store.viewport;
  const box = viewport?.getBoundingClientRect();
  if (!box) return { x: 0, y: 0 };
  return store.toWorld(box.left + box.width / 2, box.top + box.height / 2);
}

// ---- Images ----

export async function uploadImage(store: EditorStore, file: Blob): Promise<string> {
  if (!store.upload) throw new Error("Uploads aren't available here.");
  return store.upload(file);
}

async function imageSize(file: Blob): Promise<{ width: number; height: number }> {
  try {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { width: 400, height: 300 };
  }
}

/**
 * The room an image has in the frame it lands in: the frame's inner width (and height, unless flex lets it grow),
 * so a 1200 px photo placed in a 750 px artboard fits it instead of spilling out. On the page, 1600 px at most.
 */
function roomIn(store: EditorStore, parentId: string | null): { width?: number; height?: number } {
  const element = parentId ? store.elements.get(parentId) : null;
  const rect = parentId ? store.rect(parentId) : null;
  if (!parentId || !element || !rect) return { width: 1600, height: 1600 };
  const style = getComputedStyle(element);
  const width = rect.width - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
  if (store.isLayoutParent(parentId)) return { width };
  const height =
    rect.height - (Number.parseFloat(style.paddingTop) || 0) - (Number.parseFloat(style.paddingBottom) || 0);
  return { width, height };
}

const isSvgFile = (file: File) => file.type === "image/svg+xml" || /\.svg$/i.test(file.name);

async function svgSpec(file: File, room: { width?: number; height?: number }): Promise<NodeSpec | null> {
  const text = await file.text();
  const spec = htmlToSpecs(text).find((item) => item.type === "svg");
  if (!spec?.svg) return null;
  const vb = svgViewBox(spec.svg);
  const width = px(spec.styles?.width == null ? undefined : String(spec.styles.width)) ?? vb?.width ?? 100;
  const height = px(spec.styles?.height == null ? undefined : String(spec.styles.height)) ?? vb?.height ?? 100;
  const fitted = fitWithin({ width, height }, room);
  const name = file.name.replace(/\.[^.]+$/, "").slice(0, 50) || spec.name || "SVG";
  return { ...spec, name, styles: { ...spec.styles, width: fitted.width, height: fitted.height } };
}

/** Uploads an image and makes it an image-filled frame: images are fills, not nodes. SVG files become SVG nodes. */
async function imageSpec(store: EditorStore, file: File, room: { width?: number; height?: number }): Promise<NodeSpec> {
  if (isSvgFile(file)) {
    const svg = await svgSpec(file, room);
    if (svg) return svg;
  }
  const [url, size] = await Promise.all([uploadImage(store, file), imageSize(file)]);
  const fitted = fitWithin(size, room);
  const name = file.name.replace(/\.[^.]+$/, "").slice(0, 50) || "Image";
  return {
    type: "frame",
    name,
    styles: {
      width: fitted.width,
      height: fitted.height,
      backgroundImage: `url("${url}")`,
      backgroundSize: "cover",
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
    },
  };
}

/** Uploads an image and places it, where it was dropped or in the middle of the view. */
export async function placeImage(store: EditorStore, file: File, at?: { clientX: number; clientY: number }) {
  const room = roomIn(store, insertTarget(store, at).parentId);
  insertSpecs(store, [await imageSpec(store, file, room)], at);
}
