import { cloneVectorNetwork, px, type StyleInput } from "@straye/doc";
import type { EditorStore } from "../store";

const SCALABLE_STYLE_PROPS = [
  "width",
  "height",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "fontSize",
  "lineHeight",
  "letterSpacing",
  "borderRadius",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomRightRadius",
  "borderBottomLeftRadius",
  "padding",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "gap",
  "rowGap",
  "columnGap",
  "borderWidth",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "outlineWidth",
  "outlineOffset",
  "boxShadow",
  "textShadow",
] as const;

const OFFSET_STYLE_PROPS = ["left", "top", "right", "bottom"] as const;

function round2(n: number): number {
  const rounded = Math.round(n * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Scales every `px` number inside a CSS length/shorthand string, leaving relative units and colors untouched. */
export function scaleCssLength(value: string, factor: number): string {
  return value.replace(/(-?\d+(?:\.\d+)?)px\b/g, (_, num: string) => `${round2(Number(num) * factor)}px`);
}

/**
 * Proportionally scales the selected layers and their subtrees by `factor`:
 * dimensions, typography, radii, padding/gaps, child offsets, and vector network coordinates/strokeWidth.
 */
export function scaleNodeTree(store: EditorStore, ids: string[], factor: number): boolean {
  if (!Number.isFinite(factor) || factor <= 0 || factor === 1 || ids.length === 0) return false;

  const selected = new Set(ids);
  const roots = ids.filter((id) => {
    const node = store.node(id);
    if (!node || store.isLocked(id)) return false;
    return !store.ancestors(id).some((anc) => selected.has(anc));
  });
  if (roots.length === 0) return false;

  let originX = Number.POSITIVE_INFINITY;
  let originY = Number.POSITIVE_INFINITY;
  if (roots.length > 1) {
    for (const id of roots) {
      const rect = store.rect(id);
      if (!rect) continue;
      originX = Math.min(originX, rect.x);
      originY = Math.min(originY, rect.y);
    }
  }
  const hasGroupOrigin = roots.length > 1 && Number.isFinite(originX) && Number.isFinite(originY);

  store.edit((doc) => {
    const walk = (id: string, isRoot: boolean) => {
      const node = store.node(id);
      if (!node) return;

      const patch: StyleInput = {};
      let hasStylePatch = false;

      for (const prop of SCALABLE_STYLE_PROPS) {
        const raw = node.styles[prop];
        if (typeof raw !== "string") continue;
        const scaled = scaleCssLength(raw, factor);
        if (scaled !== raw) {
          patch[prop] = scaled;
          hasStylePatch = true;
        }
      }

      if (!isRoot) {
        for (const prop of OFFSET_STYLE_PROPS) {
          const raw = node.styles[prop];
          if (typeof raw !== "string") continue;
          const scaled = scaleCssLength(raw, factor);
          if (scaled !== raw) {
            patch[prop] = scaled;
            hasStylePatch = true;
          }
        }
      } else if (hasGroupOrigin) {
        const left = px(node.styles.left);
        const top = px(node.styles.top);
        if (left !== null) {
          patch.left = round2(originX + (left - originX) * factor);
          hasStylePatch = true;
        }
        if (top !== null) {
          patch.top = round2(originY + (top - originY) * factor);
          hasStylePatch = true;
        }
      }

      if (node.vector) {
        const scaledNet = cloneVectorNetwork(node.vector);
        for (const v of scaledNet.vertices) {
          v.x = round2(v.x * factor);
          v.y = round2(v.y * factor);
        }
        for (const seg of scaledNet.segments) {
          if (seg.tangentStart) {
            seg.tangentStart.x = round2(seg.tangentStart.x * factor);
            seg.tangentStart.y = round2(seg.tangentStart.y * factor);
          }
          if (seg.tangentEnd) {
            seg.tangentEnd.x = round2(seg.tangentEnd.x * factor);
            seg.tangentEnd.y = round2(seg.tangentEnd.y * factor);
          }
        }
        if (typeof scaledNet.strokeWidth === "number") {
          scaledNet.strokeWidth = round2(scaledNet.strokeWidth * factor);
        }
        doc.setVectorNetwork(id, scaledNet);
      }

      if (hasStylePatch) doc.updateStyles(id, patch);

      for (const childId of store.childIds(id)) {
        walk(childId, false);
      }
    };

    for (const rootId of roots) walk(rootId, true);
  });
  store.checkpoint();
  return true;
}
