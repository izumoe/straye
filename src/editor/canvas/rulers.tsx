import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type ManualGuide, type Rect, useEditor, useView } from "../store";

const RULER_SIZE = 20;
const STEPS = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000] as const;

/** Picks a major world-unit ruler interval so adjacent labels stay at least 60px apart on screen. */
export function rulerStep(zoom: number): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  for (const step of STEPS) {
    if (step * safeZoom >= 60) return step;
  }
  return 5000;
}

function drawRuler(
  canvas: HTMLCanvasElement,
  axis: "x" | "y",
  offset: number,
  zoom: number,
  highlight: { from: number; to: number } | null,
) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const targetW = Math.round(width * dpr);
  const targetH = Math.round(height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  const styles = getComputedStyle(canvas);
  const textColor = styles.getPropertyValue("--color-text-2").trim() || "#888";
  const lineColor = styles.getPropertyValue("--color-border").trim() || "rgba(128,128,128,0.25)";
  const accentColor = styles.getPropertyValue("--color-accent").trim() || "#2f74f2";

  const span = axis === "x" ? width : height;
  if (highlight) {
    const start = Math.max(0, highlight.from * zoom + offset - RULER_SIZE);
    const end = Math.min(span, highlight.to * zoom + offset - RULER_SIZE);
    if (end > start) {
      ctx.save();
      ctx.globalAlpha = 0.14;
      ctx.fillStyle = accentColor;
      if (axis === "x") ctx.fillRect(start, 0, end - start, height);
      else ctx.fillRect(0, start, width, end - start);
      ctx.restore();
    }
  }

  const step = rulerStep(zoom);
  const minor = step >= 10 ? step / 5 : step / 2;
  const worldMin = (RULER_SIZE - offset) / zoom;
  const worldMax = (RULER_SIZE + span - offset) / zoom;
  const firstMinor = Math.floor(worldMin / minor) * minor;

  ctx.strokeStyle = lineColor;
  ctx.fillStyle = textColor;
  ctx.font = "10px Inter, ui-sans-serif, system-ui, sans-serif";
  ctx.lineWidth = 1;

  for (let world = firstMinor; world <= worldMax + minor; world += minor) {
    const rounded = Math.round(world * 1000) / 1000;
    const isMajor = Math.abs(Math.round(rounded / step) * step - rounded) < 1e-4;
    const screen = Math.round(rounded * zoom + offset - RULER_SIZE) + 0.5;
    if (screen < -1 || screen > span + 1) continue;

    ctx.beginPath();
    if (axis === "x") {
      ctx.moveTo(screen, isMajor ? 5 : 13);
      ctx.lineTo(screen, height);
      ctx.stroke();
      if (isMajor) {
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(String(Math.round(rounded)), screen + 3, 2);
      }
    } else {
      ctx.moveTo(isMajor ? 5 : 13, screen);
      ctx.lineTo(width, screen);
      ctx.stroke();
      if (isMajor) {
        ctx.save();
        ctx.translate(2, screen + 3);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = "right";
        ctx.textBaseline = "top";
        ctx.fillText(String(Math.round(rounded)), 0, 0);
        ctx.restore();
      }
    }
  }
  ctx.restore();
}

