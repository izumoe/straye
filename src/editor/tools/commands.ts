import {
  cloneVectorNetwork,
  findEnclosedFaces,
  linesIn,
  type NodeData,
  nodeRuns,
  px,
  type StyleInput,
  type Styles,
  setSvgPathAttrs,
  svgPaths,
  textLines,
} from "@straye/doc";
import { wrapInFrame } from "../actions";
import { readStroke, strokeStyles } from "../panels/css-values";
import { sizeStyles } from "../panels/use-selection";
import type { EditorStore, Rect } from "../store";
import { selectedRange, textPieces, togglePatch, writeTextStyles } from "../text-format";

// The remaining editing commands behind the shortcuts in shortcuts.ts: align and
// distribute, resize to fit or fill, clip content, select others, unlock all, collapse layers, resize with the
// arrows, the text steps (size, weight, tracking, leading, alignment), copy and paste styles, and the eyedropper.

/** Placed nodes move by left and top; children in a flex flow are laid out by their parent and stay. */
export function placed(store: EditorStore, ids: string[]) {
  return ids.filter((id) => {
    const node = store.node(id);
    return node && !store.isLocked(id) && !store.inFlow(id);
  });
}

export function moveBy(store: EditorStore, id: string, dx: number, dy: number, styles: StyleInput = {}) {
  const node = store.node(id);
  if (!node) return styles;
  if (dx) styles.left = Math.round(((px(node.styles.left) ?? 0) + dx) * 100) / 100;
  if (dy) styles.top = Math.round(((px(node.styles.top) ?? 0) + dy) * 100) / 100;
  if (node.parentId !== null && node.styles.position !== "absolute" && (dx || dy)) styles.position = "absolute";
  return styles;
}

export type AlignEdge = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom";

/** Aligns the selection to its bounds, or a single layer to its parent. */
export function align(store: EditorStore, edge: AlignEdge) {
  const ids = placed(store, store.view.selection);
  if (!ids.length) return;
  const rects = new Map(ids.map((id) => [id, store.rect(id)] as const));
  let bounds: Rect | null;
  if (ids.length === 1) {
    const parent = store.node(ids[0])?.parentId;
    bounds = parent ? store.rect(parent) : null;
  } else bounds = store.unionRect(ids);
  if (!bounds) return;
  const b = bounds;
  store.edit((doc) => {
    for (const id of ids) {
      const r = rects.get(id);
      if (!r) continue;
      let dx = 0;
      let dy = 0;
      if (edge === "left") dx = b.x - r.x;
      if (edge === "hcenter") dx = b.x + b.width / 2 - (r.x + r.width / 2);
      if (edge === "right") dx = b.x + b.width - (r.x + r.width);
      if (edge === "top") dy = b.y - r.y;
      if (edge === "vcenter") dy = b.y + b.height / 2 - (r.y + r.height / 2);
      if (edge === "bottom") dy = b.y + b.height - (r.y + r.height);
      doc.updateStyles(id, moveBy(store, id, dx, dy));
    }
  });
  store.checkpoint();
}

/** Equal gaps between three or more layers, keeping the first and last where they are. */
export function distribute(store: EditorStore, axis: "x" | "y") {
  const ids = placed(store, store.view.selection);
  if (ids.length < 3) return;
  const items = ids
    .map((id) => ({ id, rect: store.rect(id) }))
    .filter((item): item is { id: string; rect: Rect } => !!item.rect)
    .sort((a, b) => (axis === "x" ? a.rect.x - b.rect.x : a.rect.y - b.rect.y));
  const first = items[0]?.rect;
  const last = items[items.length - 1]?.rect;
  if (!first || !last) return;
  const start = axis === "x" ? first.x : first.y;
  const end = axis === "x" ? last.x + last.width : last.y + last.height;
  const total = items.reduce((sum, item) => sum + (axis === "x" ? item.rect.width : item.rect.height), 0);
  const gap = (end - start - total) / (items.length - 1);
  store.edit((doc) => {
    let at = start;
    for (const item of items) {
      const current = axis === "x" ? item.rect.x : item.rect.y;
      const delta = at - current;
      doc.updateStyles(item.id, moveBy(store, item.id, axis === "x" ? delta : 0, axis === "y" ? delta : 0));
      at += (axis === "x" ? item.rect.width : item.rect.height) + gap;
    }
  });
  store.checkpoint();
}

