import { type CanvasDoc, grid, isVirtualId, px, type StyleInput } from "@straye/doc";
import { quadOf } from "./canvas/geometry";
import { deleteWithMains, pagesUsingMains } from "./pages";
import type { Camera, EditorStore, Rect } from "./store";
import { releaseBooleans } from "./tools/booleans";

// Commands shared by shortcuts, menus, the layers panel and the inspector. Each reads the store, changes the doc
// in one undo step where it edits, and leaves the selection where the person expects it.

// Down to half a percent: a file with dozens of pages of artboards still fits on one screen.
export const MIN_ZOOM = 0.005;
export const MAX_ZOOM = 256;

const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

function viewportSize(store: EditorStore) {
  const viewport = store.viewport;
  return { width: viewport?.clientWidth ?? 1200, height: viewport?.clientHeight ?? 800 };
}

/** Zooms so the screen point (viewport coordinates) stays over the same spot of the canvas. */
export function zoomAt(store: EditorStore, zoom: number, anchor?: { x: number; y: number }) {
  const { camera } = store.view;
  const size = viewportSize(store);
  const point = anchor ?? { x: size.width / 2, y: size.height / 2 };
  const next = clampZoom(zoom);
  const worldX = (point.x - camera.x) / camera.zoom;
  const worldY = (point.y - camera.y) / camera.zoom;
  store.set({ camera: { zoom: next, x: point.x - worldX * next, y: point.y - worldY * next } });
}

/** The zoom steps Zoom in and Zoom out walk through. */
const STEPS = [
  0.005, 0.01, 0.02, 0.05, 0.1, 0.125, 0.25, 0.333, 0.5, 0.667, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 32, 64, 128, 256,
];

export function zoomStep(store: EditorStore, direction: 1 | -1) {
  const current = store.view.camera.zoom;
  const next =
    direction > 0
      ? (STEPS.find((step) => step > current * 1.001) ?? MAX_ZOOM)
      : ([...STEPS].reverse().find((step) => step < current / 1.001) ?? MIN_ZOOM);
  const anchor = store.view.settings.zoomCentersSelection ? selectionCenter(store) : undefined;
  zoomAt(store, next, anchor);
}

function selectionCenter(store: EditorStore) {
  const rect = store.unionRect(store.view.selection);
  if (!rect) return undefined;
  const { camera } = store.view;
  return {
    x: (rect.x + rect.width / 2) * camera.zoom + camera.x,
    y: (rect.y + rect.height / 2) * camera.zoom + camera.y,
  };
}

/** A camera that shows `rect` whole, centred, with some air around it. */
export function cameraFor(
  store: EditorStore,
  rect: Rect,
  options: { maxZoom?: number; padding?: number } = {},
): Camera {
  const size = viewportSize(store);
  const padding = options.padding ?? 64;
  const zoom = clampZoom(
    Math.min(
      (size.width - padding * 2) / Math.max(rect.width, 1),
      (size.height - padding * 2) / Math.max(rect.height, 1),
      options.maxZoom ?? MAX_ZOOM,
    ),
  );
  return {
    zoom,
    x: size.width / 2 - (rect.x + rect.width / 2) * zoom,
    y: size.height / 2 - (rect.y + rect.height / 2) * zoom,
  };
}

export function zoomToFit(store: EditorStore) {
  const rect = store.unionRect(store.childIds(null).filter((id) => !store.node(id)?.hidden));
  if (!rect) {
    const size = viewportSize(store);
    store.set({ camera: { zoom: 1, x: size.width / 2, y: size.height / 2 } });
    return;
  }
  store.set({ camera: cameraFor(store, rect, { maxZoom: 1 }) });
}

export function zoomToSelection(store: EditorStore) {
  const rect = store.unionRect(store.view.selection);
  if (!rect) return zoomToFit(store);
  store.set({ camera: cameraFor(store, rect) });
}

export function zoomTo100(store: EditorStore) {
  zoomAt(store, 1, selectionCenter(store));
}

export function panBy(store: EditorStore, dx: number, dy: number) {
  const { camera } = store.view;
  store.set({ camera: { ...camera, x: camera.x + dx, y: camera.y + dy } });
}

// ---- Interface ----

