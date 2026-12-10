import { px } from "@straye/doc";
import { useLayoutEffect, useRef, useState } from "react";
import { type Camera, type EditorStore, type Rect, useEditor, useViewField } from "../store";
import { placed } from "./commands";

// On-canvas Smart Selection spacing handles: when 3+ placed layers form a single evenly spaced row or column,
// hovering or dragging any gap pill adjusts the shared gap between all items simultaneously.

const PINK = "#F2366B";
const MIN_GAP_SCREEN = 6;
const MAX_GAP_DRIFT = 2;

export type SmartSpacingMatch = {
  axis: "x" | "y";
  orderedIds: string[];
  gap: number;
  zones: { key: string; rect: Rect }[];
};

export function detectSmartSpacing(
  items: { id: string; rect: Rect }[],
  zoom: number,
  ignoreMinGap = false,
): SmartSpacingMatch | null {
  if (items.length < 3) return null;

  for (const axis of ["x", "y"] as const) {
    const sorted = [...items].sort((a, b) =>
      axis === "x" ? a.rect.x - b.rect.x || a.rect.y - b.rect.y : a.rect.y - b.rect.y || a.rect.x - b.rect.x,
    );
    const gaps: number[] = [];
    const zones: { key: string; rect: Rect }[] = [];
    let valid = true;

    for (let i = 0; i + 1 < sorted.length; i++) {
      const a = sorted[i]?.rect;
      const b = sorted[i + 1]?.rect;
      if (!a || !b) {
        valid = false;
        break;
      }
      const crossOverlap =
        axis === "x"
          ? Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
          : Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      if (crossOverlap <= 0) {
        valid = false;
        break;
      }
      const start = axis === "x" ? a.x + a.width : a.y + a.height;
      const end = axis === "x" ? b.x : b.y;
      const gap = end - start;
      if (gap < 0) {
        valid = false;
        break;
      }
      gaps.push(gap);
      zones.push({
        key: `smart-${i}`,
        rect:
          axis === "x"
            ? { x: start, y: Math.max(a.y, b.y), width: gap, height: crossOverlap }
            : { x: Math.max(a.x, b.x), y: start, width: crossOverlap, height: gap },
      });
    }

    if (!valid || !gaps.length) continue;
    const minGap = Math.min(...gaps);
    const maxGap = Math.max(...gaps);
    if (maxGap - minGap > MAX_GAP_DRIFT) continue;
    const gap = Math.round(gaps.reduce((sum, g) => sum + g, 0) / gaps.length);
    if (!ignoreMinGap && gap * zoom < MIN_GAP_SCREEN) continue;

    return { axis, orderedIds: sorted.map((item) => item.id), gap, zones };
  }

  return null;
}

type Measured = {
  axis: "x" | "y";
  orderedIds: string[];
  gap: number;
  starts: number[];
  styleStarts: number[];
  sizes: number[];
  zones: { key: string; rect: Rect }[];
};

type SmartDrag = {
  pointerId: number;
  key: string;
  start: { x: number; y: number };
  baseGap: number;
  starts: number[];
  styleStarts: number[];
  sizes: number[];
  orderedIds: string[];
  axis: "x" | "y";
};

function toScreen(rect: Rect, camera: Camera): Rect {
  return {
    x: rect.x * camera.zoom + camera.x,
    y: rect.y * camera.zoom + camera.y,
    width: rect.width * camera.zoom,
    height: rect.height * camera.zoom,
  };
}

function measure(store: EditorStore, ignoreMinGap: boolean): Measured | null {
  const view = store.view;
  if (view.selection.length < 3 || view.readOnly || view.tool !== "move" || view.editingText || view.pathEdit)
    return null;
  const placedIds = placed(store, view.selection);
  if (placedIds.length !== view.selection.length) return null;

  const rects = new Map<string, Rect>();
  const items: { id: string; rect: Rect }[] = [];
  for (const id of placedIds) {
    const rect = store.rect(id);
    if (!rect) return null;
    rects.set(id, rect);
    items.push({ id, rect });
  }
  const match = detectSmartSpacing(items, view.camera.zoom, ignoreMinGap);
  if (!match) return null;

  return {
    axis: match.axis,
    orderedIds: match.orderedIds,
    gap: match.gap,
    starts: match.orderedIds.map((id) => {
      const r = rects.get(id) as Rect;
      return match.axis === "x" ? r.x : r.y;
    }),
    styleStarts: match.orderedIds.map((id) => {
      const styles = store.node(id)?.styles;
      return match.axis === "x" ? (px(styles?.left) ?? 0) : (px(styles?.top) ?? 0);
    }),
    sizes: match.orderedIds.map((id) => {
      const r = rects.get(id) as Rect;
      return match.axis === "x" ? r.width : r.height;
    }),
    zones: match.zones.map((zone) => ({ key: zone.key, rect: toScreen(zone.rect, view.camera) })),
  };
}