export function RulersLayer() {
  const store = useEditor();
  const visible = useView((view) => view.settings.rulers);
  const hideUi = useView((view) => view.hideUi);
  const camera = useView((view) => view.camera);
  const selection = useView((view) => view.selection);
  const layoutTick = useView((view) => view.layoutTick);
  const manualGuides = useView((view) => view.manualGuides);
  const topCanvas = useRef<HTMLCanvasElement | null>(null);
  const leftCanvas = useRef<HTMLCanvasElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [sizeTick, setSizeTick] = useState(0);
  const [dragging, setDragging] = useState<{ id: string; axis: "x" | "y" } | null>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el || !visible) return;
    const ro = new ResizeObserver(() => setSizeTick((t) => t + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, [visible]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: repaints when sizeTick, layoutTick, or theme changes.
  useLayoutEffect(() => {
    if (!visible) return;
    let selBox: Rect | null = null;
    for (const id of selection) {
      const r = store.rect(id);
      if (!r) continue;
      if (!selBox) selBox = { ...r };
      else {
        const right = Math.max(selBox.x + selBox.width, r.x + r.width);
        const bottom = Math.max(selBox.y + selBox.height, r.y + r.height);
        selBox.x = Math.min(selBox.x, r.x);
        selBox.y = Math.min(selBox.y, r.y);
        selBox.width = right - selBox.x;
        selBox.height = bottom - selBox.y;
      }
    }
    if (topCanvas.current) {
      drawRuler(
        topCanvas.current,
        "x",
        camera.x,
        camera.zoom,
        selBox ? { from: selBox.x, to: selBox.x + selBox.width } : null,
      );
    }
    if (leftCanvas.current) {
      drawRuler(
        leftCanvas.current,
        "y",
        camera.y,
        camera.zoom,
        selBox ? { from: selBox.y, to: selBox.y + selBox.height } : null,
      );
    }
  }, [visible, camera, selection, layoutTick, sizeTick, store]);

  if (!visible || hideUi) return null;

  const worldFromPointer = (clientX: number, clientY: number, axis: "x" | "y") => {
    const w = store.toWorld(clientX, clientY);
    return Math.round(axis === "x" ? w.x : w.y);
  };

  const isInsideRuler = (clientX: number, clientY: number, axis: "x" | "y"): boolean => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return false;
    return axis === "y" ? clientY - rect.top < RULER_SIZE : clientX - rect.left < RULER_SIZE;
  };

  const upsertGuide = (guide: ManualGuide) => {
    store.set((view) => {
      const idx = view.manualGuides.findIndex((g) => g.id === guide.id);
      const next = [...view.manualGuides];
      if (idx >= 0) next[idx] = guide;
      else next.push(guide);
      return { manualGuides: next };
    });
  };

  const removeGuide = (id: string) => {
    store.set((view) => ({
      manualGuides: view.manualGuides.filter((g) => g.id !== id),
    }));
  };

  const startGuideDrag = (event: React.PointerEvent, axis: "x" | "y", existingId?: string) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const id = existingId ?? `g-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const at = worldFromPointer(event.clientX, event.clientY, axis);
    upsertGuide({ id, axis, at });
    setDragging({ id, axis });

    const onMove = (e: PointerEvent) => {
      upsertGuide({ id, axis, at: worldFromPointer(e.clientX, e.clientY, axis) });
    };
    const onUp = (e: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDragging(null);
      if (isInsideRuler(e.clientX, e.clientY, axis)) {
        removeGuide(id);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <div ref={rootRef} data-rulers className="pointer-events-none absolute inset-0 z-20 select-none">
      {/* Manual guides rendered across the canvas */}
      {manualGuides.map((guide) => {
        const pos = guide.axis === "x" ? guide.at * camera.zoom + camera.x : guide.at * camera.zoom + camera.y;
        const active = dragging?.id === guide.id;
        return (
          <div
            key={guide.id}
            role="separator"
            aria-orientation={guide.axis === "x" ? "vertical" : "horizontal"}
            title={`Guide at ${guide.at}px (drag to move, drag to ruler or double-click to remove)`}
            onPointerDown={(event) => startGuideDrag(event, guide.axis, guide.id)}
            onDoubleClick={(event) => {
              event.stopPropagation();
              removeGuide(guide.id);
            }}
            className="pointer-events-auto absolute"
            style={
              guide.axis === "x"
                ? { left: pos - 3, top: RULER_SIZE, bottom: 0, width: 7, cursor: "ew-resize" }
                : { top: pos - 3, left: RULER_SIZE, right: 0, height: 7, cursor: "ns-resize" }
            }
          >
            <div
              className="bg-accent"
              style={
                guide.axis === "x"
                  ? { width: 1, height: "100%", marginLeft: 3, opacity: active ? 1 : 0.75 }
                  : { height: 1, width: "100%", marginTop: 3, opacity: active ? 1 : 0.75 }
              }
            />
          </div>
        );
      })}

      {/* Corner square: click to clear all guides */}
      <button
        type="button"
        aria-label="Clear all guides"
        title={manualGuides.length ? `Clear ${manualGuides.length} guide(s)` : "Rulers on (Shift R)"}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => store.set({ manualGuides: [] })}
        className="pointer-events-auto absolute top-0 left-0 flex size-5 items-center justify-center border-r border-b border-border bg-card text-[9px] text-text-2 hover:text-text"
      >
        {manualGuides.length > 0 ? "×" : ""}
      </button>

      {/* Top horizontal ruler (drag down to pull a horizontal guide) */}
      <canvas
        ref={topCanvas}
        onPointerDown={(event) => startGuideDrag(event, "y")}
        onDoubleClick={(event) => event.stopPropagation()}
        className="pointer-events-auto absolute top-0 right-0 left-5 h-5 w-[calc(100%-20px)] cursor-ns-resize border-b border-border bg-card/95 backdrop-blur-xs"
      />

      {/* Left vertical ruler (drag right to pull a vertical guide) */}
      <canvas
        ref={leftCanvas}
        onPointerDown={(event) => startGuideDrag(event, "x")}
        onDoubleClick={(event) => event.stopPropagation()}
        className="pointer-events-auto absolute top-5 bottom-0 left-0 h-[calc(100%-20px)] w-5 cursor-ew-resize border-r border-border bg-card/95 backdrop-blur-xs"
      />
    </div>
  );
}