/** Pure layout planner for Figma-style Tidy Up on 3+ layers (detects 2D grids on 4+ items, else 1D row/col). */
export function planTidyUp(items: { id: string; rect: Rect }[]): { id: string; dx: number; dy: number }[] {
  if (items.length < 3) return [];
  const minX = Math.min(...items.map((item) => item.rect.x));
  const maxX = Math.max(...items.map((item) => item.rect.x + item.rect.width));
  const minY = Math.min(...items.map((item) => item.rect.y));
  const maxY = Math.max(...items.map((item) => item.rect.y + item.rect.height));

  if (items.length >= 4) {
    const avgHeight = items.reduce((sum, item) => sum + item.rect.height, 0) / items.length;
    const byY = [...items].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
    const rows: { id: string; rect: Rect }[][] = [];
    let rowTop = byY[0]?.rect.y ?? 0;
    for (const item of byY) {
      if (!rows.length || item.rect.y - rowTop > avgHeight * 0.5) {
        rows.push([item]);
        rowTop = item.rect.y;
      } else {
        rows[rows.length - 1]?.push(item);
      }
    }
    for (const row of rows) row.sort((a, b) => a.rect.x - b.rect.x);
    const maxCols = Math.max(...rows.map((row) => row.length));
    if (rows.length >= 2 && (rows.every((row) => row.length >= 2) || maxCols >= 2)) {
      const hGaps: number[] = [];
      for (const row of rows) {
        for (let i = 0; i + 1 < row.length; i++) {
          const a = row[i] as (typeof row)[number];
          const b = row[i + 1] as (typeof row)[number];
          const g = b.rect.x - (a.rect.x + a.rect.width);
          if (g > 0) hGaps.push(g);
        }
      }
      const gapX = hGaps.length ? Math.round(hGaps.reduce((s, g) => s + g, 0) / hGaps.length) : 16;

      const rowHeights = rows.map((row) => Math.max(...row.map((item) => item.rect.height)));
      const rowTops = rows.map((row) => Math.min(...row.map((item) => item.rect.y)));
      const vGaps: number[] = [];
      for (let r = 0; r + 1 < rows.length; r++) {
        const g = (rowTops[r + 1] ?? 0) - ((rowTops[r] ?? 0) + (rowHeights[r] ?? 0));
        if (g > 0) vGaps.push(g);
      }
      const gapY = vGaps.length ? Math.round(vGaps.reduce((s, g) => s + g, 0) / vGaps.length) : 16;

      const colWidths = Array.from({ length: maxCols }, (_, col) =>
        Math.max(...rows.map((row) => row[col]?.rect.width ?? 0)),
      );
      const colStarts: number[] = [];
      let cx = minX;
      for (let col = 0; col < maxCols; col++) {
        colStarts.push(cx);
        cx += (colWidths[col] ?? 0) + gapX;
      }

      const moves: { id: string; dx: number; dy: number }[] = [];
      let cy = minY;
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r] ?? [];
        for (let c = 0; c < row.length; c++) {
          const item = row[c] as (typeof row)[number];
          moves.push({ id: item.id, dx: (colStarts[c] ?? minX) - item.rect.x, dy: cy - item.rect.y });
        }
        cy += (rowHeights[r] ?? 0) + gapY;
      }
      return moves;
    }
  }

  const axis = maxX - minX >= maxY - minY ? "x" : "y";
  const sorted = [...items].sort((a, b) =>
    axis === "x" ? a.rect.x - b.rect.x || a.rect.y - b.rect.y : a.rect.y - b.rect.y || a.rect.x - b.rect.x,
  );
  const gaps: number[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i] as (typeof sorted)[number];
    const b = sorted[i + 1] as (typeof sorted)[number];
    gaps.push(axis === "x" ? b.rect.x - (a.rect.x + a.rect.width) : b.rect.y - (a.rect.y + a.rect.height));
  }
  const gap = Math.max(0, Math.round(gaps.reduce((sum, g) => sum + g, 0) / gaps.length));
  const first = sorted[0] as (typeof sorted)[number];
  let cursor = axis === "x" ? first.rect.x : first.rect.y;
  const crossTarget = axis === "x" ? first.rect.y : first.rect.x;
  return sorted.map((item) => {
    const dx = axis === "x" ? cursor - item.rect.x : crossTarget - item.rect.x;
    const dy = axis === "x" ? crossTarget - item.rect.y : cursor - item.rect.y;
    cursor += (axis === "x" ? item.rect.width : item.rect.height) + gap;
    return { id: item.id, dx, dy };
  });
}

