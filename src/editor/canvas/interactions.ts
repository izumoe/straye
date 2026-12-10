import { grid, isVirtualId, type NodeSpec, px, type StyleInput } from "@straye/doc";
import { hasMod } from "~/lib/platform";
import { cameraFor, noteBreakpointRanges, panBy, zoomAt } from "../actions";
import { type ChildSnapshot, followFrame, snapshotChildren } from "../constraints";
import { placeImage, splitList } from "../exporters/css-paint";
import { sizeStyles } from "../panels/use-selection";
import { type EditorStore, intersects, type Rect } from "../store";
import { lastTextType, newTextStyles } from "../text-memory";
import { gridCellAt, measureGrid } from "../tools/grid-overlay";
import { startOrbit } from "../tools/orbit-gizmo";
import { finishPenDraft, PathTools } from "../tools/path-tools";
import {
  groupQuad,
  normalizeAngle,
  type Quad,
  quadOf,
  rotateAbout,
  rotationOf,
  scaledBox,
  selectionKey,
  toLocal,
  toWorld,
  worldAngle,
} from "./geometry";
import { distances, flexDrop, frameAt, placeNodes, snapCandidates, snapRect } from "./layout";

// The canvas pointer state machine: pan, click and marquee selection, moving (placed nodes by left and top,
// flex children by reordering), resizing from the handles, and drawing with the creation tools.

export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

type Point = { x: number; y: number };

type Gesture =
  | { kind: "pan"; start: Point; camera: { x: number; y: number } }
  | { kind: "press"; start: Point; world: Point; pending: string | null; moveIds: string[] }
  | {
      kind: "move-placed";
      start: Point;
      world: Point;
      ids: string[];
      starts: Map<string, { left: number; top: number }>;
      rects: Map<string, Rect>;
      box: Rect;
      candidates: ReturnType<typeof snapCandidates>;
      reparent: "pointer" | "inside" | "never";
      target: string | null | undefined;
      index?: number;
      /** Ctrl is held: a drop into a flex frame stays placed instead of joining the flow. */
      absolute?: boolean;
    }
  | {
      kind: "move-flow";
      start: Point;
      world: Point;
      ids: string[];
      rects: Map<string, Rect>;
      box: Rect;
      target: string | null | undefined;
      index?: number;
      /** The item can't leave its grid (it is inside an instance or a breakpoint): only its cell changes. */
      fixed?: boolean;
    }
  | {
      kind: "marquee";
      start: Point;
      world: Point;
      scope: string | null;
      base: string[];
      /** Candidates' boxes, measured on first use: nothing moves while a marquee is drawn. */
      boxes: Map<string, Rect | null>;
    }
  | {
      kind: "draw";
      start: Point;
      world: Point;
      tool: "frame" | "rectangle" | "text";
      container: string | null;
      nodeId?: string;
    }
  | {
      kind: "resize";
      start: Point;
      world: Point;
      handle: Handle;
      /** The box the handles belong to: one node's (rotated or not), or the whole selection's bounds. */
      quad: Quad;
      items: ResizeItem[];
      candidates: ReturnType<typeof snapCandidates>;
      /** A single frame's placed children, which follow their constraints (or stay put with Ctrl). */
      children: ChildSnapshot[];
      /**
       * An image fill's box inside the layer when the drag began (one upright layer), so Ctrl crops: the picture
       * stays where it is on the canvas while the layer's edges move over it.
       */
      crop: { x: number; y: number; width: number; height: number } | null;
      /** Past the drag threshold: until then a press on a handle (a double click's second) changes nothing. */
      moved?: boolean;
    }
  | {
      kind: "rotate";
      start: Point;
      /** The selection's centre, which every layer turns about. */
      center: Point;
      startAngle: number;
      items: RotateItem[];
      /** Several layers: the group outline's angle when the drag began, kept per selection. */
      group: { key: string; initial: number } | null;
    }
  | { kind: "zoom"; start: Point; world: Point; out: boolean };

/**
 * A layer being resized, as its true box: centre and layout size in world units, its angle on the canvas, its own
 * left and top, and its parent's angle (to turn world movement into the parent's axes).
 */
type ResizeItem = {
  id: string;
  cx: number;
  cy: number;
  width: number;
  height: number;
  angle: number;
  left: number;
  top: number;
  placed: boolean;
  parentAngle: number;
};

type RotateItem = {
  id: string;
  cx: number;
  cy: number;
  /** Its own rotate(), before the drag. */
  initial: number;
  left: number;
  top: number;
  placed: boolean;
  parentAngle: number;
};

const THRESHOLD = 3;

export class Interactions {
  gesture: Gesture | null = null;
  private pointerId: number | null = null;
  /** Alt was down when the press began: a drag moves copies (Alt drag to duplicate). */
  private duplicateOnMove = false;
  /** The pen and path edit mode, which see pointer events before the gestures below. */
  readonly paths: PathTools;

  constructor(private readonly store: EditorStore) {
    this.paths = new PathTools(store);
    // Leaving the pen (another tool, or Escape) finishes the path being drawn.
    store.subscribe(() => {
      if (store.view.pen && store.view.tool !== "pen") finishPenDraft(store, false, { editAfter: false });
      if (store.view.penEnd && store.view.tool !== "pen") store.set({ penEnd: null });
    });
  }

  // ---- Targets ----

  /**
   * What a click at this element selects, like Figma: the shallowest node not yet "entered". The children
   * of an artboard, of the selection and of its ancestors count as entered. Ctrl click (or deep selection) goes
   * straight to the deepest node. Null means empty canvas, or an artboard's background, where a drag draws a marquee.
   */
  pick(element: Element | null, deep: boolean): { target: string | null; path: string[]; scope: string | null } {
    const store = this.store;
    const holder = element?.closest<HTMLElement>("[data-node-id]");
    const deepest = holder?.dataset.nodeId;
    if (!deepest || !store.node(deepest) || store.node(deepest)?.pageId !== store.view.pageId) {
      return { target: null, path: [], scope: null };
    }
    let path = store.path(deepest);
    const lockedAt = path.findIndex((id) => store.node(id)?.locked);
    if (lockedAt >= 0) path = path.slice(0, lockedAt);
    if (!path.length) return { target: null, path, scope: null };
    const top = path[0] as string;
    const artboard = store.node(top)?.type === "frame";

    let target: string;
    if (deep || store.view.settings.deepSelection) target = path[path.length - 1] as string;
    else {
      const entered = new Set<string>();
      if (artboard) entered.add(top);
      for (const id of store.view.selection) {
        entered.add(id);
        for (const ancestor of store.ancestors(id)) entered.add(ancestor);
      }
      target = path.find((id) => !entered.has(id)) ?? (path[path.length - 1] as string);
    }
    // An artboard's background: a marquee inside it, unless the artboard itself is what's selected.
    if (
      target === top &&
      artboard &&
      store.childIds(top).length > 0 &&
      path.length === 1 &&
      !store.view.selection.includes(top)
    ) {
      return { target: null, path, scope: top };
    }
    return { target, path, scope: null };
  }

