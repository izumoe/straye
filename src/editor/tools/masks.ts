import type { NodeData, StyleInput } from "@straye/doc";
import { round2, unrotatedOrigin } from "../actions";
import type { EditorStore } from "../store";

export const MASK_STYLE_KEYS = [
  "clipPath",
  "maskImage",
  "WebkitMaskImage",
  "maskSize",
  "WebkitMaskSize",
  "maskRepeat",
  "WebkitMaskRepeat",
  "maskPosition",
  "WebkitMaskPosition",
  "maskMode",
] as const;

export const CLIP_PRESETS = [
  { id: "circle", label: "Circle", value: "circle(50% at 50% 50%)" },
  { id: "ellipse", label: "Ellipse", value: "ellipse(50% 50% at 50% 50%)" },
  { id: "inset", label: "Rounded rect", value: "inset(0px round 16px)" },
  { id: "triangle", label: "Triangle", value: "polygon(50% 0%, 0% 100%, 100% 100%)" },
  { id: "diamond", label: "Diamond", value: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)" },
  { id: "hexagon", label: "Hexagon", value: "polygon(25% 5%, 75% 5%, 100% 50%, 75% 95%, 25% 95%, 0% 50%)" },
  {
    id: "star",
    label: "Star",
    value: "polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)",
  },
] as const;

export const ALPHA_MASK_PRESETS = [
  { id: "fade-bottom", label: "Fade bottom", value: "linear-gradient(to bottom, black 60%, transparent 100%)" },
  { id: "fade-top", label: "Fade top", value: "linear-gradient(to top, black 60%, transparent 100%)" },
  {
    id: "fade-x",
    label: "Fade edges (H)",
    value: "linear-gradient(to right, transparent 0%, black 15%, black 85%, transparent 100%)",
  },
  {
    id: "fade-y",
    label: "Fade edges (V)",
    value: "linear-gradient(to bottom, transparent 0%, black 15%, black 85%, transparent 100%)",
  },
  { id: "vignette", label: "Radial vignette", value: "radial-gradient(circle, black 55%, transparent 100%)" },
] as const;

/**
 * Turns inline SVG markup into a scaling `url("data:image/svg+xml,...")` CSS alpha mask.
 * Closed `<path>` shapes whose fill is `none`/`transparent` (such as closed Pen drafts) get filled with `#000`
 * so the mask clips by interior area rather than only a thin stroke; open paths keep stroke-only masking.
 */