/** Tidies up 3+ selected placed layers into an evenly spaced row, column, or grid. */
export function tidyUp(store: EditorStore) {
  const ids = placed(store, store.view.selection);
  if (ids.length < 3) return;
  const items = ids
    .map((id) => ({ id, rect: store.rect(id) }))
    .filter((item): item is { id: string; rect: Rect } => !!item.rect);
  const moves = planTidyUp(items);
  if (!moves.length) return;
  store.edit((doc) => {
    for (const move of moves) {
      if (move.dx || move.dy) doc.updateStyles(move.id, moveBy(store, move.id, move.dx, move.dy));
    }
  });
  store.checkpoint();
}

/** Alt Shift Ctrl R and F: both axes to fit their content, or to fill their parent. */
export function resizeTo(store: EditorStore, mode: "fit" | "fill") {
  const nodes = store.view.selection.map((id) => store.node(id)).filter((node) => !!node && !store.isLocked(node.id));
  if (!nodes.length) return;
  store.edit((doc) => {
    for (const node of nodes) {
      if (!node) continue;
      if (mode === "fill" && node.parentId === null) continue;
      const rect = store.rect(node.id);
      doc.updateStyles(node.id, {
        ...sizeStyles(store, node, "width", mode, rect?.width ?? 0),
        ...sizeStyles(store, node, "height", mode, rect?.height ?? 0),
      });
    }
  });
  store.checkpoint();
}

/** Alt C: clip content on the selected frames. */
export function toggleClip(store: EditorStore) {
  const frames = store.view.selection.filter((id) => store.node(id)?.type === "frame");
  if (!frames.length) return;
  const clip = !frames.every((id) => store.node(id)?.styles.overflow === "hidden");
  store.edit((doc) => doc.updateStyles(frames, { overflow: clip ? "hidden" : null }));
  store.checkpoint();
}

/** Ctrl Shift A: the selection's siblings instead of the selection. */
export function selectOthers(store: EditorStore) {
  const first = store.node(store.view.selection[0]);
  if (!first) return;
  const selected = new Set(store.view.selection);
  store.select(
    store
      .childIds(first.parentId, first.pageId)
      .filter((id) => !selected.has(id) && !store.node(id)?.hidden && !store.node(id)?.locked),
  );
}

/** Alt Shift Ctrl L: unlocks everything on the page. */
export function unlockAll(store: EditorStore) {
  const locked = Array.from(store.allNodes())
    .filter((node) => node.pageId === store.view.pageId && node.locked)
    .map((node) => node.id);
  if (!locked.length) return;
  store.edit((doc) => doc.setLocked(locked, false));
  store.checkpoint();
}

export function collapseLayers(store: EditorStore) {
  store.set({ expanded: new Set() });
}