  // ---- Pointer events from the viewport ----

  down(event: React.PointerEvent<HTMLElement>) {
    const store = this.store;
    this.flushMove();
    if (this.gesture) return;
    const client = { x: event.clientX, y: event.clientY };
    const world = store.toWorld(client.x, client.y);
    const viewport = store.viewport;
    if (this.paths.down(event)) {
      this.capture(event);
      return;
    }
    const pan =
      event.button === 1 ||
      (event.button === 2 && store.view.settings.rightClickPan) ||
      (event.button === 0 && (store.view.panning || store.view.tool === "hand"));
    if (pan) {
      event.preventDefault();
      this.capture(event);
      this.gesture = { kind: "pan", start: client, camera: { x: store.view.camera.x, y: store.view.camera.y } };
      store.set({ hover: null });
      viewport?.setAttribute("data-grabbing", "");
      return;
    }
    if (event.button !== 0) return;
    if (store.view.editingText) {
      // Clicking away from the text being typed finishes it, then the click carries on. Focus may be in the
      // inspector, styling part of the text, rather than in the text itself.
      const active = document.activeElement as HTMLElement | null;
      if (active?.dataset.editing !== undefined) active.blur();
      // The blur alone ends it only while the window has focus (text-editor.tsx onBlur); a click here always does.
      if (store.view.editingText) store.set({ editingText: null, textRange: null, linkEdit: null });
    }

    const tool = store.view.tool;
    if (tool === "zoom") {
      event.preventDefault();
      this.capture(event);
      this.gesture = { kind: "zoom", start: client, world, out: event.altKey };
      return;
    }
    if (!store.view.readOnly && tool === "text") {
      // With the text tool, a click on existing text types into it rather than drawing a new, empty layer over it.
      const holder = (event.target as Element | null)?.closest<HTMLElement>("[data-node-id]");
      const hit = holder?.dataset.nodeId;
      if (
        hit &&
        store.node(hit)?.type === "text" &&
        store.node(hit)?.pageId === store.view.pageId &&
        !store.isLocked(hit)
      ) {
        event.preventDefault();
        store.editText(hit, { x: event.clientX, y: event.clientY, word: false });
        return;
      }
    }
    if (!store.view.readOnly && (tool === "frame" || tool === "rectangle" || tool === "text")) {
      event.preventDefault();
      this.capture(event);
      const container = frameAt(store, client.x, client.y, new Set());
      this.gesture = { kind: "draw", start: client, world, tool, container };
      return;
    }

    const { target, scope } = this.pick(event.target as Element, hasMod(event));
    if (!target) {
      this.capture(event);
      this.gesture = {
        kind: "marquee",
        start: client,
        world,
        scope,
        base: event.shiftKey ? store.view.selection : [],
        boxes: new Map(),
      };
      if (!event.shiftKey) store.select([]);
      return;
    }

    event.preventDefault();
    this.capture(event);
    const selection = store.view.selection;
    this.duplicateOnMove = event.altKey && !store.view.readOnly;
    if (event.shiftKey) {
      const next = selection.includes(target) ? selection.filter((id) => id !== target) : [...selection, target];
      store.select(next);
      this.gesture = { kind: "press", start: client, world, pending: null, moveIds: next };
      return;
    }
    // Pressing inside something already selected keeps it selected, so a drag moves it; a plain click then
    // selects what was clicked.
    const holdsTarget = selection.find((id) => id === target || store.ancestors(target).includes(id));
    if (holdsTarget) {
      this.gesture = { kind: "press", start: client, world, pending: target, moveIds: selection };
      return;
    }
    store.select([target]);
    this.gesture = { kind: "press", start: client, world, pending: null, moveIds: [target] };
  }

  move(event: React.PointerEvent<HTMLElement>) {
    const store = this.store;
    const gesture = this.gesture;
    if (!gesture && this.paths.move(event)) return;
    const client = { x: event.clientX, y: event.clientY };
    if (!gesture) {
      if (store.view.panning || store.view.tool !== "move") return;
      const { target } = this.pick(event.target as Element, hasMod(event));
      if (store.view.hover !== target) store.set({ hover: target });
      return;
    }
    const world = store.toWorld(client.x, client.y);
    switch (gesture.kind) {
      case "pan": {
        const { camera } = store.view;
        store.set({
          camera: {
            ...camera,
            x: gesture.camera.x + client.x - gesture.start.x,
            y: gesture.camera.y + client.y - gesture.start.y,
          },
        });
        return;
      }
      case "press": {
        if (Math.hypot(client.x - gesture.start.x, client.y - gesture.start.y) < THRESHOLD) return;
        if (store.view.readOnly) return;
        this.beginMove(gesture.moveIds, gesture.start, gesture.world, this.duplicateOnMove || event.altKey);
        this.move(event);
        return;
      }
      case "rotate":
        this.rotate(gesture, world, event.shiftKey);
        return;
      case "zoom":
        store.set({ marquee: rectFrom(gesture.world, world) });
        return;
      case "marquee": {
        const rect = rectFrom(gesture.world, world);
        const hits = this.marqueeHits(rect, gesture.scope, gesture.base, gesture.boxes);
        const current = store.view.selection;
        // The same hits keep the selection's array, so the panels and outlines that read it stay as they are.
        const same = hits.length === current.length && hits.every((id, i) => current[i] === id);
        store.set({ marquee: rect, selection: same ? current : hits });
        return;
      }
      case "draw": {
        this.dragDraw(gesture, world, event.shiftKey);
        return;
      }
      case "move-placed":
        gesture.absolute = hasMod(event);
        this.movePlaced(gesture, world, client);
        return;
      case "move-flow":
        this.moveFlow(gesture, world, client);
        return;
      case "resize":
        if (!gesture.moved) {
          if (Math.hypot(client.x - gesture.start.x, client.y - gesture.start.y) < THRESHOLD) return;
          gesture.moved = true;
        }
        this.resize(gesture, world, event.shiftKey, event.altKey, hasMod(event));
        return;
    }
  }