export function svgToMaskDataUrl(markup: string): string {
  let normalized = markup.replace(/<svg\b([^>]*)>/i, (_whole, attrs: string) => {
    let next = attrs;
    if (!/\bxmlns\s*=/i.test(next)) next += ' xmlns="http://www.w3.org/2000/svg"';
    if (/\bpreserveAspectRatio\s*=/i.test(next)) {
      next = next.replace(/\bpreserveAspectRatio\s*=\s*(["'])[^"']*\1/i, 'preserveAspectRatio="none"');
    } else {
      next += ' preserveAspectRatio="none"';
    }
    return `<svg${next}>`;
  });

  normalized = normalized.replace(/<path\b([^>]*)>/gi, (whole, attrs: string) => {
    const dMatch = /\bd\s*=\s*(["'])([\s\S]*?)\1/i.exec(attrs);
    if (!dMatch || !/[Zz]/.test(dMatch[2] ?? "")) return whole;
    if (/\bfill\s*=\s*(["'])(none|transparent)\1/i.test(attrs)) {
      return `<path${attrs.replace(/\bfill\s*=\s*(["'])(none|transparent)\1/i, 'fill="#000"')}>`;
    }
    if (!/\bfill\s*=/i.test(attrs)) {
      const selfClosing = attrs.endsWith("/");
      const body = selfClosing ? attrs.slice(0, -1) : attrs;
      return `<path${body} fill="#000"${selfClosing ? "/" : ""}>`;
    }
    return whole;
  });

  return `url("data:image/svg+xml,${encodeURIComponent(normalized.trim())}")`;
}

const RADIUS_KEYS = [
  "borderRadius",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomRightRadius",
  "borderBottomLeftRadius",
] as const;

export function maskStylesFromNode(node: NodeData): StyleInput {
  if (node.type === "svg" && node.svg) {
    const url = svgToMaskDataUrl(node.svg);
    return {
      overflow: "hidden",
      maskImage: url,
      WebkitMaskImage: url,
      maskSize: "100% 100%",
      WebkitMaskSize: "100% 100%",
      maskRepeat: "no-repeat",
      WebkitMaskRepeat: "no-repeat",
      maskPosition: "center",
      WebkitMaskPosition: "center",
    };
  }
  if (node.styles.clipPath || node.styles.maskImage || node.styles.WebkitMaskImage) {
    const carried: StyleInput = { overflow: "hidden" };
    for (const key of MASK_STYLE_KEYS) {
      if (node.styles[key]) carried[key] = node.styles[key];
    }
    return carried;
  }
  if (node.styles.backgroundImage && /gradient\(/i.test(node.styles.backgroundImage)) {
    const bg = node.styles.backgroundImage;
    return {
      overflow: "hidden",
      maskImage: bg,
      WebkitMaskImage: bg,
      maskSize: "100% 100%",
      WebkitMaskSize: "100% 100%",
      maskRepeat: "no-repeat",
      WebkitMaskRepeat: "no-repeat",
    };
  }
  const styles: StyleInput = { overflow: "hidden" };
  for (const key of RADIUS_KEYS) {
    if (node.styles[key]) styles[key] = node.styles[key];
  }
  return styles;
}

export function hasMask(nodes: NodeData[]): boolean {
  return nodes.some((node) => Boolean(node.styles.clipPath || node.styles.maskImage || node.styles.WebkitMaskImage));
}

function maskSiblings(store: EditorStore): string[] | null {
  if (store.view.readOnly) return null;
  const ids = store.view.selection;
  if (ids.length < 2) return null;
  const first = store.node(ids[0]);
  if (!first) return null;
  const eligible = ids.filter((id) => {
    const node = store.node(id);
    return (
      node && node.parentId === first.parentId && node.pageId === first.pageId && !node.source && !store.isLocked(id)
    );
  });
  if (eligible.length !== ids.length) return null;
  const siblingOrder = store.childIds(first.parentId, first.pageId);
  return [...eligible].sort((a, b) => siblingOrder.indexOf(a) - siblingOrder.indexOf(b));
}

export function canMaskSelection(store: EditorStore): boolean {
  return maskSiblings(store) !== null;
}

/**
 * Masks the selected sibling layers with the bottom-most selected layer (`Ctrl Alt M`):
 * wraps the masked layers into a CSS-native `"Mask"` frame matching the mask layer's bounds and
 * shape (`mask-image` for SVGs/gradients, `border-radius` + `overflow: hidden` for rectangles/frames),
 * then deletes the consumed mask shape.
 */
export function maskSelection(store: EditorStore): string | undefined {
  const ordered = maskSiblings(store);
  if (!ordered) return;
  const maskId = ordered[0];
  const targetIds = ordered.slice(1);
  if (!maskId || !targetIds.length) return;
  const maskNode = store.node(maskId);
  const maskRect = store.rect(maskId);
  if (!maskNode || !maskRect) return;

  const siblingOrder = store.childIds(maskNode.parentId, maskNode.pageId);
  const maskIndex = siblingOrder.indexOf(maskId);
  const parentFlex = store.isLayoutParent(maskNode.parentId);
  const origins = new Map(targetIds.map((id) => [id, unrotatedOrigin(store, id)] as const));
  const maskStyles = maskStylesFromNode(maskNode);

  store.checkpoint();
  const frameId = store.edit((doc) => {
    const styles: StyleInput = {
      width: Math.max(1, Math.round(maskRect.width)),
      height: Math.max(1, Math.round(maskRect.height)),
      ...maskStyles,
    };
    let frameX = maskRect.x;
    let frameY = maskRect.y;
    if (maskNode.parentId === null) {
      frameX = Math.round(maskRect.x);
      frameY = Math.round(maskRect.y);
      styles.left = frameX;
      styles.top = frameY;
    } else if (!parentFlex) {
      const origin = store.rect(maskNode.parentId);
      const relLeft = Math.round(maskRect.x - (origin?.x ?? 0));
      const relTop = Math.round(maskRect.y - (origin?.y ?? 0));
      styles.position = "absolute";
      styles.left = relLeft;
      styles.top = relTop;
      frameX = (origin?.x ?? 0) + relLeft;
      frameY = (origin?.y ?? 0) + relTop;
    }

    const id = doc.createNode(
      { type: "frame", name: "Mask", styles },
      {
        parentId: maskNode.parentId,
        pageId: maskNode.pageId,
        ...(maskIndex >= 0 ? { index: maskIndex } : {}),
      },
    );
    doc.moveNodes(targetIds, { parentId: id });
    for (const targetId of targetIds) {
      const pos = origins.get(targetId);
      if (!pos) continue;
      doc.updateStyles(targetId, {
        position: "absolute",
        left: round2(pos.x - frameX),
        top: round2(pos.y - frameY),
      });
    }
    doc.deleteNodes([maskId]);
    return id;
  });
  store.checkpoint();
  if (frameId) store.select([frameId]);
  return frameId;
}

export function applyClipPreset(store: EditorStore, cssValue: string): void {
  const ids = store.view.selection;
  if (!ids.length || store.view.readOnly) return;
  const clearAlpha: StyleInput = {};
  for (const key of MASK_STYLE_KEYS) {
    if (key !== "clipPath") clearAlpha[key] = null;
  }
  store.checkpoint();
  store.edit((doc) => doc.updateStyles(ids, { ...clearAlpha, clipPath: cssValue }));
  store.checkpoint();
}

export function applyAlphaMask(store: EditorStore, cssValue: string): void {
  const ids = store.view.selection;
  if (!ids.length || store.view.readOnly) return;
  store.checkpoint();
  store.edit((doc) => {
    for (const id of ids) {
      const node = store.node(id);
      const size = node?.styles.maskSize ?? "100% 100%";
      doc.updateStyles(id, {
        clipPath: null,
        maskImage: cssValue,
        WebkitMaskImage: cssValue,
        maskSize: size,
        WebkitMaskSize: size,
        maskRepeat: node?.styles.maskRepeat ?? "no-repeat",
        WebkitMaskRepeat: node?.styles.WebkitMaskRepeat ?? "no-repeat",
        maskPosition: node?.styles.maskPosition ?? "center",
        WebkitMaskPosition: node?.styles.WebkitMaskPosition ?? "center",
      });
    }
  });
  store.checkpoint();
}

export function clearMask(store: EditorStore): void {
  const ids = store.view.selection;
  if (!ids.length || store.view.readOnly) return;
  const cleared: StyleInput = {};
  for (const key of MASK_STYLE_KEYS) cleared[key] = null;
  store.checkpoint();
  store.edit((doc) => doc.updateStyles(ids, cleared));
  store.checkpoint();
}