export function SmartSpacingHandles() {
  const store = useEditor();
  const selection = useViewField("selection");
  const tool = useViewField("tool");
  const readOnly = useViewField("readOnly");
  const editingText = useViewField("editingText");
  const pathEdit = useViewField("pathEdit");
  const camera = useViewField("camera");
  const layoutTick = useViewField("layoutTick");
  const marquee = useViewField("marquee");
  const ghost = useViewField("ghost");
  const draft = useViewField("draft");
  const panning = useViewField("panning");
  const busy = !!(marquee || ghost || draft || panning);

  const [measured, setMeasured] = useState<Measured | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<SmartDrag | null>(null);

  const finishDrag = (pointerId?: number) => {
    const current = drag.current;
    if (!current || (pointerId !== undefined && current.pointerId !== pointerId)) return;
    drag.current = null;
    setHover(null);
    store.checkpoint();
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: view-field hooks drive re-measurement when geometry changes.
  useLayoutEffect(() => {
    const next = busy ? null : measure(store, Boolean(drag.current));
    if (drag.current && (!next || next.orderedIds.join(",") !== drag.current.orderedIds.join(","))) {
      drag.current = null;
      setHover(null);
      store.checkpoint();
    }
    setMeasured((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
  }, [store, selection, tool, readOnly, editingText, pathEdit, camera, layoutTick, busy]);

  if (!measured || busy) return null;

  const zoom = camera.zoom;
  const vertical = measured.axis === "x";

  return (
    <>
      {measured.zones.map((zone) => {
        const active = hover === zone.key || drag.current?.key === zone.key;
        const grabWidth = Math.min(zone.rect.width, vertical ? 8 : 24);
        const grabHeight = Math.min(zone.rect.height, vertical ? 24 : 8);
        return (
          <div
            key={zone.key}
            data-smart-spacing-zone={zone.key}
            className="pointer-events-none absolute"
            style={{
              left: zone.rect.x,
              top: zone.rect.y,
              width: zone.rect.width,
              height: zone.rect.height,
              background: active ? "rgb(242 54 107 / 0.16)" : undefined,
            }}
          >
            <div
              data-smart-spacing-handle={zone.key}
              className="pointer-events-auto absolute"
              style={{
                left: (zone.rect.width - grabWidth) / 2,
                top: (zone.rect.height - grabHeight) / 2,
                width: grabWidth,
                height: grabHeight,
                cursor: vertical ? "ew-resize" : "ns-resize",
              }}
              onPointerEnter={() => setHover(zone.key)}
              onPointerLeave={() => setHover((current) => (current === zone.key ? null : current))}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.stopPropagation();
                event.preventDefault();
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                  // Synthetic pointers in tests cannot be captured.
                }
                store.checkpoint();
                drag.current = {
                  pointerId: event.pointerId,
                  key: zone.key,
                  start: { x: event.clientX, y: event.clientY },
                  baseGap: measured.gap,
                  starts: measured.starts,
                  styleStarts: measured.styleStarts,
                  sizes: measured.sizes,
                  orderedIds: measured.orderedIds,
                  axis: measured.axis,
                };
              }}
              onPointerMove={(event) => {
                const state = drag.current;
                if (!state || state.pointerId !== event.pointerId || state.key !== zone.key) return;
                if (!(event.buttons & 1)) {
                  finishDrag(event.pointerId);
                  return;
                }
                const delta =
                  (state.axis === "x" ? event.clientX - state.start.x : event.clientY - state.start.y) / zoom;
                const nextGap = Math.max(0, Math.round(state.baseGap + delta));
                store.edit((doc) => {
                  let cursor = (state.starts[0] ?? 0) + (state.sizes[0] ?? 0) + nextGap;
                  for (let i = 1; i < state.orderedIds.length; i++) {
                    const id = state.orderedIds[i] as string;
                    const deltaFromStart = cursor - (state.starts[i] ?? 0);
                    const nextStyle = Math.round(((state.styleStarts[i] ?? 0) + deltaFromStart) * 100) / 100;
                    const node = store.node(id);
                    const needsAbsolute =
                      node &&
                      node.parentId !== null &&
                      node.styles.position !== "absolute" &&
                      Math.abs(deltaFromStart) > 0;
                    doc.updateStyles(
                      id,
                      state.axis === "x"
                        ? { left: nextStyle, ...(needsAbsolute ? { position: "absolute" } : {}) }
                        : { top: nextStyle, ...(needsAbsolute ? { position: "absolute" } : {}) },
                    );
                    cursor += (state.sizes[i] ?? 0) + nextGap;
                  }
                });
              }}
              onPointerUp={(event) => finishDrag(event.pointerId)}
              onPointerCancel={(event) => finishDrag(event.pointerId)}
              onLostPointerCapture={(event) => finishDrag(event.pointerId)}
            >
              <span
                className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
                style={{
                  width: vertical ? 2 : Math.min(16, grabWidth),
                  height: vertical ? Math.min(16, grabHeight) : 2,
                  background: PINK,
                  opacity: active ? 1 : 0.6,
                }}
              />
            </div>
            {active && (
              <span
                className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[5px] px-1.5 py-[3px] font-mono text-[11px] leading-[14px] font-medium whitespace-nowrap text-white"
                style={{ background: PINK }}
              >
                Gap {measured.gap}
              </span>
            )}
          </div>
        );
      })}
    </>
  );
}