  up(event: React.PointerEvent<HTMLElement>) {
    const store = this.store;
    this.flushMove();
    const gesture = this.gesture;
    this.gesture = null;
    this.release(event);
    store.viewport?.removeAttribute("data-grabbing");
    if (!gesture) {
      this.paths.up(event);
      return;
    }
    switch (gesture.kind) {
      case "press":
        if (gesture.pending) store.select([gesture.pending]);
        break;
      case "marquee":
        store.set({ marquee: null });
        break;
      case "draw":
        this.finishDraw(gesture, store.toWorld(event.clientX, event.clientY), event.shiftKey);
        break;
      case "move-placed":
        this.finishPlaced(gesture);
        break;
      case "move-flow":
        this.finishFlow(gesture);
        break;
      case "resize":
      case "rotate":
        store.checkpoint();
        break;
      case "zoom":
        store.set({ marquee: null });
        this.finishZoom(gesture, store.toWorld(event.clientX, event.clientY), event.altKey);
        break;
      default:
        break;
    }
    store.set({ guides: [], measures: [], dropLine: null, dropTarget: null, gridDrop: null, draft: null, ghost: null });
  }

  cancel() {
    const gesture = this.gesture;
    this.dropMove();
    this.gesture = null;
    if (gesture?.kind === "draw" && gesture.nodeId && this.store.node(gesture.nodeId)) {
      this.store.checkpoint();
      this.store.undo.undo();
    }
    this.store.set({
      marquee: null,
      guides: [],
      measures: [],
      dropLine: null,
      dropTarget: null,
      gridDrop: null,
      draft: null,
      ghost: null,
    });
  }

  private capture(event: React.PointerEvent<HTMLElement>) {
    const viewport = this.store.viewport;
    if (!viewport) return;
    try {
      viewport.setPointerCapture(event.pointerId);
      this.pointerId = event.pointerId;
    } catch {
      // Synthetic events have no capturable pointer.
    }
  }

  private release(event: React.PointerEvent<HTMLElement>) {
    const viewport = this.store.viewport;
    if (viewport && this.pointerId !== null && viewport.hasPointerCapture(event.pointerId)) {
      viewport.releasePointerCapture(event.pointerId);
    }
    this.pointerId = null;
  }

  private threshold() {
    return 6 / this.store.view.camera.zoom;
  }

  private marqueeHits(rect: Rect, scope: string | null, base: string[], boxes: Map<string, Rect | null>): string[] {
    const store = this.store;
    const candidates = scope ? store.childIds(scope) : store.childIds(null);
    const hits = candidates.filter((id) => {
      const node = store.node(id);
      if (!node || node.hidden || node.locked) return false;
      let box = boxes.get(id);
      if (box === undefined) {
        box = store.rect(id);
        boxes.set(id, box);
      }
      if (!box) return false;
      // Top-level frames only count when the marquee takes them whole.
      if (!scope && node.type === "frame") {
        return (
          box.x >= rect.x &&
          box.y >= rect.y &&
          box.x + box.width <= rect.x + rect.width &&
          box.y + box.height <= rect.y + rect.height
        );
      }
      return intersects(rect, box);
    });
    const out = [...base];
    const seen = new Set(base);
    for (const id of hits) if (!seen.has(id)) out.push(id);
    return out;
  }

  /** An artboard's name label: selects the artboard, and a drag moves it. */
  pressLabel(event: React.PointerEvent<HTMLElement>, id: string) {
    const store = this.store;
    if (event.button !== 0 || this.gesture || store.view.panning || store.view.tool === "hand") return;
    event.stopPropagation();
    event.preventDefault();
    this.capture(event);
    const client = { x: event.clientX, y: event.clientY };
    const selection = store.view.selection;
    if (event.shiftKey)
      store.select(selection.includes(id) ? selection.filter((other) => other !== id) : [...selection, id]);
    else if (!selection.includes(id)) store.select([id]);
    this.gesture = {
      kind: "press",
      start: client,
      world: store.toWorld(client.x, client.y),
      pending: null,
      moveIds: store.view.selection,
    };
  }

  // ---- Moving ----