/** Ctrl . (or Ctrl \): the canvas alone, and back. */
export function toggleInterface(store: EditorStore) {
  const hideUi = !store.view.hideUi;
  store.set({ hideUi });
  if (hideUi) store.notify?.("Press Ctrl . to show the interface");
}

/** Shift . (or Shift \): the left panel in and out, leaving the rest. */
export function toggleLeftPanel(store: EditorStore) {
  store.set({ leftPanel: !store.view.leftPanel, hideUi: false });
}

/** Fired to put the cursor in the search field, once the left panel shows it. */
export const FOCUS_SEARCH = "straye:focus-search";

/** Ctrl F: search in the file, in the left panel (shown if it was hidden), with the cursor in the field. */
export function openSearch(store: EditorStore) {
  store.set({ search: store.view.search ?? "", leftPanel: true, hideUi: false, leftTab: "design" });
  requestAnimationFrame(() => window.dispatchEvent(new Event(FOCUS_SEARCH)));
}

/** How long revealing a layer on another page waits for that page to load. */
const REVEAL_WAIT_MS = 20_000;

/**
 * Selects a layer anywhere in the file and brings it into view: its page first (whose camera is restored or fitted
 * a frame later), then, once that page has drawn, the layer centred at no more than twice the size it is.
 */
export function revealNode(store: EditorStore, id: string, pageId?: string) {
  const node = store.node(id);
  // A paged file holds only the open page's layers: one on another page is revealed once its page has loaded.
  if (!node && pageId && store.shell && pageId !== store.view.pageId) {
    store.setPage(pageId);
    const started = Date.now();
    const unsubscribe = store.subscribe(() => {
      if (store.view.pageId !== pageId || Date.now() - started > REVEAL_WAIT_MS) return unsubscribe();
      if (store.view.pageLoading || !store.node(id)) return;
      unsubscribe();
      revealNode(store, id);
    });
    return;
  }
  if (!node) return;
  const switching = node.pageId !== store.view.pageId;
  store.setPage(node.pageId);
  store.select([id]);
  const frame = () => {
    const rect = store.rect(id);
    if (rect) store.set({ camera: cameraFor(store, rect, { maxZoom: Math.max(2, store.view.camera.zoom) }) });
  };
  if (!switching && store.rect(id)) return frame();
  // A layer whose box only the DOM knows, in an artboard off screen (not mounted, canvas/board-plan.ts), is measured
  // once the selection has brought its artboard in.
  if (!switching) {
    void store.mounted([id]).then((release) => {
      frame();
      release();
    });
    return;
  }
  // Two frames: one for the page to render, one for the page's own camera to settle.
  requestAnimationFrame(() => requestAnimationFrame(frame));
}

// ---- Selection ----

/** Ctrl A: everything next to the selection, or every top-level node on the page. */
export function selectAll(store: EditorStore) {
  const first = store.node(store.view.selection[0]);
  const ids = first ? store.childIds(first.parentId, first.pageId) : store.childIds(null);
  store.select(ids.filter((id) => !store.node(id)?.hidden && !store.node(id)?.locked));
}

/** Enter: into the first selected frame's children, or into its text. */
export function selectChildren(store: EditorStore) {
  const [first] = store.view.selection;
  const node = store.node(first);
  if (!node) return;
  // Text: typing into it, all its words selected (locked, hidden or read-only text stays put).
  if (node.type === "text") {
    store.editText(node.id);
    return;
  }
  const children = store.view.selection.flatMap((id) => store.childIds(id)).filter((id) => !store.node(id)?.hidden);
  if (children.length) store.select(children);
}

/** Esc and Shift Enter: up to the parent, or clear at the top. */
export function selectParent(store: EditorStore) {
  const parents = new Set<string>();
  for (const id of store.view.selection) {
    const parent = store.node(id)?.parentId;
    if (parent) parents.add(parent);
  }
  store.select(parents.size ? Array.from(parents) : []);
}

// ---- Structure ----

