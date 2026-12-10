import { px, type StyleInput } from "@straye/doc";
import type { EditorStore, Guide, Line, Measure, Rect } from "../store";
import { quadOf } from "./geometry";

// Where things land: the frame under the pointer, the index inside a flex parent, and snapping to the edges and
// centres of the parent and siblings. All in world coordinates.

export type Axis = "x" | "y";

export function mainAxis(store: EditorStore, frameId: string): Axis {
  const direction = store.node(frameId)?.styles.flexDirection ?? "row";
  return direction.startsWith("column") ? "y" : "x";
}

/** The deepest frame under a client point that could take children, skipping `exclude` and what is inside it. */
export function frameAt(
  store: EditorStore,
  clientX: number,
  clientY: number,
  exclude: ReadonlySet<string>,
): string | null {
  const elements = document.elementsFromPoint(clientX, clientY);
  for (const element of elements) {
    const holder = element.closest<HTMLElement>("[data-node-id]");
    if (!holder) continue;
    let id: string | null = holder.dataset.nodeId ?? null;
    while (id) {
      const node = store.node(id);
      if (!node || node.pageId !== store.view.pageId) break;
      const blocked = exclude.has(id) || store.ancestors(id).some((ancestor) => exclude.has(ancestor));
      // An instance and the layers inside it take no children of their own (they land in the instance's parent),
      // except its slots, which take the instance's own content.
      const sealed = (!!node.instance || !!node.source) && !(node.source && node.slot && !node.instance);
      if (!blocked && !sealed && node.type === "frame" && !store.isLocked(id)) return id;
      id = node.parentId;
    }
  }
  return null;
}

/** Where a point falls among a flex parent's children: the insertion index and the line to draw there. */
export function flexDrop(
  store: EditorStore,
  parentId: string,
  point: { x: number; y: number },
  exclude: ReadonlySet<string>,
): { index: number; line: Line | null } {
  const axis = mainAxis(store, parentId);
  const reverse = (store.node(parentId)?.styles.flexDirection ?? "").endsWith("reverse");
  const siblings = store.childIds(parentId).filter((id) => !exclude.has(id) && !store.node(id)?.hidden);
  const placed = siblings.filter((id) => store.inFlow(id) || !store.node(id)?.styles.position);
  const rects = placed.map((id) => ({ id, rect: store.rect(id) })).filter((entry) => entry.rect) as {
    id: string;
    rect: Rect;
  }[];
  const parentRect = store.rect(parentId);
  const coordinate = axis === "x" ? point.x : point.y;

  let slot = rects.length;
  for (let i = 0; i < rects.length; i++) {
    const rect = (rects[i] as { rect: Rect }).rect;
    const middle = axis === "x" ? rect.x + rect.width / 2 : rect.y + rect.height / 2;
    if (reverse ? coordinate > middle : coordinate < middle) {
      slot = i;
      break;
    }
  }
  const before = rects[slot - 1]?.rect;
  const after = rects[slot]?.rect;
  // The index counts every sibling, so map the slot back through the full list.
  const anchor = rects[slot]?.id;
  const allSiblings = store.childIds(parentId).filter((id) => !exclude.has(id));
  const index = anchor ? allSiblings.indexOf(anchor) : allSiblings.length;

  let line: Line | null = null;
  if (parentRect) {
    if (axis === "x") {
      const at =
        before && after
          ? (before.x + before.width + after.x) / 2
          : after
            ? after.x - 2
            : before
              ? before.x + before.width + 2
              : parentRect.x + 8;
      const reference = after ?? before;
      const y1 = reference ? reference.y : parentRect.y + 8;
      const y2 = reference ? reference.y + reference.height : parentRect.y + parentRect.height - 8;
      line = { x1: at, y1, x2: at, y2 };
    } else {
      const at =
        before && after
          ? (before.y + before.height + after.y) / 2
          : after
            ? after.y - 2
            : before
              ? before.y + before.height + 2
              : parentRect.y + 8;
      const reference = after ?? before;
      const x1 = reference ? reference.x : parentRect.x + 8;
      const x2 = reference ? reference.x + reference.width : parentRect.x + parentRect.width - 8;
      line = { x1, y1: at, x2, y2: at };
    }
  }
  return { index: Math.max(0, index), line };
}