/** Ctrl arrows: width and height by the nudge step (Ctrl Shift for the large one). */
export function resizeBy(store: EditorStore, dw: number, dh: number) {
  const ids = store.view.selection.filter((id) => !store.isLocked(id));
  if (!ids.length) return;
  store.edit((doc) => {
    for (const id of ids) {
      const rect = store.rect(id);
      const node = store.node(id);
      if (!rect || !node) continue;
      const styles: StyleInput = {};
      if (dw) styles.width = Math.max(1, Math.round((px(node.styles.width) ?? rect.width) + dw));
      if (dh) styles.height = Math.max(1, Math.round((px(node.styles.height) ?? rect.height) + dh));
      if (dw) {
        styles.flexGrow = null;
        styles.flexBasis = null;
      }
      doc.updateStyles(id, styles);
    }
  });
}

// ---- Text ----

function texts(store: EditorStore) {
  return store.view.selection
    .map((id) => store.node(id))
    .filter((node) => node?.type === "text" && !store.isLocked(node.id));
}

/** The text values a step reads: the layer's computed ones, or a run's own over them. */
type TextMetrics = Pick<CSSStyleDeclaration, "fontSize" | "fontWeight" | "letterSpacing" | "lineHeight">;

/**
 * One text property stepped on every selected text layer, from its computed value. With characters selected in a
 * text being typed into, only those change (line height, a paragraph style, still goes on the layer), stepped from
 * the first selected character's own value.
 */
function stepText(store: EditorStore, read: (styles: TextMetrics, own: Styles) => StyleInput | null) {
  const nodes = texts(store);
  if (!nodes.length) return;
  const range = selectedRange(store);
  const layer = range ? nodes.find((node) => node?.id === range.id) : undefined;
  const element = layer && store.elements.get(layer.id);
  if (range && layer && element) {
    const own = textPieces(layer, range)[0]?.styles ?? layer.styles;
    const computed = getComputedStyle(element);
    const pick = (prop: keyof TextMetrics) => (own[prop] && /^-?[\d.]/.test(own[prop]) ? own[prop] : computed[prop]);
    const metrics: TextMetrics = {
      fontSize: pick("fontSize"),
      fontWeight: pick("fontWeight"),
      letterSpacing: pick("letterSpacing"),
      lineHeight: computed.lineHeight,
    };
    const styles = read(metrics, own);
    if (styles) writeTextStyles(store, [layer.id], styles);
    store.checkpoint();
    return;
  }
  store.edit((doc) => {
    for (const node of nodes) {
      const element = node && store.elements.get(node.id);
      if (!node || !element) continue;
      const styles = read(getComputedStyle(element), node.styles);
      if (styles) doc.updateStyles(node.id, styles);
    }
  });
}

/** Ctrl Shift < and >. */
export function stepFontSize(store: EditorStore, delta: number) {
  stepText(store, (cs) => ({ fontSize: Math.max(1, Math.round(Number.parseFloat(cs.fontSize)) + delta) }));
}

/** Alt Ctrl < and >. */
export function stepFontWeight(store: EditorStore, delta: number) {
  stepText(store, (cs) => ({
    fontWeight: Math.min(900, Math.max(100, (Number.parseInt(cs.fontWeight, 10) || 400) + delta * 100)),
  }));
}

/** Alt < and >: a tenth of a percent of the font size per step, matching the field's % display. */
export function stepLetterSpacing(store: EditorStore, delta: number) {
  stepText(store, (cs, own) => {
    const size = Number.parseFloat(cs.fontSize) || 16;
    const current = own.letterSpacing?.endsWith("em")
      ? Number.parseFloat(own.letterSpacing)
      : cs.letterSpacing === "normal"
        ? 0
        : (Number.parseFloat(cs.letterSpacing) || 0) / size;
    const next = Math.round((current + delta * 0.01) * 1000) / 1000;
    return { letterSpacing: next === 0 ? null : `${next}em` };
  });
}