export function deleteSelection(store: EditorStore) {
  const ids = store.view.selection.filter((id) => !store.isLocked(id));
  if (!ids.length) return;
  store.checkpoint();
  // A layer inside an instance is the main's, so Delete hides it there instead (an override), as in Figma.
  const inside = ids.filter(isVirtualId);
  if (inside.length) {
    store.edit((doc) => doc.setHidden(inside, true));
    store.notify?.("Hidden in this instance. Layers inside an instance come from its main.");
  }
  const stored = ids.filter((id) => !isVirtualId(id));
  // A paged file's mains with instances on other pages: those pages detach them first (pages.ts).
  if (pagesUsingMains(store, stored).length) {
    void deleteWithMains(store, stored);
    return;
  }
  store.edit((doc) => doc.deleteNodes(stored));
  store.checkpoint();
  store.select([]);
}

export function duplicateSelection(store: EditorStore) {
  const ids = store.view.selection;
  if (!ids.length) return;
  store.checkpoint();
  const result = store.edit((doc) => doc.duplicateNodes(ids));
  store.checkpoint();
  if (!result) return;
  store.select(result.ids);
  noteBreakpointRanges(store, result.ids);
}

/**
 * Duplicated breakpoints start their range at their own width (doc.ts, freeFrom); when another frame of the design
 * already starts there, the copy took the nearest free width. Says so, since its range then needs a look.
 */
export function noteBreakpointRanges(store: EditorStore, copies: string[]) {
  for (const id of copies) {
    const node = store.doc.rawNode(id);
    if (!node?.breakpoint || node.breakpointFrom === undefined) continue;
    const width = Math.round(px(node.styles.width) ?? 0);
    if (node.breakpointFrom === width) continue;
    store.notify?.(
      `${node.name} starts at ${node.breakpointFrom} px, since another frame of this design starts at ${width} px. Set its range in Breakpoints.`,
    );
    return;
  }
}

export const round2 = (value: number) => Math.round(value * 100) / 100;

/** World top-left of a node's unrotated CSS box (what `left` and `top` position before CSS rotates about its center). */
export function unrotatedOrigin(store: EditorStore, id: string): { x: number; y: number } | null {
  const quad = quadOf(store, id);
  if (quad) return { x: quad.cx - quad.width / 2, y: quad.cy - quad.height / 2 };
  const rect = store.rect(id);
  if (!rect) return null;
  const node = store.node(id);
  const width = px(node?.styles.width) ?? rect.width;
  const height = px(node?.styles.height) ?? rect.height;
  return { x: rect.x + rect.width / 2 - width / 2, y: rect.y + rect.height / 2 - height / 2 };
}

/**
 * Wraps the selection in a new frame sized to it, keeping everything where it is on screen. `andThen` runs in the
 * same undo step with the new frame (making it a component, for Ctrl Alt K).
 */
export function wrapInFrame(
  store: EditorStore,
  options: { name?: string; andThen?: (doc: CanvasDoc, frameId: string) => void } = {},
): string | undefined {
  const ids = store.view.selection;
  const first = store.node(ids[0]);
  if (!first) return;
  const siblings = ids.filter((id) => store.node(id)?.parentId === first.parentId);
  const rect = store.unionRect(siblings);
  if (!rect) return;
  const parentFlex = store.isLayoutParent(first.parentId);
  const origins = new Map(siblings.map((id) => [id, unrotatedOrigin(store, id)] as const));
  store.checkpoint();
  const frameId = store.edit((doc) => {
    const styles: StyleInput = { width: Math.round(rect.width), height: Math.round(rect.height) };
    let frameX = rect.x;
    let frameY = rect.y;
    if (first.parentId === null) {
      frameX = Math.round(rect.x);
      frameY = Math.round(rect.y);
      styles.left = frameX;
      styles.top = frameY;
    } else if (!parentFlex) {
      const origin = store.rect(first.parentId);
      const relLeft = Math.round(rect.x - (origin?.x ?? 0));
      const relTop = Math.round(rect.y - (origin?.y ?? 0));
      styles.position = "absolute";
      styles.left = relLeft;
      styles.top = relTop;
      frameX = (origin?.x ?? 0) + relLeft;
      frameY = (origin?.y ?? 0) + relTop;
    }
    const id = doc.wrapInFrame(siblings, { name: options.name ?? "Frame", styles });
    // Children become placed inside the new frame, at their old spots.
    for (const child of siblings) {
      const pos = origins.get(child);
      if (!pos) continue;
      doc.updateStyles(child, {
        position: "absolute",
        left: round2(pos.x - frameX),
        top: round2(pos.y - frameY),
      });
    }
    options.andThen?.(doc, id);
    return id;
  });
  store.checkpoint();
  if (frameId) store.select([frameId]);
  return frameId;
}

