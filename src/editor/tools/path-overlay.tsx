import { Menu } from "@base-ui/react/menu";
import { type Anchor, paths as P, type SubPath, segmentCubic, type Vec, vertexMap } from "@straye/doc";
import { cn, Tooltip } from "@straye/ui";
import { useMemo } from "react";
import { ChevronDown, CloseIcon, MoveToolIcon, PenToolIcon } from "../icons";
import { editorMenuItemClass, editorPopupClass } from "../panels/controls";
import { type PathEdit, type PathEditMode, type PenDraft, useEditor, useView } from "../store";
import { outlineSelection } from "./booleans";
import {
  applyMatrix,
  canJoinSelected,
  finishPenDraft,
  handleAnchors,
  isEditableVector,
  joinSelectedPoints,
  readPathModels,
  reverseEditedPath,
  setPathEditMode,
  smoothSelectedPoints,
} from "./path-tools";
import { readSvgMatrix, vectorHandleVertexIds } from "./vector-edit";

// What the pen and path edit mode draw over the canvas, in screen space: the path in progress with a rubber band
// to the pointer, and for an SVG being edited its outline, points, control points, marquee, and vector toolbar.

const ACCENT = "var(--color-accent)";

/** Screen-space path data for a list of subpaths already mapped to screen coordinates. */
const toD = (subpaths: SubPath[]) => P.serializePath(subpaths);

