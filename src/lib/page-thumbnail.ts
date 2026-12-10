import { THUMBNAIL_FORMAT } from "~/lib/thumbnails";

// The dashboard card's picture: the whole first page, not one artboard. Every visible top-level
// node keeps its place on the canvas, the group is zoomed to fit the card with a small margin and centred, on the
// page's background (or on nothing, so the card's own canvas colour shows, in light and dark alike). The editor
// (src/editor/thumbnails.ts) and the room's server capture (src/lib/server/mcp/browser.ts) share this math.

export { THUMBNAIL_FORMAT };

export type Rect = { x: number; y: number; width: number; height: number };
export type Fit = { scale: number; x: number; y: number };

/** The picture in CSS pixels, drawn at THUMBNAIL_DENSITY: 1280 by 800 WebP, sharp on a 2x screen at any card size. */
export const THUMBNAIL_BOX = { width: 640, height: 400 } as const;
export const THUMBNAIL_DENSITY = 2;
/** Space kept clear round the page's contents, in the box's CSS pixels. */
export const THUMBNAIL_MARGIN = 24;
/** A page holding one small thing shows it at twice its size at most, not blown up to fill the card. */
export const THUMBNAIL_MAX_ZOOM = 2;
/**
 * The most top-level nodes a picture draws. Beyond it the smallest are left out (at that zoom they are specks), so a
 * page of hundreds of artboards still draws in a moment. The page's extent still counts every node.
 */
export const THUMBNAIL_MAX_NODES = 60;

/** The smallest rectangle holding every rect with any size; null when there is none (an empty page). */
export function pageExtent(rects: Rect[]): Rect | null {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    if (!(rect.width > 0 || rect.height > 0)) continue;
    if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) continue;
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.width);
    bottom = Math.max(bottom, rect.y + rect.height);
  }
  if (left === Number.POSITIVE_INFINITY) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The transform that fits `extent` (canvas pixels) into the box with `margin` all round, centred: a canvas point p
 * lands at p * scale + (x, y). Apply it as `translate(x, y) scale(scale)` with the origin at the top left.
 */
export function fitExtent(
  extent: Rect,
  box: { width: number; height: number } = THUMBNAIL_BOX,
  margin = THUMBNAIL_MARGIN,
  maxZoom = THUMBNAIL_MAX_ZOOM,
): Fit {
  const room = { width: Math.max(1, box.width - 2 * margin), height: Math.max(1, box.height - 2 * margin) };
  const scale = Math.min(
    maxZoom,
    extent.width > 0 ? room.width / extent.width : Number.POSITIVE_INFINITY,
    extent.height > 0 ? room.height / extent.height : Number.POSITIVE_INFINITY,
  );
  return {
    scale,
    x: (box.width - extent.width * scale) / 2 - extent.x * scale,
    y: (box.height - extent.height * scale) / 2 - extent.y * scale,
  };
}

/**
 * Which nodes to draw, in their original (stacking) order: all of them up to `max`, otherwise the `max` largest.
 * Ties keep the earlier node.
 */
export function thumbnailNodes<T extends { area: number }>(entries: T[], max = THUMBNAIL_MAX_NODES): T[] {
  if (entries.length <= max) return entries;
  const keep = new Set(
    entries
      .map((entry, order) => ({ area: entry.area, order }))
      .sort((a, b) => b.area - a.area || a.order - b.order)
      .slice(0, max)
      .map((entry) => entry.order),
  );
  return entries.filter((_, order) => keep.has(order));
}

/** A CSS length in px as a number, or null for anything else ("fit-content", "50%", missing). */
export function pxValue(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^(-?\d+(?:\.\d+)?)(px)?$/.exec(value.trim());
  return match ? Number(match[1]) : null;
}
