import type { StyleInput } from "@straye/doc";
import { useLayoutEffect, useRef, useState } from "react";
import { type Point, type Quad, quadOf } from "../canvas/geometry";
import { cornerRadii } from "../panels/layout-sections";
import { type EditorStore, useEditor, useViewField } from "../store";

// On-canvas corner radius handles: dragging a selected frame or rectangle's corner dot adjusts all four radii
// uniformly, or holds Alt to adjust only the dragged corner.

export type CornerIndex = 0 | 1 | 2 | 3;

export const MIN_RADIUS_BOX = 40;
export const MIN_RADIUS_INSET = 14;

const CORNER_SIGNS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];

const CORNER_LABELS = ["TL", "TR", "BR", "BL"] as const;

export type RadiusHandlePosition = { index: CornerIndex; x: number; y: number };

export function radiusHandlePositions(
  screenQuad: Quad,
  worldWidth: number,
  worldHeight: number,
  radii: [number, number, number, number],
  zoom: number,
): RadiusHandlePosition[] {
  if (screenQuad.width < MIN_RADIUS_BOX || screenQuad.height < MIN_RADIUS_BOX) return [];
  const max = Math.floor(Math.min(worldWidth, worldHeight) / 2);
  const rad = (screenQuad.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return CORNER_SIGNS.map(([sx, sy], i) => {
    const index = i as CornerIndex;
    const screenInset = Math.min(
      Math.min(screenQuad.width, screenQuad.height) / 2,
      Math.max(MIN_RADIUS_INSET, Math.min(radii[index], max) * zoom),
    );
    const lx = sx * (screenQuad.width / 2 - screenInset);
    const ly = sy * (screenQuad.height / 2 - screenInset);
    return {
      index,
      x: screenQuad.cx + lx * cos - ly * sin,
      y: screenQuad.cy + lx * sin + ly * cos,
    };
  });
}

export function radiusFromDrag(
  angleDeg: number,
  worldWidth: number,
  worldHeight: number,
  index: CornerIndex,
  start: Point,
  current: Point,
  startRadius: number,
  zoom: number,
): number {
  const rad = (-angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const sdx = current.x - start.x;
  const sdy = current.y - start.y;
  const dx = (sdx * cos - sdy * sin) / zoom;
  const dy = (sdx * sin + sdy * cos) / zoom;
  const [sx, sy] = CORNER_SIGNS[index] ?? [-1, -1];
  const delta = (-sx * dx + -sy * dy) / 2;
  const max = Math.floor(Math.min(worldWidth, worldHeight) / 2);
  return Math.max(0, Math.min(max, Math.round(startRadius + delta)));
}

export function formatRadiusStyles(radii: [number, number, number, number]): StyleInput {
  const borderRadius = radii.every((n) => n === 0)
    ? null
    : radii.every((n) => n === radii[0])
      ? radii[0]
      : radii.map((n) => `${n}px`).join(" ");
  return {
    borderTopLeftRadius: null,
    borderTopRightRadius: null,
    borderBottomRightRadius: null,
    borderBottomLeftRadius: null,
    borderRadius,
  };
}

type Measured = {
  id: string;
  quad: Quad;
  radii: [number, number, number, number];
  handles: RadiusHandlePosition[];
};

type RadiusDrag = {
  id: string;
  pointerId: number;
  corner: CornerIndex;
  start: Point;
  startRadii: [number, number, number, number];
  worldWidth: number;
  worldHeight: number;
  angle: number;
};

function measure(store: EditorStore): Measured | null {
  const view = store.view;
  const [id] = view.selection;
  const node = store.node(id);
  if (!id || !node || view.selection.length !== 1 || view.readOnly || store.isLocked(id)) return null;
  if ((node.type !== "frame" && node.type !== "rectangle") || view.tool !== "move" || view.editingText || view.pathEdit)
    return null;
  const rawRadii = cornerRadii(node.styles);
  if (rawRadii.some((value) => value === null)) return null;
  const radii = rawRadii as [number, number, number, number];
  const quad = quadOf(store, id);
  if (!quad) return null;
  const { camera } = view;
  const screenQuad: Quad = {
    cx: quad.cx * camera.zoom + camera.x,
    cy: quad.cy * camera.zoom + camera.y,
    width: quad.width * camera.zoom,
    height: quad.height * camera.zoom,
    angle: quad.angle,
  };
  const handles = radiusHandlePositions(screenQuad, quad.width, quad.height, radii, camera.zoom);
  if (!handles.length) return null;
  return { id, quad, radii, handles };
}

export function RadiusHandles() {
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
  const [hover, setHover] = useState<CornerIndex | null>(null);
  const [active, setActive] = useState<{ corner: CornerIndex; alt: boolean } | null>(null);
  const drag = useRef<RadiusDrag | null>(null);

  const finishDrag = (pointerId?: number) => {
    const current = drag.current;
    if (!current || (pointerId !== undefined && current.pointerId !== pointerId)) return;
    drag.current = null;
    setActive(null);
    store.checkpoint();
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: view-field hooks drive re-measurement when geometry changes.
  useLayoutEffect(() => {
    const next = busy ? null : measure(store);
    if (drag.current && next?.id !== drag.current.id) {
      drag.current = null;
      setActive(null);
      store.checkpoint();
    }
    setMeasured((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
  }, [store, selection, tool, readOnly, editingText, pathEdit, camera, layoutTick, busy]);

  if (!measured || busy) return null;

  const badgeCorner = active?.corner ?? hover;
  const badgeHandle = badgeCorner !== null ? measured.handles[badgeCorner] : undefined;

  return (
    <>
      {measured.handles.map((handle) => {
        const highlighted = badgeCorner === handle.index;
        return (
          <div
            key={handle.index}
            data-radius-handle={handle.index}
            className="pointer-events-auto absolute flex size-4 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center"
            style={{ left: handle.x, top: handle.y }}
            onPointerEnter={(event) => {
              setHover(handle.index);
              if (!drag.current) setActive(null);
              else setActive({ corner: handle.index, alt: event.altKey });
            }}
            onPointerLeave={() => setHover((current) => (current === handle.index ? null : current))}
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
                id: measured.id,
                pointerId: event.pointerId,
                corner: handle.index,
                start: { x: event.clientX, y: event.clientY },
                startRadii: measured.radii,
                worldWidth: measured.quad.width,
                worldHeight: measured.quad.height,
                angle: measured.quad.angle,
              };
              setActive({ corner: handle.index, alt: event.altKey });
            }}
            onPointerMove={(event) => {
              const state = drag.current;
              if (!state || state.pointerId !== event.pointerId || state.corner !== handle.index) return;
              if (!(event.buttons & 1)) {
                finishDrag(event.pointerId);
                return;
              }
              const nextValue = radiusFromDrag(
                state.angle,
                state.worldWidth,
                state.worldHeight,
                state.corner,
                state.start,
                { x: event.clientX, y: event.clientY },
                state.startRadii[state.corner],
                camera.zoom,
              );
              const nextRadii: [number, number, number, number] = event.altKey
                ? ([...state.startRadii.map((v, idx) => (idx === state.corner ? nextValue : v))] as [
                    number,
                    number,
                    number,
                    number,
                  ])
                : [nextValue, nextValue, nextValue, nextValue];
              setActive({ corner: handle.index, alt: event.altKey });
              store.edit((doc) => doc.updateStyles(state.id, formatRadiusStyles(nextRadii)));
            }}
            onPointerUp={(event) => finishDrag(event.pointerId)}
            onPointerCancel={(event) => finishDrag(event.pointerId)}
            onLostPointerCapture={(event) => finishDrag(event.pointerId)}
          >
            <div
              className="size-2 rounded-full border-[1.5px] border-accent bg-white shadow-sm transition-transform duration-100"
              style={{ transform: highlighted ? "scale(1.25)" : undefined }}
            />
          </div>
        );
      })}
      {badgeCorner !== null && badgeHandle && (
        <div
          className="pointer-events-none absolute whitespace-nowrap rounded-[5px] bg-accent px-1.5 py-[2px] font-mono text-[11px] leading-[14px] font-medium text-white shadow-sm"
          style={{ left: badgeHandle.x + 12, top: badgeHandle.y - 10 }}
        >
          {active?.alt ? `${CORNER_LABELS[badgeCorner]} ` : ""}
          {measured.radii[badgeCorner]}
        </div>
      )}
    </>
  );
}