export function PathOverlay() {
  const store = useEditor();
  const pen = useView((view) => view.pen);
  const edit = useView((view) => view.pathEdit);
  const selection = useView((view) => view.selection);
  const tool = useView((view) => view.tool);
  const camera = useView((view) => view.camera);
  const penEnd = useView((view) => (view.tool === "pen" ? view.penEnd : null));
  const docTick = useView((view) => view.docTick);
  const layoutTick = useView((view) => view.layoutTick);

  const origin = store.viewportOrigin();
  const toScreen = (p: Vec): Vec => ({ x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y });
  const clientToLocal = (p: Vec): Vec => ({ x: p.x - origin.left, y: p.y - origin.top });

  const penTargetId = pen ? (pen.snapTarget ?? pen.appendTo?.id ?? pen.continues?.id ?? null) : null;
  const targetModels = useMemo(() => {
    void docTick;
    void layoutTick;
    void camera;
    return penTargetId ? readPathModels(store, penTargetId) : [];
  }, [store, penTargetId, docTick, layoutTick, camera]);

  let overlayId: string | null = !pen ? (edit?.id ?? null) : null;
  if (!pen && !overlayId && tool === "pen" && selection.length === 1) {
    const id = selection[0];
    if (store.node(id ?? "")?.pageId === store.view.pageId && isEditableVector(store, id)) overlayId = id ?? null;
  }
  const vectorNet = overlayId ? store.node(overlayId)?.vector : undefined;
  const models = useMemo(() => {
    void docTick;
    void layoutTick;
    void camera;
    return overlayId && !vectorNet ? readPathModels(store, overlayId) : [];
  }, [store, overlayId, vectorNet, docTick, layoutTick, camera]);

  if (pen) {
    const screen = pen.anchors.map((anchor): Anchor => {
      const out: Anchor = toScreen(anchor);
      if (anchor.in) out.in = toScreen(anchor.in);
      if (anchor.out) out.out = toScreen(anchor.out);
      return out;
    });
    const last = screen[screen.length - 1];
    const hover = pen.hover ? toScreen(pen.hover) : null;
    const first = screen[0];
    const closing = !!(hover && first && screen.length > 1 && Math.hypot(hover.x - first.x, hover.y - first.y) < 9);
    const snappedTarget = Boolean(
      hover &&
        !closing &&
        targetModels.some((model) =>
          model.subpaths.some((sub) =>
            sub.anchors.some((anchor) => {
              const at = clientToLocal(applyMatrix(model.matrix, anchor));
              return Math.hypot(at.x - hover.x, at.y - hover.y) < 9;
            }),
          ),
        ),
    );
    return (
      <>
        <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden>
          {targetModels.map((model) => {
            const onClient = P.transformPaths(model.subpaths, model.matrix);
            const local = P.translatePaths(onClient, -origin.left, -origin.top);
            return (
              <g key={model.index} opacity={0.55}>
                <path d={toD(local)} fill="none" stroke={ACCENT} strokeWidth={1.25} />
                {model.subpaths.flatMap((sub, subIndex) =>
                  sub.anchors.map((anchor, anchorIndex) => (
                    <Point
                      key={`t${subIndex}:${anchorIndex}`}
                      at={clientToLocal(applyMatrix(model.matrix, anchor))}
                      selected={false}
                    />
                  )),
                )}
              </g>
            );
          })}
          <path d={toD([{ anchors: screen, closed: false }])} fill="none" stroke={ACCENT} strokeWidth={1.5} />
          {last && hover && (
            <path
              d={toD([
                {
                  anchors: [
                    { ...last, in: undefined },
                    { x: hover.x, y: hover.y },
                  ],
                  closed: false,
                },
              ])}
              fill="none"
              stroke={ACCENT}
              strokeWidth={1}
              strokeDasharray="4 3"
            />
          )}
          {hover && snappedTarget && (
            <circle cx={hover.x} cy={hover.y} r={6} fill="none" stroke={ACCENT} strokeWidth={1.5} />
          )}
          {last?.in && <Handle anchor={last} at={last.in} />}
          {last?.out && <Handle anchor={last} at={last.out} />}
          {screen.map((anchor, i) => (
            <Point key={i} at={anchor} selected={i === screen.length - 1 || (closing && i === 0)} />
          ))}
        </svg>
        <PenBar pen={pen} />
      </>
    );
  }

  if (!overlayId && !penEnd) return null;

  const selectedRefs = edit?.id === overlayId ? edit.selected : [];
  const selectedVertexSet = new Set(edit?.id === overlayId ? (edit.selectedVertices ?? []) : []);
  const svgMatrix = overlayId && vectorNet ? readSvgMatrix(store, overlayId) : null;
  const withHandles = handleAnchors(models, selectedRefs);
  const isSelected = (path: number, sub: number, anchor: number) =>
    selectedRefs.some((ref) => ref.path === path && ref.sub === sub && ref.anchor === anchor);
  const endPoint = penEnd ? toScreen(penEnd) : null;

  return (
    <>
      <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden>
        {edit?.hoverFace && (edit.mode ?? "move") === "paint" && tool !== "pen" && (
          <polygon
            points={edit.hoverFace.polygon.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ")}
            fill={edit.hoverFace.filled ? "oklch(62.6% 0.193 26 / 0.18)" : "oklch(57.5% 0.207 260 / 0.22)"}
            stroke={edit.hoverFace.filled ? "var(--color-danger)" : ACCENT}
            strokeWidth={1.5}
          />
        )}
        {vectorNet && svgMatrix ? (
          <g>
            {(() => {
              const verts = vertexMap(vectorNet);
              const handleVerts = vectorHandleVertexIds(vectorNet, Array.from(selectedVertexSet));
              const compiled = vectorNet.segments.flatMap((seg) => {
                const c = segmentCubic(vectorNet, seg, verts);
                if (!c) return [];
                return [
                  {
                    seg,
                    line: c.line,
                    p0: clientToLocal(applyMatrix(svgMatrix, c.p0)),
                    p1: clientToLocal(applyMatrix(svgMatrix, c.p1)),
                    p2: clientToLocal(applyMatrix(svgMatrix, c.p2)),
                    p3: clientToLocal(applyMatrix(svgMatrix, c.p3)),
                  },
                ];
              });
              return (
                <>
                  {compiled.map(({ seg, line, p0, p1, p2, p3 }) => {
                    const d = line
                      ? `M${p0.x.toFixed(2)} ${p0.y.toFixed(2)}L${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`
                      : `M${p0.x.toFixed(2)} ${p0.y.toFixed(2)}C${p1.x.toFixed(2)} ${p1.y.toFixed(2)} ${p2.x.toFixed(2)} ${p2.y.toFixed(2)} ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`;
                    return <path key={seg.id} d={d} fill="none" stroke={ACCENT} strokeWidth={1.5} />;
                  })}
                  {compiled.map(({ seg, p0, p1, p2, p3 }) => (
                    <g key={`h${seg.id}`}>
                      {seg.tangentStart && handleVerts.has(seg.start) && <Handle anchor={p0} at={p1} />}
                      {seg.tangentEnd && handleVerts.has(seg.end) && <Handle anchor={p3} at={p2} />}
                    </g>
                  ))}
                  {vectorNet.vertices.map((v) => (
                    <Point
                      key={v.id}
                      at={clientToLocal(applyMatrix(svgMatrix, v))}
                      selected={selectedVertexSet.has(v.id)}
                    />
                  ))}
                </>
              );
            })()}
          </g>
        ) : (
          models.map((model) => {
            const onClient = P.transformPaths(model.subpaths, model.matrix);
            const local = P.translatePaths(onClient, -origin.left, -origin.top);
            return (
              <g key={model.index}>
                <path d={toD(local)} fill="none" stroke={ACCENT} strokeWidth={1.5} />
                {withHandles
                  .filter((ref) => ref.path === model.index)
                  .map((ref) => {
                    const anchor = model.subpaths[ref.sub]?.anchors[ref.anchor];
                    if (!anchor) return null;
                    const at = clientToLocal(applyMatrix(model.matrix, anchor));
                    return (
                      <g key={`h${ref.sub}:${ref.anchor}`}>
                        {anchor.in && <Handle anchor={at} at={clientToLocal(applyMatrix(model.matrix, anchor.in))} />}
                        {anchor.out && <Handle anchor={at} at={clientToLocal(applyMatrix(model.matrix, anchor.out))} />}
                      </g>
                    );
                  })}
                {model.subpaths.flatMap((sub, subIndex) =>
                  sub.anchors.map((anchor, anchorIndex) => (
                    <Point
                      key={`p${subIndex}:${anchorIndex}`}
                      at={clientToLocal(applyMatrix(model.matrix, anchor))}
                      selected={isSelected(model.index, subIndex, anchorIndex)}
                    />
                  )),
                )}
              </g>
            );
          })
        )}
        {endPoint && (
          <>
            <circle cx={endPoint.x} cy={endPoint.y} r={6} fill="none" stroke={ACCENT} strokeWidth={1.5} />
            <Point at={endPoint} selected />
          </>
        )}
        {edit?.hover && (edit.mode ?? "move") === "cut" && tool !== "pen" && (
          <g className="pointer-events-none">
            <circle
              cx={edit.hover.x}
              cy={edit.hover.y}
              r={7}
              fill="var(--color-card)"
              stroke="var(--color-danger, #ef4444)"
              strokeWidth={1.5}
            />
            <path
              d={`M${edit.hover.x - 2.75} ${edit.hover.y - 2.75}L${edit.hover.x + 2.75} ${edit.hover.y + 2.75}M${edit.hover.x + 2.75} ${edit.hover.y - 2.75}L${edit.hover.x - 2.75} ${edit.hover.y + 2.75}`}
              stroke="var(--color-danger, #ef4444)"
              strokeWidth={1.5}
              strokeLinecap="round"
            />
          </g>
        )}
        {edit?.hover && edit.hover.kind === "segment" && ((edit.mode ?? "move") !== "cut" || tool === "pen") && (
          <circle
            cx={edit.hover.x}
            cy={edit.hover.y}
            r={4}
            fill="#FFFFFF"
            stroke={ACCENT}
            strokeWidth={1.5}
            opacity={0.85}
          />
        )}
        {edit?.snapGuides?.map((guide, i) => (
          <line
            key={`sg${i}`}
            x1={guide.x1}
            y1={guide.y1}
            x2={guide.x2}
            y2={guide.y2}
            stroke={ACCENT}
            strokeWidth={1}
            strokeDasharray="3 3"
          />
        ))}
        {edit?.snapPoint && (
          <circle cx={edit.snapPoint.x} cy={edit.snapPoint.y} r={6.5} fill="none" stroke={ACCENT} strokeWidth={1.5} />
        )}
        {edit?.marquee && (
          <rect
            x={edit.marquee.x1}
            y={edit.marquee.y1}
            width={Math.max(1, edit.marquee.x2 - edit.marquee.x1)}
            height={Math.max(1, edit.marquee.y2 - edit.marquee.y1)}
            fill="rgb(59 130 246 / 0.12)"
            stroke={ACCENT}
            strokeWidth={1}
          />
        )}
      </svg>
      {edit && <VectorEditBar edit={edit} tool={tool} />}
    </>
  );
}

const barButtonClass = (active: boolean) =>
  cn(
    "flex h-7 items-center gap-1.5 rounded-[10px] px-2.5 text-[12.5px] leading-4 font-medium transition-[background,color,transform] duration-150 ease-[var(--ease-out)] select-none active:scale-[0.95] active:duration-75 motion-reduce:active:scale-100",
    active ? "bg-accent text-white" : "text-text-2 hover:bg-hover hover:text-text",
  );

const floatingBarClass = (toolbarPosition: string) =>
  cn(
    "pointer-events-auto absolute left-1/2 z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-[14px] bg-card/95 p-1 shadow-bar backdrop-blur-md",
    toolbarPosition === "bottom" ? "bottom-[68px]" : "bottom-5",
  );

function PenBar({ pen }: { pen: PenDraft }) {
  const store = useEditor();
  const toolbarPosition = useView((view) => view.settings.toolbarPosition);
  const count = pen.anchors.length;
  const canCommit = pen.continues ? count > pen.continues.count : count >= 2;
  const actionClass =
    "flex h-7 items-center rounded-[10px] px-2.5 text-[12.5px] leading-4 font-medium text-text-2 transition-colors select-none hover:bg-hover hover:text-text disabled:pointer-events-none disabled:opacity-40";

  return (
    <div data-pen-bar onPointerDown={(event) => event.stopPropagation()} className={floatingBarClass(toolbarPosition)}>
      <span className="px-2 font-mono text-[11px] leading-4 text-text-fade select-none">
        {count === 1 ? "1 pt" : `${count} pts`}
      </span>
      <div className="mx-0.5 h-5 w-px bg-border" />
      <Tooltip label="Close path and edit" side="top">
        <button
          type="button"
          disabled={count < 2}
          className={actionClass}
          onClick={() => finishPenDraft(store, true, { editAfter: true })}
        >
          Close
        </button>
      </Tooltip>
      <Tooltip label="Finish path and edit points" shortcut="Enter" side="top">
        <button
          type="button"
          disabled={!canCommit}
          className={cn(
            "flex h-7 items-center rounded-[10px] px-2.5 text-[12.5px] leading-4 font-medium transition-colors select-none disabled:pointer-events-none disabled:opacity-40",
            canCommit ? "bg-accent text-white hover:opacity-90" : "text-text-2",
          )}
          onClick={() => finishPenDraft(store, false, { editAfter: true })}
        >
          Edit
        </button>
      </Tooltip>
      <Tooltip label="Finish path" side="top">
        <button
          type="button"
          disabled={!canCommit}
          className={actionClass}
          onClick={() => finishPenDraft(store, false, { editAfter: false })}
        >
          Done
        </button>
      </Tooltip>
      <div className="mx-0.5 h-5 w-px bg-border" />
      <Tooltip label="Cancel draft" side="top">
        <button
          type="button"
          aria-label="Cancel path draft"
          className="flex size-7 items-center justify-center rounded-[10px] text-text-2 transition-colors hover:bg-hover hover:text-text"
          onClick={() => store.set({ pen: null, penEnd: null })}
        >
          <CloseIcon size={13} />
        </button>
      </Tooltip>
    </div>
  );
}

function VectorEditBar({ edit, tool }: { edit: PathEdit; tool: string }) {
  const store = useEditor();
  const toolbarPosition = useView((view) => view.settings.toolbarPosition);
  const mode: PathEditMode = edit.mode ?? "move";
  const inPen = tool === "pen";
  const canJoin = canJoinSelected(store);

  return (
    <div
      data-vector-bar
      onPointerDown={(event) => event.stopPropagation()}
      className={floatingBarClass(toolbarPosition)}
    >
      <Tooltip label="Move points" shortcut="V" side="top">
        <button
          type="button"
          className={barButtonClass(!inPen && mode === "move")}
          onClick={() => setPathEditMode(store, "move")}
        >
          <MoveToolIcon size={13} />
          Move
        </button>
      </Tooltip>
      <Tooltip label="Bend curves (or hold Ctrl)" shortcut="B" side="top">
        <button
          type="button"
          className={barButtonClass(!inPen && mode === "bend")}
          onClick={() => setPathEditMode(store, "bend")}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path d="M3 12C3 6.5 6.5 3.5 13 3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <circle cx="3" cy="12" r="1.5" fill="currentColor" />
            <circle cx="13" cy="3.5" r="1.5" fill="currentColor" />
          </svg>
          Bend
        </button>
      </Tooltip>
      <Tooltip label="Cut segments or points" shortcut="X" side="top">
        <button
          type="button"
          className={barButtonClass(!inPen && mode === "cut")}
          onClick={() => setPathEditMode(store, "cut")}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
            <circle cx="4.5" cy="11.5" r="1.75" stroke="currentColor" strokeWidth="1.3" />
            <circle cx="11.5" cy="11.5" r="1.75" stroke="currentColor" strokeWidth="1.3" />
            <path
              d="M5.7 10.2L11.5 3.5M10.3 10.2L4.5 3.5"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
          </svg>
          Cut
        </button>
      </Tooltip>
      <Tooltip label="Paint Bucket (fill regions)" shortcut="G" side="top">
        <button
          type="button"
          className={barButtonClass(!inPen && mode === "paint")}
          onClick={() => setPathEditMode(store, "paint")}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path
              d="M3 8.5 7.5 4l4 4L7 12.5a1.5 1.5 0 0 1-2.1 0L3 10.6a1.5 1.5 0 0 1 0-2.1Z"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinejoin="round"
            />
            <path d="M5.5 2.5 9 6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            <path d="M13 10.5c.8 1 .8 2 0 2.5s-1.6-.2-1.6-1c0-.6.6-1.1 1.6-1.5Z" fill="currentColor" />
          </svg>
          Paint
        </button>
      </Tooltip>
      <Tooltip label="Pen (continue or draw)" shortcut="P" side="top">
        <button type="button" className={barButtonClass(inPen)} onClick={() => store.set({ tool: "pen" })}>
          <PenToolIcon size={13} />
          Pen
        </button>
      </Tooltip>

      <div className="mx-0.5 h-5 w-px bg-border" />

      <Menu.Root>
        <Menu.Trigger className="flex h-7 items-center gap-1 rounded-[10px] px-2.5 text-[12.5px] leading-4 font-medium text-text-2 transition-colors outline-none select-none hover:bg-hover hover:text-text data-[popup-open]:bg-hover data-[popup-open]:text-text">
          More
          <ChevronDown size={11} stroke={2} />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner side="top" align="center" sideOffset={8} className="z-50 outline-none">
            <Menu.Popup className={cn(editorPopupClass, "w-[216px]")}>
              <Menu.Item
                className={editorMenuItemClass}
                disabled={edit.selected.length === 0 || Boolean(store.node(edit.id)?.vector)}
                onClick={() => smoothSelectedPoints(store)}
              >
                <span>Smooth / corner points</span>
              </Menu.Item>
              <Menu.Item
                className={editorMenuItemClass}
                disabled={!canJoin || Boolean(store.node(edit.id)?.vector)}
                onClick={() => joinSelectedPoints(store)}
              >
                <span>Join endpoints</span>
                <span className="shrink-0 font-mono text-[11px] leading-4 text-text-fade">Ctrl J</span>
              </Menu.Item>
              <Menu.Item
                className={editorMenuItemClass}
                disabled={Boolean(store.node(edit.id)?.vector)}
                onClick={() => reverseEditedPath(store)}
              >
                <span>Reverse direction</span>
              </Menu.Item>
              <div className="px-2 py-1">
                <div className="h-px bg-border" />
              </div>
              <Menu.Item
                className={editorMenuItemClass}
                onClick={() => {
                  store.set({ pathEdit: null, tool: "move" });
                  void outlineSelection(store);
                }}
              >
                <span>Outline stroke</span>
                <span className="shrink-0 font-mono text-[11px] leading-4 text-text-fade">Ctrl Shift O</span>
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>

      <div className="mx-0.5 h-5 w-px bg-border" />

      <Tooltip label="Done" shortcut="Esc" side="top">
        <button
          type="button"
          aria-label="Done editing path"
          className="flex size-7 items-center justify-center rounded-[10px] text-text-2 transition-colors hover:bg-hover hover:text-text"
          onClick={() => store.set({ pathEdit: null, tool: "move" })}
        >
          <CloseIcon size={13} />
        </button>
      </Tooltip>
    </div>
  );
}

function Point({ at, selected }: { at: Vec; selected: boolean }) {
  return <circle cx={at.x} cy={at.y} r={4} fill={selected ? ACCENT : "#FFFFFF"} stroke={ACCENT} strokeWidth={1.75} />;
}

function Handle({ anchor, at }: { anchor: Vec; at: Vec }) {
  return (
    <>
      <line x1={anchor.x} y1={anchor.y} x2={at.x} y2={at.y} stroke={ACCENT} strokeWidth={1} />
      <rect
        x={at.x - 3}
        y={at.y - 3}
        width={6}
        height={6}
        transform={`rotate(45 ${at.x} ${at.y})`}
        fill="#FFFFFF"
        stroke={ACCENT}
        strokeWidth={1.5}
      />
    </>
  );
}