/** Ctrl Shift G: takes a frame's children out into its parent, where they appear, and removes the frame. */
export function unwrapFrame(store: EditorStore) {
  // Boolean groups release their children the same way (tools/booleans.ts).
  if (releaseBooleans(store)) return;
  const frames = store.view.selection.filter((id) => store.node(id)?.type === "frame" && !store.isLocked(id));
  if (!frames.length) return;
  const released: string[] = [];
  store.checkpoint();
  store.edit((doc) => {
    for (const frameId of frames) {
      const frame = store.node(frameId);
      if (!frame) continue;
      const children = store.childIds(frameId);
      const origins = new Map(children.map((id) => [id, unrotatedOrigin(store, id)] as const));
      const index = store.childIds(frame.parentId, frame.pageId).indexOf(frameId);
      const flex = store.isLayoutParent(frame.parentId);
      const origin = frame.parentId ? store.rect(frame.parentId) : { x: 0, y: 0 };
      doc.moveNodes(children, { parentId: frame.parentId, pageId: frame.pageId, index });
      for (const id of children) {
        const pos = origins.get(id);
        if (flex || !pos || !origin) doc.updateStyles(id, { position: null, left: null, top: null });
        else
          doc.updateStyles(id, {
            position: frame.parentId ? "absolute" : null,
            left: round2(pos.x - origin.x),
            top: round2(pos.y - origin.y),
          });
      }
      doc.deleteNodes([frameId]);
      released.push(...children);
    }
  });
  store.checkpoint();
  store.select(released);
}

export function toggleHidden(store: EditorStore, ids = store.view.selection) {
  if (!ids.length) return;
  const hide = !ids.every((id) => store.node(id)?.hidden);
  store.edit((doc) => doc.setHidden(ids, hide));
  store.checkpoint();
}

export function toggleLocked(store: EditorStore, ids = store.view.selection) {
  if (!ids.length) return;
  const lock = !ids.every((id) => store.node(id)?.locked);
  store.edit((doc) => doc.setLocked(ids, lock));
  store.checkpoint();
  if (lock) store.select([]);
}

/** Paint order: ] to front, [ to back, Ctrl ] and Ctrl [ one step. */
export function reorder(store: EditorStore, where: "front" | "back" | "forward" | "backward") {
  const ids = store.view.selection;
  const first = store.node(ids[0]);
  if (!first) return;
  const siblings = store.childIds(first.parentId, first.pageId);
  const moving = ids.filter((id) => store.node(id)?.parentId === first.parentId);
  const rest = siblings.filter((id) => !moving.includes(id));
  const firstIndex = siblings.indexOf(moving[0] as string);
  const lastIndex = siblings.indexOf(moving[moving.length - 1] as string);
  let index: number;
  if (where === "front") index = rest.length;
  else if (where === "back") index = 0;
  else if (where === "forward")
    index = Math.min(rest.length, rest.indexOf(siblings[lastIndex + 1] ?? "") + 1 || rest.length);
  else index = Math.max(0, rest.indexOf(siblings[firstIndex - 1] ?? ""));
  store.edit((doc) => doc.moveNodes(moving, { parentId: first.parentId, pageId: first.pageId, index }));
  store.checkpoint();
}

/** Arrow keys: 1px, or 10 with Shift. Placed nodes move; children in a flex flow step through their siblings. */
export function nudge(store: EditorStore, dx: number, dy: number) {
  const ids = store.view.selection.filter((id) => !store.isLocked(id));
  if (!ids.length) return;
  const flow = ids.filter((id) => store.inFlow(id));
  const placed = ids.filter((id) => !store.inFlow(id));
  store.edit((doc) => {
    for (const id of placed) {
      const node = store.node(id);
      if (!node) continue;
      const styles: StyleInput = {};
      if (dx) styles.left = (px(node.styles.left) ?? 0) + dx;
      if (dy) styles.top = (px(node.styles.top) ?? 0) + dy;
      if (node.parentId !== null && !node.styles.position) styles.position = "absolute";
      doc.updateStyles(id, styles);
    }
    const first = store.node(flow[0]);
    if (first?.parentId) {
      // A grid fills its cells in reading order, so either arrow steps through it.
      const direction = store.isGridParent(first.parentId)
        ? dx || dy
        : (store.node(first.parentId)?.styles.flexDirection ?? "row").startsWith("column")
          ? dy
          : dx;
      if (direction) {
        const siblings = store.childIds(first.parentId);
        const at = siblings.indexOf(first.id);
        const rest = siblings.filter((id) => !flow.includes(id));
        const index = direction > 0 ? Math.min(rest.length, at + 1) : Math.max(0, at - 1);
        doc.moveNodes(flow, { parentId: first.parentId, index });
      }
    }
  });
}