/** The padding box origin of a frame in world coordinates: where left: 0, top: 0 of a placed child sits. */
export function contentOrigin(store: EditorStore, frameId: string): { x: number; y: number } | null {
  const rect = store.rect(frameId);
  const element = store.elements.get(frameId);
  if (!rect || !element) return null;
  // A boolean group's children sit in their own space, offset from the group's box (the result's bounds).
  const group = store.node(frameId)?.boolean;
  if (group) return { x: rect.x - group.x, y: rect.y - group.y };
  const computed = getComputedStyle(element);
  return {
    x: rect.x + (Number.parseFloat(computed.borderLeftWidth) || 0),
    y: rect.y + (Number.parseFloat(computed.borderTopWidth) || 0),
  };
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Moves nodes into `target` (a frame, or the page when null), keeping each where it appears on screen when it lands
 * as a placed child, or at `index` when the target is a flex parent.
 */
export function placeNodes(
  store: EditorStore,
  ids: string[],
  target: string | null,
  options: { index?: number; rects: Map<string, Rect>; absolute?: boolean },
) {
  // `absolute`: Ctrl held while dropping into a flex frame keeps the nodes placed, out of the flow.
  const flex = target !== null && store.isLayoutParent(target) && !options.absolute;
  const origin = target ? contentOrigin(store, target) : { x: 0, y: 0 };
  // Record each node's unrotated CSS dimensions before reparenting so rotated AABBs stay centered where drawn.
  const sizes = new Map<string, { width: number; height: number }>();
  for (const id of ids) {
    const rect = options.rects.get(id);
    if (!rect) continue;
    const quad = quadOf(store, id);
    if (quad) {
      sizes.set(id, { width: quad.width, height: quad.height });
    } else {
      const node = store.node(id);
      sizes.set(id, {
        width: px(node?.styles.width) ?? rect.width,
        height: px(node?.styles.height) ?? rect.height,
      });
    }
  }
  store.edit((doc) => {
    doc.moveNodes(ids, { parentId: target, pageId: store.view.pageId, index: options.index });
    for (const id of ids) {
      const rect = options.rects.get(id);
      const styles: StyleInput = {};
      if (flex) {
        styles.position = null;
        styles.left = null;
        styles.top = null;
      } else if (rect && origin) {
        const size = sizes.get(id);
        const x = size ? rect.x + rect.width / 2 - size.width / 2 : rect.x;
        const y = size ? rect.y + rect.height / 2 - size.height / 2 : rect.y;
        styles.position = target === null ? null : "absolute";
        styles.left = round2(x - origin.x);
        styles.top = round2(y - origin.y);
      }
      doc.updateStyles(id, styles);
    }
  });
}

// ---- Snapping ----

type Candidate = { rect: Rect; inner?: boolean };

/** Rects a moving selection snaps to: its parent's box and its siblings, or the other top-level nodes. */
export function snapCandidates(store: EditorStore, ids: string[]): Candidate[] {
  const moving = new Set(ids);
  const first = store.node(ids[0]);
  if (!first) return [];
  const out: Candidate[] = [];
  const siblings = store
    .childIds(first.parentId, first.pageId)
    .filter((id) => !moving.has(id) && !store.node(id)?.hidden);
  for (const id of siblings) {
    const rect = store.rect(id);
    if (rect) out.push({ rect });
  }
  if (first.parentId) {
    const parent = store.rect(first.parentId);
    if (parent) out.push({ rect: parent, inner: true });
  }
  return out;
}

const edges = (rect: Rect, axis: Axis) =>
  axis === "x"
    ? [rect.x, rect.x + rect.width / 2, rect.x + rect.width]
    : [rect.y, rect.y + rect.height / 2, rect.y + rect.height];

/**
 * Snaps a rect to the candidates' edges and centres, each axis on its own, within `threshold` world units.
 * `movable` limits which of the rect's edges may snap (resizing moves one edge, not the centre).
 */
export function snapRect(
  rect: Rect,
  candidates: Candidate[],
  threshold: number,
  movable: { x: number[]; y: number[] } = { x: [0, 1, 2], y: [0, 1, 2] },
): { dx: number; dy: number; guides: Guide[] } {
  const result = { dx: 0, dy: 0, guides: [] as Guide[] };
  for (const axis of ["x", "y"] as const) {
    const mine = edges(rect, axis);
    let best: { diff: number } | null = null;
    for (const candidate of candidates) {
      for (const theirs of edges(candidate.rect, axis)) {
        for (const index of movable[axis]) {
          const diff = theirs - (mine[index] as number);
          if (Math.abs(diff) <= threshold && (!best || Math.abs(diff) < Math.abs(best.diff))) best = { diff };
        }
      }
    }
    if (!best) continue;
    if (axis === "x") result.dx = best.diff;
    else result.dy = best.diff;
  }
  const snapped = { ...rect, x: rect.x + result.dx, y: rect.y + result.dy };
  for (const axis of ["x", "y"] as const) {
    if ((axis === "x" ? result.dx : result.dy) === 0 && !alignedAnywhere(snapped, candidates, axis)) continue;
    const mine = edges(snapped, axis);
    for (const candidate of candidates) {
      for (const theirs of edges(candidate.rect, axis)) {
        if (!mine.some((value) => Math.abs(value - theirs) < 0.01)) continue;
        const [from, to] =
          axis === "x"
            ? [
                Math.min(snapped.y, candidate.rect.y),
                Math.max(snapped.y + snapped.height, candidate.rect.y + candidate.rect.height),
              ]
            : [
                Math.min(snapped.x, candidate.rect.x),
                Math.max(snapped.x + snapped.width, candidate.rect.x + candidate.rect.width),
              ];
        // One line per position: several aligned rects extend it instead of stacking copies.
        const same = result.guides.find((guide) => guide.axis === axis && Math.abs(guide.at - theirs) < 0.01);
        if (same) {
          same.from = Math.min(same.from, from);
          same.to = Math.max(same.to, to);
        } else result.guides.push({ axis, at: theirs, from, to });
      }
    }
  }
  return result;
}

function alignedAnywhere(rect: Rect, candidates: Candidate[], axis: Axis) {
  const mine = edges(rect, axis);
  return candidates.some((candidate) =>
    edges(candidate.rect, axis).some((theirs) => mine.some((value) => Math.abs(value - theirs) < 0.01)),
  );
}

/** Distances from a rect to its nearest neighbours (siblings, or the parent's inner edges) on each side. */
export function distances(rect: Rect, candidates: Candidate[]): Measure[] {
  const out: Measure[] = [];
  const cy = rect.y + rect.height / 2;
  const cx = rect.x + rect.width / 2;
  let left: number | null = null;
  let right: number | null = null;
  let top: number | null = null;
  let bottom: number | null = null;
  for (const { rect: other, inner } of candidates) {
    const overlapsY = other.y < rect.y + rect.height && rect.y < other.y + other.height;
    const overlapsX = other.x < rect.x + rect.width && rect.x < other.x + other.width;
    if (inner) {
      if (rect.x >= other.x) left = Math.max(left ?? Number.NEGATIVE_INFINITY, other.x);
      if (rect.x + rect.width <= other.x + other.width)
        right = Math.min(right ?? Number.POSITIVE_INFINITY, other.x + other.width);
      if (rect.y >= other.y) top = Math.max(top ?? Number.NEGATIVE_INFINITY, other.y);
      if (rect.y + rect.height <= other.y + other.height)
        bottom = Math.min(bottom ?? Number.POSITIVE_INFINITY, other.y + other.height);
      continue;
    }
    if (overlapsY && other.x + other.width <= rect.x)
      left = Math.max(left ?? Number.NEGATIVE_INFINITY, other.x + other.width);
    if (overlapsY && other.x >= rect.x + rect.width) right = Math.min(right ?? Number.POSITIVE_INFINITY, other.x);
    if (overlapsX && other.y + other.height <= rect.y)
      top = Math.max(top ?? Number.NEGATIVE_INFINITY, other.y + other.height);
    if (overlapsX && other.y >= rect.y + rect.height) bottom = Math.min(bottom ?? Number.POSITIVE_INFINITY, other.y);
  }
  if (left !== null && rect.x - left > 0.5) out.push({ axis: "x", at: cy, from: left, to: rect.x });
  if (right !== null && right - (rect.x + rect.width) > 0.5)
    out.push({ axis: "x", at: cy, from: rect.x + rect.width, to: right });
  if (top !== null && rect.y - top > 0.5) out.push({ axis: "y", at: cx, from: top, to: rect.y });
  if (bottom !== null && bottom - (rect.y + rect.height) > 0.5)
    out.push({ axis: "y", at: cx, from: rect.y + rect.height, to: bottom });
  return out;
}

/** A node's left and top as numbers, when it is placed with them. */
export function placedAt(store: EditorStore, id: string): { left: number; top: number } | null {
  const node = store.node(id);
  if (!node) return null;
  return { left: px(node.styles.left) ?? 0, top: px(node.styles.top) ?? 0 };
}