  private beginMove(selection: string[], start: Point, world: Point, duplicate = false) {
    const store = this.store;
    let ids = store.doc.roots(selection.filter((id) => !store.isLocked(id) && store.node(id)));
    // Layers inside an instance keep the main's structure: ones in a flex flow can't move, placed ones move as an
    // override of their position, and none are copied or dropped into another frame.
    const inInstance = ids.some(isVirtualId);
    // A grid item inside an instance or a breakpoint can still change cells: that is an override of its placement.
    const gridItem = (id: string) => store.inFlow(id) && store.isGridParent(store.node(id)?.parentId);
    ids = ids.filter((id) => !(isVirtualId(id) && store.inFlow(id) && !(ids.length === 1 && gridItem(id))));
    if (inInstance) duplicate = false;
    if (!ids.length) return;
    const rects = new Map<string, Rect>();
    for (const id of ids) {
      const rect = store.rect(id);
      if (rect) rects.set(id, rect);
    }
    if (duplicate) {
      // Alt drag: copies land on the originals (not in empty space, as a plain duplicate would) and are what
      // moves. They aren't drawn yet, so they borrow the originals' measured boxes.
      store.checkpoint();
      const copies = store.edit((doc) => {
        const { idMap } = doc.duplicateNodes(ids);
        for (const id of ids) {
          const copy = idMap[id];
          const node = store.node(id);
          if (copy && node?.parentId === null) doc.updateStyles(copy, { left: node.styles.left, top: node.styles.top });
        }
        return ids.map((id) => idMap[id]).filter((copy): copy is string => !!copy);
      });
      if (!copies?.length) return;
      noteBreakpointRanges(store, copies);
      copies.forEach((copy, i) => {
        const rect = rects.get(ids[i] as string);
        if (rect) rects.set(copy, rect);
      });
      ids = copies;
      store.select(copies);
    }
    const boxes = Array.from(rects.values());
    if (!boxes.length) return;
    const box = boxes.reduce((a, b) => ({
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.max(a.x + a.width, b.x + b.width) - Math.min(a.x, b.x),
      height: Math.max(a.y + a.height, b.y + b.height) - Math.min(a.y, b.y),
    }));
    // A duplicate and its move are one undo step.
    if (!duplicate) store.checkpoint();
    const flow = ids.filter((id) => store.inFlow(id));
    if (flow.length === ids.length && (!inInstance || (ids.length === 1 && gridItem(ids[0] as string)))) {
      this.gesture = { kind: "move-flow", start, world, ids, rects, box, target: undefined, fixed: inInstance };
      return;
    }
    const placed = ids.filter((id) => !store.inFlow(id));
    // Children of a plain frame that sit in normal flow become placed where they are.
    store.edit((doc) => {
      for (const id of placed) {
        const node = store.node(id);
        if (!node?.parentId || node.styles.position === "absolute") continue;
        const parentRect = store.rect(node.parentId);
        const rect = rects.get(id);
        if (!parentRect || !rect) continue;
        doc.updateStyles(id, {
          position: "absolute",
          left: Math.round(rect.x - parentRect.x),
          top: Math.round(rect.y - parentRect.y),
        });
      }
    });
    const starts = new Map<string, { left: number; top: number }>();
    for (const id of placed) {
      const node = store.node(id);
      starts.set(id, { left: px(node?.styles.left) ?? 0, top: px(node?.styles.top) ?? 0 });
    }
    // Artboards only go into another frame when dropped wholly inside it, so rearranging the canvas never nests them.
    const reparent = inInstance
      ? "never"
      : placed.some((id) => store.node(id)?.parentId === null && store.node(id)?.type === "frame")
        ? "inside"
        : "pointer";
    this.gesture = {
      kind: "move-placed",
      start,
      world,
      ids: placed,
      starts,
      rects,
      box,
      candidates: snapCandidates(store, placed),
      reparent,
      target: undefined,
    };
  }

  private movePlaced(gesture: Extract<Gesture, { kind: "move-placed" }>, world: Point, client: Point) {
    const store = this.store;
    let dx = world.x - gesture.world.x;
    let dy = world.y - gesture.world.y;
    const moved = { ...gesture.box, x: gesture.box.x + dx, y: gesture.box.y + dy };
    const snap = snapRect(moved, gesture.candidates, this.threshold());
    dx += snap.dx;
    dy += snap.dy;
    if (store.view.settings.snapToPixel) {
      dx = Math.round(gesture.box.x + dx) - gesture.box.x;
      dy = Math.round(gesture.box.y + dy) - gesture.box.y;
    }
    store.edit((doc) => {
      for (const [id, start] of gesture.starts) doc.updateStyles(id, { left: start.left + dx, top: start.top + dy });
    });
    const finalRect = { ...gesture.box, x: gesture.box.x + dx, y: gesture.box.y + dy };

    let dropLine = null;
    let dropTarget: string | null = null;
    if (gesture.reparent !== "never") {
      const exclude = new Set(gesture.ids);
      let target = frameAt(store, client.x, client.y, exclude);
      if (gesture.reparent === "inside") {
        const box = target ? store.rect(target) : null;
        const inside =
          box &&
          finalRect.x >= box.x &&
          finalRect.y >= box.y &&
          finalRect.x + finalRect.width <= box.x + box.width &&
          finalRect.y + finalRect.height <= box.y + box.height;
        if (!inside) target = null;
      }
      const parent = store.node(gesture.ids[0])?.parentId ?? null;
      // A boolean group's children stay in it while dragged (the layers panel takes them out).
      if (store.node(parent)?.boolean) target = parent;
      gesture.target = target === parent ? undefined : target;
      gesture.index = undefined;
      if (gesture.target !== undefined) {
        dropTarget = gesture.target;
        if (gesture.target && store.isLayoutParent(gesture.target) && !gesture.absolute) {
          const drop = flexDrop(store, gesture.target, world, exclude);
          gesture.index = drop.index;
          dropLine = drop.line;
        }
      }
    }
    store.set({ guides: snap.guides, measures: distances(finalRect, gesture.candidates), dropLine, dropTarget });
  }

  private finishPlaced(gesture: Extract<Gesture, { kind: "move-placed" }>) {
    const store = this.store;
    if (gesture.target !== undefined) {
      const rects = new Map<string, Rect>();
      for (const id of gesture.ids) {
        const rect = store.rect(id);
        if (rect) rects.set(id, rect);
      }
      placeNodes(store, gesture.ids, gesture.target, { index: gesture.index, rects, absolute: gesture.absolute });
      store.select(gesture.ids);
    }
    store.checkpoint();
  }

  private moveFlow(gesture: Extract<Gesture, { kind: "move-flow" }>, world: Point, client: Point) {
    const store = this.store;
    const dx = world.x - gesture.world.x;
    const dy = world.y - gesture.world.y;
    const ghost = { ...gesture.box, x: gesture.box.x + dx, y: gesture.box.y + dy };
    const exclude = new Set(gesture.ids);
    const parent = store.node(gesture.ids[0])?.parentId ?? null;
    let target = gesture.fixed ? parent : frameAt(store, client.x, client.y, exclude);
    // Over its own grid's other items, a grid item changes cells rather than going inside the item under it.
    if (target && parent && store.isGridParent(parent) && target !== parent && store.ancestors(target).includes(parent))
      target = parent;
    gesture.target = target;
    gesture.index = undefined;
    let dropLine = null;
    // One layer over a grid lands in the cell under the pointer, keeping its spans.
    const cell = gesture.ids.length === 1 && target ? this.gridCell(target, gesture.ids[0] as string, world) : null;
    if (cell) {
      store.set({ ghost, dropLine: null, dropTarget: target, gridDrop: cell });
      return;
    }
    if (target && store.isLayoutParent(target)) {
      const drop = flexDrop(store, target, world, exclude);
      gesture.index = drop.index;
      dropLine = drop.line;
    }
    store.set({ ghost, dropLine, dropTarget: target, gridDrop: null });
  }