/** Alt Shift < and >: line height in whole pixels. */
export function stepLineHeight(store: EditorStore, delta: number) {
  stepText(store, (cs) => {
    const size = Number.parseFloat(cs.fontSize) || 16;
    const current = cs.lineHeight === "normal" ? Math.round(size * 1.2) : Number.parseFloat(cs.lineHeight);
    return { lineHeight: `${Math.max(1, Math.round(current) + delta)}px` };
  });
}

/**
 * The text step a key asks for, or null: Ctrl Shift < > font size, Ctrl Alt < > weight, Alt < > letter spacing and
 * Alt Shift < > line height (by the key's position, so Alt's typed characters on a Mac don't matter).
 */
export function textStepKey(
  event: Pick<KeyboardEvent, "code" | "altKey" | "shiftKey">,
  mod: boolean,
): ((store: EditorStore) => void) | null {
  const delta = event.code === "Comma" ? -1 : event.code === "Period" ? 1 : 0;
  if (!delta) return null;
  if (mod && event.shiftKey && !event.altKey) return (store) => stepFontSize(store, delta);
  if (mod && event.altKey && !event.shiftKey) return (store) => stepFontWeight(store, delta);
  if (!mod && event.altKey && !event.shiftKey) return (store) => stepLetterSpacing(store, delta);
  if (!mod && event.altKey && event.shiftKey) return (store) => stepLineHeight(store, delta);
  return null;
}

export function setTextAlign(store: EditorStore, align: "left" | "center" | "right" | "justify") {
  const nodes = texts(store);
  if (!nodes.length) return;
  store.edit((doc) =>
    doc.updateStyles(
      nodes.map((node) => node?.id as string),
      { textAlign: align === "left" ? null : align },
    ),
  );
  store.checkpoint();
}

/**
 * Ctrl B, I and U on selected layers: on for all of them, or off when every word already has it (each run counts,
 * @straye/doc rich-text.ts). With characters selected in a text being typed into (focus in the inspector), only those.
 */
function toggleText(store: EditorStore, kind: "bold" | "italic" | "underline") {
  const nodes = texts(store).filter((node): node is NodeData => !!node);
  if (!nodes.length) return;
  const range = selectedRange(store);
  const layer = range ? store.node(range.id) : undefined;
  if (range && layer) {
    const patch = togglePatch(kind, layer, textPieces(layer, range));
    store.edit((doc) => doc.formatText(range.id, range.start, range.end, { styles: patch }));
    store.checkpoint();
    return;
  }
  const pieces = nodes.flatMap((node) => textPieces(node));
  const on =
    kind === "bold"
      ? pieces.every((node) => Number(node.styles.fontWeight ?? 400) >= 700)
      : kind === "italic"
        ? pieces.every((node) => node.styles.fontStyle === "italic")
        : pieces.every((node) => (node.styles.textDecorationLine ?? "").includes("underline"));
  const styles =
    kind === "bold"
      ? { fontWeight: on ? 400 : 700 }
      : kind === "italic"
        ? { fontStyle: on ? null : "italic" }
        : { textDecorationLine: on ? null : "underline", textDecoration: null };
  store.edit((doc) =>
    doc.updateStyles(
      nodes.map((node) => node.id),
      styles,
    ),
  );
  store.checkpoint();
}

/**
 * Ctrl Shift 8 and 7: bulleted or numbered paragraphs (@straye/doc rich-text.ts), on every paragraph of the selected
 * text layers, or those the selection touches in a text being typed into; off when all of them already are.
 */