/** Grid container properties, cleared when a frame stops being a grid. */
const GRID_OFF: StyleInput = Object.fromEntries(grid.GRID_CONTAINER_PROPS.map((prop) => [prop, null]));

/** Shift A adds flex to the selected frames (a column, like artboards); Alt Shift A takes it off. */
export function setFlex(store: EditorStore, on: boolean) {
  const frames = store.view.selection.filter((id) => store.node(id)?.type === "frame");
  if (!frames.length) return;
  store.edit((doc) => {
    for (const id of frames) {
      if (on)
        doc.updateStyles(id, {
          ...GRID_OFF,
          display: "flex",
          flexDirection: store.node(id)?.styles.flexDirection ?? "column",
        });
      else
        doc.updateStyles(id, {
          ...GRID_OFF,
          display: null,
          flexDirection: null,
          justifyContent: null,
          alignItems: null,
          gap: null,
          flexWrap: null,
        });
    }
  });
  store.checkpoint();
}

/**
 * Turns the selected frames into grids: as many equal columns as they have children, up to three, keeping their
 * gap. Placed children stay placed; children in a flex flow become grid items in the same order.
 */
export function setGrid(store: EditorStore) {
  const frames = store.view.selection.filter((id) => store.node(id)?.type === "frame");
  if (!frames.length) return;
  store.edit((doc) => {
    for (const id of frames) {
      const node = store.node(id);
      if (!node || node.styles.display === "grid") continue;
      const items = store.childIds(id).filter((child) => store.node(child)?.styles.position !== "absolute").length;
      const columns = Math.min(3, Math.max(1, items));
      doc.updateStyles(id, {
        display: "grid",
        gridTemplateColumns: columns === 1 ? "minmax(0, 1fr)" : `repeat(${columns}, minmax(0, 1fr))`,
        gap: node.styles.gap ?? 16,
        flexDirection: null,
        flexWrap: null,
        justifyContent: null,
      });
    }
  });
  store.checkpoint();
}

/** Number keys set opacity: 1 is 10%, 0 is 100%, two quick digits give an exact value. */
let lastDigit: { at: number; digit: string } | null = null;
export function opacityKey(store: EditorStore, digit: string) {
  const ids = store.view.selection;
  if (!ids.length) return;
  const now = Date.now();
  let value = digit === "0" ? 1 : Number(digit) / 10;
  if (lastDigit && now - lastDigit.at < 500) {
    value = Number(`${lastDigit.digit}${digit}`) / 100;
    lastDigit = null;
  } else lastDigit = { at: now, digit };
  store.edit((doc) => doc.updateStyles(ids, { opacity: value >= 1 ? null : value }));
  store.checkpoint();
}

export function goToPage(store: EditorStore, delta: 1 | -1) {
  const pages = store.pages();
  const at = pages.findIndex((page) => page.id === store.view.pageId);
  const next = pages[at + delta];
  if (next) store.setPage(next.id);
}

/** N and Shift N: the next artboard to the right (then down), selected and brought into view. */
export function goToArtboard(store: EditorStore, delta: 1 | -1) {
  const boards = store
    .childIds(null)
    .map((id) => ({ id, rect: store.rect(id) }))
    .filter((entry): entry is { id: string; rect: Rect } => !!entry.rect)
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  if (!boards.length) return;
  const current = boards.findIndex((board) => board.id === store.view.selection[0]);
  const next = boards[(current + delta + boards.length) % boards.length] ?? boards[0];
  if (!next) return;
  store.select([next.id]);
  store.set({ camera: cameraFor(store, next.rect, { maxZoom: store.view.camera.zoom }) });
}