  /** The grid cell `id` would land in at `world`, when `target` is a grid. */
  private gridCell(target: string, id: string, world: Point) {
    const store = this.store;
    if (!store.isGridParent(target)) return null;
    const measure = measureGrid(store, target);
    const node = store.node(id);
    if (!measure || !node) return null;
    const place = grid.childPlacement(node.styles);
    const cell = gridCellAt(measure, world, { columns: place.column.span, rows: place.row.span });
    if (!cell) return null;
    return {
      gridId: target,
      column: cell.column,
      row: cell.row,
      rect: cell.rect,
      label: `Col ${cell.column}, Row ${cell.row}`,
    };
  }

  private finishFlow(gesture: Extract<Gesture, { kind: "move-flow" }>) {
    const store = this.store;
    const target = gesture.target;
    if (target === undefined) return;
    const cell = store.view.gridDrop;
    if (cell && target === cell.gridId) {
      const id = gesture.ids[0] as string;
      const place = grid.childPlacement(store.node(id)?.styles ?? {});
      const own = store.node(id)?.styles ?? {};
      const styles: StyleInput = {
        gridColumn: grid.formatPlacement({ start: cell.column, span: place.column.span }),
        gridRow: grid.formatPlacement({ start: cell.row, span: place.row.span }),
      };
      // Only what the layer has is cleared, so an override inside a breakpoint stays a small diff.
      for (const prop of [
        "position",
        "left",
        "top",
        "gridColumnStart",
        "gridColumnEnd",
        "gridRowStart",
        "gridRowEnd",
        "gridArea",
      ])
        if (own[prop] !== undefined) styles[prop] = null;
      store.edit((doc) => {
        if (store.node(id)?.parentId !== target) doc.moveNodes([id], { parentId: target });
        doc.updateStyles(id, styles);
      });
      store.select(gesture.ids);
      store.checkpoint();
      return;
    }
    if (gesture.fixed) return;
    const ghost = store.view.ghost;
    const dx = ghost ? ghost.x - gesture.box.x : 0;
    const dy = ghost ? ghost.y - gesture.box.y : 0;
    const rects = new Map<string, Rect>();
    for (const [id, rect] of gesture.rects) rects.set(id, { ...rect, x: rect.x + dx, y: rect.y + dy });
    placeNodes(store, gesture.ids, target, { index: gesture.index, rects });
    store.select(gesture.ids);
    store.checkpoint();
  }

  // ---- Resizing ----

  /**
   * The handles resize one node (in its own axes when it is rotated) or, with several selected, scale the whole
   * selection inside its bounds. Shift keeps proportions, Alt resizes from the centre, and Ctrl resizes a frame
   * without its children: they stay where they are on the canvas instead of following their constraints.
   */
  beginResize(event: React.PointerEvent<HTMLElement>, handle: Handle) {
    const store = this.store;
    if (store.view.readOnly) return;
    const ids = store.doc.roots(store.view.selection.filter((id) => !store.isLocked(id) && store.node(id)));
    if (!ids.length) return;
    const items: ResizeItem[] = [];
    for (const id of ids) {
      const node = store.node(id);
      const quad = quadOf(store, id);
      if (!node || !quad) continue;
      items.push({
        id,
        cx: quad.cx,
        cy: quad.cy,
        width: quad.width,
        height: quad.height,
        angle: quad.angle,
        left: px(node.styles.left) ?? 0,
        top: px(node.styles.top) ?? 0,
        placed: !store.inFlow(id) && (node.parentId === null || node.styles.position === "absolute"),
        parentAngle: node.parentId ? worldAngle(store, node.parentId) : 0,
      });
    }
    if (!items.length) return;
    const single = items.length === 1 ? (items[0] as ResizeItem) : null;
    const quad = single
      ? quadOf(store, single.id)
      : groupQuad(
          store,
          items.map((item) => item.id),
        );
    if (!quad) return;
    event.stopPropagation();
    event.preventDefault();
    this.capture(event);
    store.checkpoint();
    const client = { x: event.clientX, y: event.clientY };
    this.gesture = {
      kind: "resize",
      start: client,
      world: store.toWorld(client.x, client.y),
      handle,
      quad,
      items,
      candidates: snapCandidates(
        store,
        items.map((item) => item.id),
      ),
      children: single ? snapshotChildren(store, single.id) : [],
      crop: single && quad.angle === 0 ? imageBox(store, single.id, quad) : null,
    };
  }