export function toggleList(store: EditorStore, list: "bullet" | "ordered" | null) {
  const nodes = texts(store).filter((node): node is NodeData => !!node);
  if (!nodes.length) return;
  const kept = store.view.textRange;
  const range = store.view.editingText && kept?.id === store.view.editingText ? kept : null;
  const spans = nodes.map((node) =>
    range && range.id === node.id
      ? { node, start: range.start, end: range.end }
      : { node, start: 0, end: (node.text ?? "").length },
  );
  const on =
    list !== null &&
    spans.every(({ node, start, end }) => {
      const lines = textLines(nodeRuns(node));
      return linesIn(lines, start, end).every((i) => lines[i]?.block?.list === list);
    });
  store.edit((doc) => {
    for (const { node, start, end } of spans)
      doc.setTextBlocks(node.id, start, end, (current) =>
        on || list === null ? null : { list, ...(current?.indent ? { indent: current.indent } : {}) },
      );
  });
  store.checkpoint();
}

/** Ctrl B: bold, or back to regular when every selected word is already bold or heavier. */
export function toggleBold(store: EditorStore) {
  toggleText(store, "bold");
}

/** Ctrl I: italic, or back to upright when every selected word is already italic. */
export function toggleItalic(store: EditorStore) {
  toggleText(store, "italic");
}

/** Ctrl U: underline, or none when every selected word is already underlined. */
export function toggleUnderline(store: EditorStore) {
  toggleText(store, "underline");
}

// ---- Styles clipboard ----

/** What copy styles takes: everything but where the layer is and how big. */
const NOT_STYLE =
  /^(left|top|right|bottom|position|width|height|minWidth|maxWidth|minHeight|maxHeight|flexGrow|flexShrink|flexBasis|alignSelf|order|zIndex)$/;

let copiedStyles: Styles | null = null;

/** Alt Ctrl C. */
export function copyStyles(store: EditorStore): boolean {
  const node = store.node(store.view.selection[0]);
  if (!node) return false;
  copiedStyles = Object.fromEntries(Object.entries(node.styles).filter(([prop]) => !NOT_STYLE.test(prop)));
  return true;
}

/** Alt Ctrl V: replaces the selection's styles (keeping their place and size) with the copied ones. */
export function pasteStyles(store: EditorStore): boolean {
  const styles = copiedStyles;
  const ids = store.view.selection.filter((id) => !store.isLocked(id));
  if (!styles || !ids.length) return false;
  store.edit((doc) => {
    for (const id of ids) {
      const node = store.node(id);
      if (!node) continue;
      const kept = Object.fromEntries(Object.entries(node.styles).filter(([prop]) => NOT_STYLE.test(prop)));
      doc.setStyles(id, { ...kept, ...styles });
    }
  });
  store.checkpoint();
  return true;
}

// ---- Eyedropper ----

type EyeDropperResult = { sRGBHex: string };
type EyeDropperApi = new () => { open: () => Promise<EyeDropperResult> };

/**
 * I: picks a colour from anywhere on screen (the browser's EyeDropper). With a selection it becomes the fill (text
 * colour for text); with nothing selected the hex is copied.
 */
export async function eyedropper(store: EditorStore): Promise<string | null> {
  const Picker = (window as unknown as { EyeDropper?: EyeDropperApi }).EyeDropper;
  if (!Picker) throw new Error("This browser has no eyedropper. Chrome and Edge do.");
  let result: EyeDropperResult;
  try {
    result = await new Picker().open();
  } catch {
    return null;
  }
  const hex = result.sRGBHex.toUpperCase();
  const ids = store.view.selection.filter((id) => !store.isLocked(id));
  if (!ids.length || store.view.readOnly) {
    await navigator.clipboard.writeText(hex);
    return `Copied ${hex}`;
  }
  store.edit((doc) => {
    for (const id of ids) {
      const node = store.node(id);
      if (!node) continue;
      if (node.type === "text") doc.updateStyles(id, { color: hex });
      else doc.updateStyles(id, { backgroundColor: hex });
    }
  });
  store.checkpoint();
  return null;
}

// ---- Swap fill and stroke ----

/**
 * Shift X: a layer's fill colour and stroke colour trade places. What counts as each follows the
 * layer: an SVG's paths swap their fill and stroke attributes, text swaps its colour with its text stroke, and a
 * frame or rectangle swaps its solid background with its border. A side that had nothing gets the other's colour
 * (a 1 px stroke, where the stroke is new) and the other side is emptied, so swapping twice gives back the start.
 */
export function swapFillAndStroke(store: EditorStore) {
  const ids = store.view.selection.filter((id) => !store.isLocked(id));
  if (!ids.length) return;
  store.edit((doc) => {
    for (const id of ids) {
      const node = store.node(id);
      if (!node) continue;
      if (node.type === "svg" && node.vector) {
        const next = cloneVectorNetwork(node.vector);
        const fill = next.regions[0]?.fill;
        const stroke = next.stroke;
        if (stroke && stroke !== "none") {
          next.regions = next.regions.length
            ? next.regions.map((region) => ({ ...region, fill: stroke }))
            : findEnclosedFaces(next).map((face, idx) => ({ id: `r${idx + 1}`, loops: [face.loop], fill: stroke }));
        } else {
          next.regions = [];
        }
        if (fill && fill !== "none") {
          next.stroke = fill;
          if (!next.strokeWidth) next.strokeWidth = 1;
        } else {
          delete next.stroke;
        }
        doc.setVectorNetwork(id, next, { refit: false });
      } else if (node.type === "svg" && node.svg) {
        doc.setSvg(id, swapSvgPaints(node.svg));
      } else if (node.type === "text") {
        const fill = node.styles.color ?? "#000000";
        const stroke = node.styles.WebkitTextStrokeColor;
        const width = px(node.styles.WebkitTextStrokeWidth) ?? 0;
        const hasStroke = !!stroke && width > 0;
        doc.updateStyles(id, {
          color: hasStroke ? stroke : "transparent",
          WebkitTextStrokeColor: fill === "transparent" ? null : fill,
          WebkitTextStrokeWidth: fill === "transparent" ? null : hasStroke ? width : 1,
          WebkitTextStroke: null,
        });
      } else {
        const fill = node.styles.backgroundColor ?? null;
        const border = readStroke(node.styles, "border");
        const styles: StyleInput = { backgroundColor: border?.color ?? null };
        Object.assign(
          styles,
          strokeStyles(
            "border",
            fill ? { width: border?.width ?? 1, style: border?.style ?? "solid", color: fill } : null,
          ),
        );
        doc.updateStyles(id, styles);
      }
    }
  });
  store.checkpoint();
}

/** Every path's fill and stroke attributes swapped; a stroke that appears gets a 1 unit width when it had none. */
export function swapSvgPaints(markup: string): string {
  let out = markup;
  svgPaths(markup).forEach((path, index) => {
    const fill = path.attrs.fill ?? "#000000";
    const stroke = path.attrs.stroke ?? "none";
    const attrs: Record<string, string | null> = { fill: stroke === "none" ? "none" : stroke };
    if (fill === "none") attrs.stroke = null;
    else {
      attrs.stroke = fill;
      if (!path.attrs["stroke-width"]) attrs["stroke-width"] = "1";
    }
    out = setSvgPathAttrs(out, index, attrs);
  });
  return out;
}

/** Shift F and Alt Ctrl G: the selection wrapped in a new frame. */
export const frameSelection = wrapInFrame;

/** Shift H / Shift V: toggles horizontal or vertical mirror on the editable selection. */
export function flipSelection(store: EditorStore, axis: "x" | "y") {
  const ids = store.view.selection.filter((id) => !store.isLocked(id));
  if (!ids.length) return;
  store.edit((doc) => {
    for (const id of ids) {
      const node = store.node(id);
      if (!node) continue;
      doc.setTransform([id], axis === "x" ? { flipX: !node.transform?.flipX } : { flipY: !node.transform?.flipY });
    }
  });
  store.checkpoint();
}