  private resize(
    gesture: Extract<Gesture, { kind: "resize" }>,
    world: Point,
    keepAspect: boolean,
    fromCenter: boolean,
    withoutChildren: boolean,
  ) {
    const store = this.store;
    const { quad: q, handle } = gesture;
    const d = toLocal(q.angle, world.x - gesture.world.x, world.y - gesture.world.y);
    // Edges in the box's own axes, around its old centre.
    let left = -q.width / 2;
    let right = q.width / 2;
    let top = -q.height / 2;
    let bottom = q.height / 2;
    if (handle.includes("w")) left += d.x;
    if (handle.includes("e")) right += d.x;
    if (handle.includes("n")) top += d.y;
    if (handle.includes("s")) bottom += d.y;
    if (fromCenter) {
      if (handle.includes("w")) right -= d.x;
      if (handle.includes("e")) left -= d.x;
      if (handle.includes("n")) bottom -= d.y;
      if (handle.includes("s")) top -= d.y;
    }

    // Snap the edges being dragged (upright boxes only: guides are horizontal and vertical).
    let guides: ReturnType<typeof snapRect>["guides"] = [];
    if (q.angle === 0) {
      const movable = {
        x: [handle.includes("w") ? 0 : -1, handle.includes("e") ? 2 : -1].filter((i) => i >= 0),
        y: [handle.includes("n") ? 0 : -1, handle.includes("s") ? 2 : -1].filter((i) => i >= 0),
      };
      const draft = {
        x: q.cx + Math.min(left, right),
        y: q.cy + Math.min(top, bottom),
        width: Math.abs(right - left),
        height: Math.abs(bottom - top),
      };
      const snap = snapRect(draft, gesture.candidates, this.threshold(), movable);
      if (handle.includes("w")) left += snap.dx;
      if (handle.includes("e")) right += snap.dx;
      if (handle.includes("n")) top += snap.dy;
      if (handle.includes("s")) bottom += snap.dy;
      guides = snap.guides;
    }

    let width = Math.max(1, right - left);
    let height = Math.max(1, bottom - top);
    const horizontal = handle === "e" || handle === "w";
    const vertical = handle === "n" || handle === "s";
    if (keepAspect && q.width > 0 && q.height > 0) {
      const ratio = q.width / q.height;
      if (horizontal || (!vertical && width / height > ratio)) height = width / ratio;
      else width = height * ratio;
    }
    if (store.view.settings.snapToPixel) {
      width = Math.max(1, Math.round(width));
      height = Math.max(1, Math.round(height));
    }
    // Re-anchor on the edges that didn't move (or on the centre).
    if (fromCenter) {
      left = -width / 2;
      top = -height / 2;
    } else {
      if (handle.includes("w")) left = right - width;
      else if (handle.includes("e")) right = left + width;
      else left = -width / 2;
      if (handle.includes("n")) top = bottom - height;
      else if (handle.includes("s")) bottom = top + height;
      else top = -height / 2;
    }
    const shift = toWorld(q.angle, left + width / 2, top + height / 2);
    let center = { x: q.cx + shift.x, y: q.cy + shift.y };
    if (store.view.settings.snapToPixel && q.angle === 0) {
      center = { x: Math.round(center.x - width / 2) + width / 2, y: Math.round(center.y - height / 2) + height / 2 };
    }
    const before = { x: q.cx - q.width / 2, y: q.cy - q.height / 2, width: q.width, height: q.height };
    const after = { x: center.x - width / 2, y: center.y - height / 2, width, height };
    const setsWidth = !vertical || keepAspect;
    const setsHeight = !horizontal || keepAspect;

    const sx = width / Math.max(q.width, 1e-6);
    // Proportional: one factor for both axes, so rounding the box to whole pixels can't skew the layers in it.
    const sy = keepAspect && gesture.items.length > 1 ? sx : height / Math.max(q.height, 1e-6);
    store.edit((doc) => {
      // Every layer scales inside the box, in the box's own axes: its centre moves with the box, and its own width
      // and height stretch by how far the box stretches along them. One layer is the box itself.
      for (const item of gesture.items) {
        const styles: StyleInput = scaledBox(item, q, center, sx, sy, setsWidth, setsHeight);
        this.fixedSize(item.id, styles);
        doc.updateStyles(item.id, styles);
      }
      if (gesture.items.length === 1 && gesture.children.length)
        followFrame(doc, gesture.children, before, after, withoutChildren && q.angle === 0);
      // Ctrl on an image fill crops it: the picture keeps its size and place on the canvas.
      const crop = gesture.crop;
      const item = gesture.items[0];
      if (withoutChildren && crop && item && gesture.items.length === 1) {
        const r2 = (n: number) => Math.round(n * 100) / 100;
        doc.updateStyles(item.id, {
          backgroundSize: `${r2(crop.width)}px ${r2(crop.height)}px`,
          backgroundPosition: `${r2(crop.x - (after.x - before.x))}px ${r2(crop.y - (after.y - before.y))}px`,
        });
      }
    });
    store.set({ guides, measures: [] });
  }

  /** Double click on a handle: that side fits its content; with Alt it fills its parent. */
  fitFromHandle(handle: Handle, fill: boolean) {
    const store = this.store;
    if (store.view.readOnly) return;
    const axes: ("width" | "height")[] = [];
    if (handle.includes("e") || handle.includes("w")) axes.push("width");
    if (handle.includes("n") || handle.includes("s")) axes.push("height");
    store.checkpoint();
    store.edit((doc) => {
      for (const id of store.view.selection) {
        const node = store.node(id);
        if (!node || store.isLocked(id) || (fill && node.parentId === null)) continue;
        const rect = store.rect(id);
        const styles: StyleInput = {};
        for (const axis of axes)
          Object.assign(styles, sizeStyles(store, node, axis, fill ? "fill" : "fit", rect?.[axis] ?? 0));
        doc.updateStyles(id, styles);
      }
    });
    store.checkpoint();
  }

  /** Fixed size from here on: fill and fit give way to what was dragged. */
  private fixedSize(id: string, styles: StyleInput) {
    if (styles.width !== undefined) {
      styles.flexGrow = null;
      styles.flexBasis = null;
    }
    if (styles.height !== undefined && this.store.node(id)?.styles.alignSelf === "stretch") styles.alignSelf = null;
  }

  // ---- Rotating ----

  /**
   * The zones just outside the selection's corners turn it; Shift steps by 15 degrees. One layer turns about its
   * centre. Several turn together about the selection's centre, like a group: each turns by the same amount and
   * placed ones travel round the centre (layers in a flex flow can only turn where they are), and the selection's
   * outline turns with them.
   */
  beginRotate(event: React.PointerEvent<HTMLElement>) {
    const store = this.store;
    if (store.view.readOnly) return;
    // Alt orbits instead: the drag turns the layers about X and Y (tools/orbit-gizmo.tsx).
    if (event.altKey) {
      startOrbit(store, event, "free");
      return;
    }
    const ids = store.doc.roots(store.view.selection.filter((id) => !store.isLocked(id) && store.node(id)));
    const items: RotateItem[] = [];
    for (const id of ids) {
      const node = store.node(id);
      const quad = quadOf(store, id);
      if (!node || !quad) continue;
      items.push({
        id,
        cx: quad.cx,
        cy: quad.cy,
        initial: rotationOf(node),
        left: px(node.styles.left) ?? 0,
        top: px(node.styles.top) ?? 0,
        placed: !store.inFlow(id) && (node.parentId === null || node.styles.position === "absolute"),
        parentAngle: node.parentId ? worldAngle(store, node.parentId) : 0,
      });
    }
    if (!items.length) return;
    const box = items.length === 1 ? quadOf(store, (items[0] as RotateItem).id) : groupQuad(store, ids);
    if (!box) return;
    event.stopPropagation();
    event.preventDefault();
    this.capture(event);
    store.checkpoint();
    const world = store.toWorld(event.clientX, event.clientY);
    this.gesture = {
      kind: "rotate",
      start: { x: event.clientX, y: event.clientY },
      center: { x: box.cx, y: box.cy },
      startAngle: (Math.atan2(world.y - box.cy, world.x - box.cx) * 180) / Math.PI,
      items,
      group: items.length > 1 ? { key: selectionKey(store.view.selection), initial: box.angle } : null,
    };
  }

  private rotate(gesture: Extract<Gesture, { kind: "rotate" }>, world: Point, snap: boolean) {
    const store = this.store;
    const angle = (Math.atan2(world.y - gesture.center.y, world.x - gesture.center.x) * 180) / Math.PI;
    let delta = angle - gesture.startAngle;
    // Shift snaps what the person sees turn: the one layer's angle, or the group outline's.
    const base = gesture.group ? gesture.group.initial : (gesture.items[0]?.initial ?? 0);
    if (snap) delta = Math.round((base + delta) / 15) * 15 - base;
    store.edit((doc) => {
      for (const item of gesture.items) {
        const next = normalizeAngle(item.initial + delta);
        // The turn alone: a flip, a tilt or a depth the layer has stays (transform fields, @straye/doc).
        doc.setTransform([item.id], { rotate: next || null });
        if (gesture.group && item.placed) {
          const moved = rotateAbout({ x: item.cx, y: item.cy }, gesture.center, delta);
          const travel = toLocal(item.parentAngle, moved.x - item.cx, moved.y - item.cy);
          const styles: StyleInput = {
            left: Math.round((item.left + travel.x) * 100) / 100,
            top: Math.round((item.top + travel.y) * 100) / 100,
          };
          doc.updateStyles(item.id, styles);
        }
      }
    });
    if (gesture.group) store.set({ selectionAngle: { key: gesture.group.key, angle: normalizeAngle(base + delta) } });
  }

  // ---- Zoom tool ----

  /** Z: a click zooms in on the point (Alt zooms out), a drag zooms to the box drawn. */
  private finishZoom(gesture: Extract<Gesture, { kind: "zoom" }>, world: Point, alt: boolean) {
    const store = this.store;
    const rect = rectFrom(gesture.world, world);
    const zoom = store.view.camera.zoom;
    if (rect.width * zoom < 6 && rect.height * zoom < 6) {
      const origin = store.viewport?.getBoundingClientRect() ?? { left: 0, top: 0 };
      const anchor = { x: gesture.start.x - origin.left, y: gesture.start.y - origin.top };
      zoomAt(store, zoom * (gesture.out || alt ? 0.5 : 2), anchor);
      return;
    }
    store.set({ camera: cameraFor(store, rect, { padding: 24 }) });
  }
  // ---- Drawing ----

  private drawPlacement(
    gesture: Extract<Gesture, { kind: "draw" }>,
    rect: Rect,
    clicked: boolean,
  ): { spec: NodeSpec; styles: StyleInput; index: number | undefined } {
    const store = this.store;
    const container = gesture.container;
    const spec: NodeSpec =
      gesture.tool === "text"
        ? {
            type: "text",
            name: "Text",
            text: "",
            // In the type the person last set (text-memory.ts).
            styles: { ...newTextStyles(lastTextType()), ...(clicked ? {} : { width: rect.width }) },
          }
        : gesture.tool === "frame"
          ? {
              type: "frame",
              name: "Frame",
              styles: { width: rect.width, height: rect.height, backgroundColor: "#FFFFFF" },
            }
          : {
              type: "rectangle",
              name: "Rectangle",
              styles: { width: rect.width, height: rect.height, backgroundColor: "#D9D9D9" },
            };

    const styles = { ...spec.styles } as StyleInput;
    let index: number | undefined;
    if (container === null) {
      styles.left = rect.x;
      styles.top = rect.y;
    } else if (store.isLayoutParent(container)) {
      index = flexDrop(store, container, { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, new Set()).index;
    } else {
      const origin = store.rect(container);
      styles.position = "absolute";
      styles.left = Math.round(rect.x - (origin?.x ?? 0));
      styles.top = Math.round(rect.y - (origin?.y ?? 0));
    }
    return { spec, styles, index };
  }

  private snapDrawRect(rect: Rect): Rect {
    if (!this.store.view.settings.snapToPixel) return rect;
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }

  private updateDrawnNode(id: string, gesture: Extract<Gesture, { kind: "draw" }>, styles: StyleInput) {
    const patch: StyleInput = {
      ...(gesture.tool === "text" ? { width: styles.width } : { width: styles.width, height: styles.height }),
      ...(styles.left !== undefined ? { left: styles.left, top: styles.top } : {}),
    };
    this.store.edit((doc) => doc.updateStyles(id, patch));
  }

  private dragDraw(gesture: Extract<Gesture, { kind: "draw" }>, world: Point, square: boolean) {
    const store = this.store;
    const raw = rectFrom(gesture.world, world, square);
    store.set({ draft: raw, dropTarget: gesture.container });
    if (raw.width < 2 && raw.height < 2) return;
    const rect = this.snapDrawRect(raw);
    const { spec, styles, index } = this.drawPlacement(gesture, rect, false);
    if (!gesture.nodeId) {
      store.checkpoint();
      const id = store.edit((doc) =>
        doc.createNode({ ...spec, styles }, { parentId: gesture.container, pageId: store.view.pageId, index }),
      );
      if (id) gesture.nodeId = id;
    } else if (store.node(gesture.nodeId)) {
      this.updateDrawnNode(gesture.nodeId, gesture, styles);
    }
  }

  private finishDraw(gesture: Extract<Gesture, { kind: "draw" }>, world: Point, square: boolean) {
    const store = this.store;
    let rect = rectFrom(gesture.world, world, square);
    const clicked = rect.width < 2 && rect.height < 2 && !gesture.nodeId;
    if (clicked && gesture.tool !== "text")
      rect = { x: gesture.world.x - 50, y: gesture.world.y - 50, width: 100, height: 100 };
    rect = this.snapDrawRect(rect);
    const { spec, styles, index } = this.drawPlacement(gesture, rect, clicked);
    let id = gesture.nodeId && store.node(gesture.nodeId) ? gesture.nodeId : undefined;
    if (id) {
      this.updateDrawnNode(id, gesture, styles);
    } else {
      store.checkpoint();
      id = store.edit((doc) =>
        doc.createNode({ ...spec, styles }, { parentId: gesture.container, pageId: store.view.pageId, index }),
      );
    }
    if (!id) return;
    store.set({ tool: "move" });
    store.select([id]);
    if (gesture.tool === "text") store.set({ editingText: id });
    else store.checkpoint();
  }

  // ---- Wheel ----

  wheel(event: WheelEvent) {
    const store = this.store;
    event.preventDefault();
    const viewport = store.viewport;
    if (!viewport) return;
    const origin = viewport.getBoundingClientRect();
    const anchor = { x: event.clientX - origin.left, y: event.clientY - origin.top };
    const zooming = event.ctrlKey || event.metaKey || (store.view.settings.wheelZooms && !event.shiftKey);
    if (zooming) {
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      // Pinch arrives as ctrl + small deltas; a mouse wheel notch is ~100.
      const delta = Math.max(-50, Math.min(50, event.deltaY * unit));
      const direction = store.view.settings.invertZoom ? 1 : -1;
      this.wheelSteps.push({ kind: "zoom", factor: Math.exp(direction * delta * 0.006), anchor });
    } else {
      let dx = event.deltaX;
      let dy = event.deltaY;
      if (event.shiftKey && dx === 0) {
        dx = dy;
        dy = 0;
      }
      const unit = event.deltaMode === 1 ? 16 : 1;
      this.wheelSteps.push({ kind: "pan", dx: -dx * unit, dy: -dy * unit });
    }
    // Trackpads and fast wheels send several events a frame: they are applied together, so the canvas draws once.
    if (!this.wheelFrame) this.wheelFrame = requestAnimationFrame(() => this.flushWheel());
  }

  private wheelSteps: ({ kind: "zoom"; factor: number; anchor: Point } | { kind: "pan"; dx: number; dy: number })[] =
    [];
  private wheelFrame = 0;

  private flushWheel() {
    this.wheelFrame = 0;
    const steps = this.wheelSteps;
    this.wheelSteps = [];
    for (const step of steps) {
      if (step.kind === "zoom") zoomAt(this.store, this.store.view.camera.zoom * step.factor, step.anchor);
      else panBy(this.store, step.dx, step.dy);
    }
  }

  // ---- Pointer moves, once per frame ----

  private pendingMove: React.PointerEvent<HTMLElement> | null = null;
  private moveFrame = 0;

  /**
   * A pointermove from the viewport. A mouse reports up to a thousand a second; only the latest each frame is
   * handled, since every one would re-render and re-measure the canvas for a position nobody sees.
   */
  queueMove(event: React.PointerEvent<HTMLElement>) {
    this.pendingMove = event;
    if (!this.moveFrame) {
      this.moveFrame = requestAnimationFrame(() => {
        this.moveFrame = 0;
        const pending = this.pendingMove;
        this.pendingMove = null;
        if (pending) this.move(pending);
      });
    }
  }

  /** Handles a move still waiting for its frame, so a press or release sees where the pointer went first. */
  flushMove() {
    const pending = this.pendingMove;
    if (!pending) return;
    this.pendingMove = null;
    cancelAnimationFrame(this.moveFrame);
    this.moveFrame = 0;
    this.move(pending);
  }

  /** Drops the moves and wheel steps waiting for a frame, when the canvas goes. */
  stopFrames() {
    this.dropMove();
    if (this.wheelFrame) cancelAnimationFrame(this.wheelFrame);
    this.wheelFrame = 0;
    this.wheelSteps = [];
  }

  /** Drops a move still waiting for its frame (the gesture was cancelled). */
  dropMove() {
    this.pendingMove = null;
    if (this.moveFrame) cancelAnimationFrame(this.moveFrame);
    this.moveFrame = 0;
  }
}

/** Natural sizes of image fills, read once each (a resize can't wait for one to load). */
const naturalSizes = new Map<string, { width: number; height: number } | null>();

/** An image's natural size, or null while it loads (the load starts on the first ask). */
export function naturalSize(url: string): { width: number; height: number } | null {
  if (naturalSizes.has(url)) return naturalSizes.get(url) ?? null;
  naturalSizes.set(url, null);
  const image = new Image();
  image.onload = () => naturalSizes.set(url, { width: image.naturalWidth, height: image.naturalHeight });
  image.src = url;
  return null;
}

/** Where a layer's image fill sits inside it, from its background size and position, relative to its box. */
function imageBox(
  store: EditorStore,
  id: string,
  quad: Quad,
): { x: number; y: number; width: number; height: number } | null {
  const element = store.elements.get(id);
  const url = /url\(["']?(.*?)["']?\)/.exec(store.node(id)?.styles.backgroundImage ?? "")?.[1];
  if (!element || !url) return null;
  const natural = naturalSize(url);
  if (!natural?.width || !natural.height) return null;
  const cs = getComputedStyle(element);
  return placeImage(
    natural,
    { x: 0, y: 0, width: quad.width, height: quad.height },
    splitList(cs.backgroundSize)[0] ?? "auto",
    splitList(cs.backgroundPosition)[0] ?? "0% 0%",
  );
}

function rectFrom(a: Point, b: Point, square = false): Rect {
  let width = Math.abs(b.x - a.x);
  let height = Math.abs(b.y - a.y);
  if (square) width = height = Math.max(width, height);
  return { x: b.x < a.x ? a.x - width : a.x, y: b.y < a.y ? a.y - height : a.y, width, height };
}

/**
 * The deepest layer drawn under a point on screen, looking through the overlay (handles, outlines, rotation zones),
 * which sits on top of the layers and catches the pointer first.
 */
export function nodeAtPoint(x: number, y: number): string | null {
  for (const element of document.elementsFromPoint(x, y)) {
    if (!element.closest("[data-world]")) continue;
    const id = element.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId;
    if (id) return id;
  }
  return null;
}
