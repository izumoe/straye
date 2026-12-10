import {
  type Anchor,
  booleanEngineReady,
  CanvasDoc,
  catchUpRenames,
  followRenames,
  isVirtualId,
  keyframesStylesheet,
  type LibraryCopy,
  loadBooleanEngine,
  loadShaderLibrary,
  logAppliedRename,
  type MainEntry,
  type NodeData,
  onBooleanEngineReady,
  type Page,
  parentKey,
  presented,
  type RenameKind,
  readNode,
  recordRename,
  type ShellDoc,
  shaderLibraryReady,
  splitVirtualId,
  type ThemeMode,
  type Token,
} from "@straye/doc";
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import * as Y from "yjs";
import { PageFontIndex } from "./font-index";
import { LayoutCache, modelBox } from "./layout-cache";
import type { PageSource } from "./paged-room";
import { rememberTextType } from "./text-memory";
import { type Undo, UndoCoordinator } from "./undo";

// The editor's state: the Yjs doc (through CanvasDoc), an undo manager scoped to this browser's edits, and the view
// (camera, tool, selection, what is being dragged). React reads it through the hooks at the bottom, each of which
// only re-renders when the value it picked changes. Doc reads are cached per node, so a style change on one node
// re-renders that node and nothing else.

export type Tool = "move" | "scale" | "hand" | "frame" | "rectangle" | "text" | "comment" | "pen" | "zoom";
export type Camera = { x: number; y: number; zoom: number };
export type Rect = { x: number; y: number; width: number; height: number };
/** A snapping guide in world coordinates: a line at `at` on `axis`, drawn from `from` to `to`. */
export type ManualGuide = { id: string; axis: "x" | "y"; at: number };
export type Guide = { axis: "x" | "y"; at: number; from: number; to: number };
/** A distance label between two rects, in world coordinates. */
export type Measure = { axis: "x" | "y"; at: number; from: number; to: number };
export type Line = { x1: number; y1: number; x2: number; y2: number };

export type Settings = {
  pixelGrid: boolean;
  snapToPixel: boolean;
  zoomCentersSelection: boolean;
  numberKeysZoom: boolean;
  invertZoom: boolean;
  wheelZooms: boolean;
  rightClickPan: boolean;
  deepSelection: boolean;
  layoutGuides: boolean;
  rulers: boolean;
  cursors: boolean;
  comments: boolean;
  /**
   * Everything that moves plays on the canvas: shader and video fills and CSS animations (the zoom menu's "Play
   * motion", motion/clock.ts). Off, each holds its current frame.
   */
  playMotion: boolean;
  /** Motion plays even when the system asks for reduced motion (offered in the zoom menu only then). */
  motionDespiteReducedMotion: boolean;
  /**
   * Agents' work shows without motion: the working outline appears without easing in and the working robot holds
   * still (the zoom menu's "Reduce agent animations", app.css [data-calm-agents]). The canvas's own motion is
   * playMotion's.
   */
  reduceAgentMotion: boolean;
  /** Arrow key steps (Nudge settings in the file menu); Shift uses the large one. */
  nudgeSmall: number;
  nudgeLarge: number;
  /** The left panel's width, dragged from its edge. */
  leftWidth: number;
  /** The Pages list's height, dragged from the line under it; null fits the pages, up to half the panel. */
  pagesHeight: number | null;
  /** Which canvas edge the floating toolbar docks to. */
  toolbarPosition: ToolbarPosition;
};

export type ToolbarPosition = "bottom" | "left" | "right" | "top";

/** The on and off settings (the zoom menu's toggles). */
export type ToggleSetting = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

export const DEFAULT_SETTINGS: Settings = {
  pixelGrid: true,
  snapToPixel: true,
  zoomCentersSelection: false,
  numberKeysZoom: false,
  invertZoom: false,
  wheelZooms: false,
  rightClickPan: false,
  deepSelection: false,
  layoutGuides: true,
  rulers: false,
  cursors: true,
  comments: true,
  playMotion: true,
  motionDespiteReducedMotion: false,
  reduceAgentMotion: false,
  nudgeSmall: 1,
  nudgeLarge: 8,
  leftWidth: 240,
  pagesHeight: null,
  toolbarPosition: "bottom",
};

export type View = {
  pageId: string;
  /** A paged file's open page is still loading: the canvas waits, and edits are refused until it is here. */
  pageLoading: boolean;
  selection: string[];
  hover: string | null;
  tool: Tool;
  camera: Camera;
  /** The text node being typed into on the canvas. */
  editingText: string | null;
  /**
   * Where the caret or selection is in the text being typed into (UTF-16 offsets, start before end): what the
   * inspector formats and Inspect describes (rich-text.ts). Kept while focus is in the inspector or the link field.
   */
  textRange: { id: string; start: number; end: number } | null;
  /** The link field open over the text being typed into (Ctrl K), for that range. */
  linkEdit: { id: string; start: number; end: number } | null;
  /** The layer being renamed in the layers panel. */
  renaming: string | null;
  marquee: Rect | null;
  guides: Guide[];
  manualGuides: ManualGuide[];
  measures: Measure[];
  /** Where a dragged node would land in a flex parent. */
  dropLine: Line | null;
  /** The frame a drag or draw would put nodes into, outlined while it is the target. */
  dropTarget: string | null;
  /** The grid cell a dragged grid item would land in (1-based lines), drawn with its column and row. */
  gridDrop: { gridId: string; column: number; row: number; rect: Rect; label: string } | null;
  /**
   * The live width preview of a responsive design (canvas/breakpoint-preview.tsx): the base it previews and the
   * screen width being shown. Local to this browser, never stored.
   */
  widthPreview: { baseId: string; width: number } | null;
  /** The rectangle being drawn with a creation tool. */
  draft: Rect | null;
  /** Outline following the pointer while a flow child is dragged. */
  ghost: Rect | null;
  /** Space held, or the hand tool: the canvas pans. */
  panning: boolean;
  preview: ThemeMode;
  leftTab: "design" | "theme" | "assets";
  /**
   * The right panel's tab: the inspector, prototyping, or developer inspect (read only; the default for people who
   * can only view).
   */
  rightTab: "design" | "prototype" | "inspect";
  expanded: ReadonlySet<string>;
  settings: Settings;
  readOnly: boolean;
  /** Bumped when the camera or layout changes, so overlays re-measure. */
  layoutTick: number;
  /**
   * Bumped once per doc change (layoutTick also moves a frame later, for what measures the DOM). Panels that only
   * read the doc follow this, so a drag doesn't render them twice per pointer move.
   */
  docTick: number;
  hotkeys: boolean;
  commandPalette: boolean;
  /** Vector tools: the path being drawn with the pen, and the SVG whose points are being edited. */
  pen: PenDraft | null;
  /** With the pen and no path in progress: the open path end under the pointer, which a click carries on. */
  penEnd: { x: number; y: number } | null;
  pathEdit: PathEdit | null;
  /** The Nudge settings dialog is open. */
  nudgeSettings: boolean;
  /** Alt is held: distances from the selection to what the pointer is over. */
  measuring: boolean;
  /** A gradient fill whose on-canvas handles show (its fill editor is open). */
  gradientEdit: { id: string; layer: number } | null;
  /** The layer whose mesh gradient spots show as handles on the canvas (the shader editor's "Edit points"). */
  meshEdit: string | null;
  /**
   * The right-click menu, where it opened (client coordinates), the layers under the pointer there, and whether it
   * only lists those layers (Ctrl right-click, the "Select layer" list).
   */
  contextMenu: { x: number; y: number; under: string[]; layersOnly: boolean } | null;
  /** Ctrl . hides the whole interface around the canvas; Shift . only the left panel (a minimal UI). */
  hideUi: boolean;
  leftPanel: boolean;
  /** Ctrl F: the query searching the file's layer names and text, or null when search is closed. */
  search: string | null;
  /** Several layers rotated together: their shared outline stays turned while the same selection lasts. */
  selectionAngle: { key: string; angle: number } | null;
  /** The team libraries dialog, and the dialog that publishes this file as one (libraries.tsx). */
  librariesDialog: boolean;
  publishDialog: boolean;
};

/**
 * A path being drawn: anchors in world coordinates, and the frame it will land in. `continues` is set when the pen
 * picked up an open path at one of its ends: the draft then starts with that path's anchors (`count` of them) and
 * finishing writes the longer path back into its SVG.
 */
export type PenDraft = {
  container: string | null;
  anchors: Anchor[];
  hover: { x: number; y: number } | null;
  nodeId?: string | null;
  continues?: { id: string; path: number; sub: number; fromStart: boolean; count: number };
  appendTo?: { id: string; path: number; sub?: number; baseCount?: number };
  attachTo?: { id: string; path: number; sub: number; anchor: number; isOpenEnd: boolean; fromStart: boolean };
  snapTarget?: string | null;
};
/** Path edit mode on an SVG node: which points are selected (path is the n-th path element in its markup). */
export type PointRef = { path: number; sub: number; anchor: number };
export type PathEditMode = "move" | "bend" | "cut" | "paint";
export type PathEdit = {
  id: string;
  selected: PointRef[];
  selectedVertices?: string[];
  mode?: PathEditMode;
  marquee?: { x1: number; y1: number; x2: number; y2: number } | null;
  hover?: { kind: "segment" | "anchor"; x: number; y: number } | null;
  hoverFace?: { polygon: { x: number; y: number }[]; filled: boolean } | null;
  paintColor?: string;
  snapGuides?: { x1: number; y1: number; x2: number; y2: number }[];
  snapPoint?: { x: number; y: number } | null;
};

const SETTINGS_KEY = "straye.editor-settings";

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const saved = JSON.parse(raw) as Partial<Settings> & { animateShaders?: boolean };
    // "Animate shaders" became "Play motion": a choice made under the old name carries over.
    if (saved.playMotion === undefined && typeof saved.animateShaders === "boolean")
      saved.playMotion = saved.animateShaders;
    delete saved.animateShaders;
    return { ...DEFAULT_SETTINGS, ...saved };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

type Listener = () => void;

/** A page of a file stored per page, as the store holds it once loaded: its doc and its own undo manager. */
type PageDoc = {
  ydoc: Y.Doc;
  doc: CanvasDoc;
  undo: Y.UndoManager | null;
  /** Catches the page up on token renames, in an origin nobody undoes. */
  writer: CanvasDoc | null;
};

const CAPTURE_MS = 400;

export class EditorStore {
  private currentYdoc: Y.Doc;
  private currentDoc: CanvasDoc;
  /**
   * The doc the editor shows. For a file stored per page (packages/doc shell.ts) it is the open page's, on the
   * file's shell, and it changes when the page does; read it each time rather than keeping it.
   */
  get doc(): CanvasDoc {
    return this.currentDoc;
  }
  get ydoc(): Y.Doc {
    return this.currentYdoc;
  }
  /** One manager for a whole-file doc; for a paged file, one per doc kept in one order (undo.ts). */
  readonly undo: Undo;
  /** A paged file's shell: pages, tokens, libraries and what each page publishes. Null for a whole-file doc. */
  readonly shell: ShellDoc | null;
  /** Where a paged file's pages come from (paged-room.ts), when the store follows page switches. */
  readonly source: PageSource | null;
  /** Tags this browser's transactions. */
  readonly origin = { editor: true };
  view: View;

  /** DOM elements of rendered nodes, registered by NodeView. */
  readonly elements = new Map<string, HTMLElement>();
  viewport: HTMLElement | null = null;
  /** The viewport's size on screen, kept by the canvas (a ResizeObserver), for what is mounted (board-plan.ts). */
  viewportSize = { width: 0, height: 0 };

  /**
   * Artboards something needs mounted as live DOM whether or not they are in view (an export, a thumbnail, an audit
   * measuring a frame), counted per caller. The canvas mounts these with what is on screen.
   */
  private readonly pins = new Map<string, number>();
  private readonly mountListeners = new Set<Listener>();

  /** Keeps the artboards holding `ids` mounted until the returned function is called. */
  pin(ids: readonly string[]): () => void {
    const roots = Array.from(new Set(ids.filter((id) => this.nodes.has(id)).map((id) => this.layout.rootOf(id))));
    for (const root of roots) this.pins.set(root, (this.pins.get(root) ?? 0) + 1);
    if (roots.length) this.mountsChanged();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const root of roots) {
        const count = (this.pins.get(root) ?? 1) - 1;
        if (count > 0) this.pins.set(root, count);
        else this.pins.delete(root);
      }
      if (roots.length) this.mountsChanged();
    };
  }

  pinnedRoots(): ReadonlySet<string> {
    return new Set(this.pins.keys());
  }

  /**
   * Pins the artboards holding `ids` and resolves once their layers are on the canvas (or after a second, if the
   * canvas isn't there), for work that reads the DOM: exports, thumbnails. Call the returned function when done.
   */
  async mounted(ids: readonly string[]): Promise<() => void> {
    const release = this.pin(ids);
    const ready = () => ids.every((id) => !this.nodes.has(id) || this.elements.get(id)?.isConnected);
    for (let frame = 0; frame < 60 && !ready() && typeof requestAnimationFrame === "function"; frame++)
      await new Promise((resolve) => requestAnimationFrame(resolve));
    return release;
  }

  /** Wakes `listener` when pins or the viewport's size change. */
  subscribeMounts(listener: Listener): () => void {
    this.mountListeners.add(listener);
    return () => {
      this.mountListeners.delete(listener);
    };
  }

  mountsChanged() {
    for (const listener of this.mountListeners) listener();
  }
  /**
   * Where the pointer entered text editing (client coordinates), read once by the text editor as it mounts: a
   * double click selects the word there, a text-tool click puts the caret there. Null for Enter, which selects all.
   */
  caretHint: { x: number; y: number; word: boolean } | null = null;
  /** Uploads an image for this file and resolves to its URL. Set by the editor once it has a room pass. */
  upload: ((file: Blob) => Promise<string>) | null = null;
  /** Shows an error to the person (a toast). */
  onError: ((error: unknown) => void) | null = null;
  /** Shows a short confirmation to the person (a toast), like "Copied as Tailwind". */
  notify: ((message: string) => void) | null = null;
  /**
   * This file's id and a fresh room pass, for Convex calls on the file (search, libraries), detaching library
   * instances on pages this browser hasn't loaded (convex/docOps.ts detach), and publishing and reading team
   * libraries (convex/libraries.ts). Set by the editor.
   */
  room: {
    fileId: string;
    token: () => Promise<string>;
    detach?: (pageIds: string[], refs: string[]) => Promise<void>;
    /** Publishes this file's components and tokens as its library's next version. */
    publishLibrary?: (
      library: Pick<LibraryCopy, "nodes" | "tokens">,
      note: string,
    ) => Promise<{ version: number; name: string; publishedAt: number }>;
    /** A team library's latest version, or with null this file's own last published one. */
    latestLibrary?: (libraryFileId: string | null) => Promise<LibraryCopy>;
    /**
     * Keeps the Spline scene at a code export URL with this file (convex/uploadsNode.ts fetchSplineScene): the kept
     * copy's URL and the export's URL as Spline gives it.
     */
    keepSplineScene?: (url: string) => Promise<{ url: string; sourceUrl: string }>;
  } | null = null;

  private nodes = new Map<string, NodeData>();
  private fonts = new PageFontIndex();
  private children = new Map<string, string[]>();
  /** Layers' boxes in world units, from the model or read once from the DOM (layout-cache.ts). */
  readonly layout: LayoutCache = new LayoutCache({
    node: (id) => this.nodes.get(id),
    childIds: (id) => this.children.get(id) ?? EMPTY,
  });
  /** Instances' expansions (components.ts): the virtual ids each added to `nodes`, and what each read. */
  private expanded = new Map<string, { ids: string[]; deps: Set<string> }>();
  private pageList: Page[] = [];
  private tokenList: Token[] = [];
  private listeners = new Set<Listener>();
  private emitQueued = false;
  /**
   * Listeners for one node, one children list or one view field. A file holds thousands of nodes and every node and
   * layer row reads its own; woken only when what they read changed, a pointermove no longer runs a selector per
   * node. Dirty ids gather between emits and are flushed with the next one.
   */
  private readonly nodeListeners = new Map<string, Set<Listener>>();
  private readonly childListeners = new Map<string, Set<Listener>>();
  private readonly fieldListeners = new Map<keyof View, Set<Listener>>();
  private readonly dirtyNodes = new Set<string>();
  private readonly dirtyChildren = new Set<string>();
  private allDirty = false;
  private notifiedView: View | null = null;

  // A paged file's docs: one undo manager for the shell and one per loaded page, in one order (undo.ts).
  private coordinator: UndoCoordinator | null = null;
  private shellUndo: Y.UndoManager | null = null;
  private readonly pageDocs = new Map<string, PageDoc>();
  /** The open page while its doc loads: empty, never synced, and refusing edits (view.pageLoading). */
  private placeholder: PageDoc | null = null;
  private unsubscribeSource: (() => void) | null = null;
  /** Tags catching a page up on token renames made elsewhere (paged.ts), which is nobody's undo step. */
  private readonly renamesOrigin = { renames: true };
  /** Listeners for this browser's doc updates, on every doc the store holds (observeUpdates). */
  private readonly updateListeners = new Set<(update: Uint8Array, origin: unknown) => void>();

  /**
   * A whole-file doc: `new EditorStore(ydoc, { readOnly })`. A paged file (packages/doc shell.ts): with `source`,
   * the live editor, which swaps the open page's doc in as the page changes; with `shell` and `pageId`, one page doc
   * shown as it is (the prototype player's copy).
   */
  constructor(
    ydoc: Y.Doc | null,
    options: { readOnly: boolean; source?: PageSource; shell?: ShellDoc; pageId?: string },
  ) {
    this.source = options.source ?? null;
    this.shell = options.source?.shell ?? options.shell ?? null;
    let pageId = "";
    let loading = false;
    if (!this.shell) {
      this.currentYdoc = ydoc ?? new Y.Doc();
      this.currentDoc = new CanvasDoc(this.currentYdoc, { origin: this.origin });
      const undo = new Y.UndoManager(
        [
          this.doc.pagesArray,
          this.doc.nodesMap,
          this.doc.tokensMap,
          this.doc.textStylesMap,
          this.doc.librariesMap,
          this.doc.keyframesMap,
        ],
        { trackedOrigins: new Set([this.origin]), captureTimeout: CAPTURE_MS },
      );
      // Undo brings back the selection that went with the change.
      undo.on("stack-item-added", (event: { stackItem: { meta: Map<string, unknown> } }) => {
        event.stackItem.meta.set("selection", this.view.selection);
      });
      undo.on("stack-item-popped", (event: { stackItem: { meta: Map<string, unknown> } }) => {
        const selection = (event.stackItem.meta.get("selection") as string[] | undefined) ?? [];
        this.set({ selection: selection.filter((id) => this.nodes.has(id)) });
      });
      this.undo = undo;
    } else {
      const shell = this.shell;
      const coordinator = new UndoCoordinator({
        captureTimeout: CAPTURE_MS,
        selection: () => this.view.selection,
        restore: (selection) => this.set({ selection: selection.filter((id) => this.nodes.has(id)) }),
      });
      this.coordinator = coordinator;
      this.undo = coordinator;
      this.shellUndo = new Y.UndoManager(
        [shell.pagesArray, shell.tokensMap, shell.textStylesMap, shell.librariesMap, shell.keyframesMap],
        {
          trackedOrigins: new Set([this.origin]),
          captureTimeout: CAPTURE_MS,
        },
      );
      coordinator.add(this.shellUndo);
      this.followRenameUndo(shell, this.shellUndo);
      shell.ydoc.on("update", this.onAnyUpdate);
      pageId = options.pageId ?? this.source?.current ?? shell.pages()[0]?.id ?? "";
      const page = ydoc ?? (pageId ? (this.source?.page(pageId) ?? null) : null);
      const entry = page ? this.pageDoc(pageId, page) : this.blankPage(pageId);
      loading = !page;
      this.currentYdoc = entry.ydoc;
      this.currentDoc = entry.doc;
    }

    this.view = {
      pageId,
      pageLoading: loading,
      selection: [],
      hover: null,
      tool: "move",
      camera: { x: 0, y: 0, zoom: 1 },
      editingText: null,
      textRange: null,
      linkEdit: null,
      renaming: null,
      marquee: null,
      guides: [],
      manualGuides: [],
      measures: [],
      dropLine: null,
      dropTarget: null,
      gridDrop: null,
      widthPreview: null,
      draft: null,
      ghost: null,
      panning: false,
      preview: "light",
      leftTab: "design",
      rightTab: options.readOnly ? "inspect" : "design",
      expanded: new Set(),
      settings: typeof window === "undefined" ? DEFAULT_SETTINGS : loadSettings(),
      readOnly: options.readOnly,
      layoutTick: 0,
      docTick: 0,
      hotkeys: false,
      commandPalette: false,
      pen: null,
      penEnd: null,
      pathEdit: null,
      nudgeSettings: false,
      measuring: false,
      gradientEdit: null,
      meshEdit: null,
      contextMenu: null,
      hideUi: false,
      leftPanel: true,
      search: null,
      selectionAngle: null,
      librariesDialog: false,
      publishDialog: false,
    };

    this.attach();
  }

  private attached = false;

  /**
   * Starts following the doc. Paired with detach() in an effect, so React's strict mode (which runs effects twice)
   * leaves the store attached rather than torn down.
   */
  attach() {
    if (this.attached) return;
    this.attached = true;
    this.rebuildAll();
    this.followPage();
    this.doc.pagesArray.observeDeep(this.onPages);
    this.doc.tokensMap.observe(this.onTokens);
    this.doc.textStylesMap.observe(this.onTextStyles);
    this.doc.keyframesMap.observe(this.onKeyframes);
    this.onKeyframes();
    this.doc.librariesMap.observe(this.onLibraries);
    // A paged file: mains republished from other pages redraw instances here, and their meta feeds the panels.
    this.shell?.mainsMap.observe(this.onMains);
    this.shell?.pageMetaMap.observe(this.onMeta);
    if (this.source) {
      this.unsubscribeSource = this.source.subscribe(this.onSource);
      this.onSource();
      // The editor is made once its room is ready, so the open page's doc is usually taken in the constructor and
      // onSource finds nothing new to show: the page is open, and moved into the fields here. After the current task's
      // work, since the constructor attaches while React renders the editor, and the write would update other
      // components in the middle of that render.
      queueMicrotask(() => {
        if (this.attached) this.migrateTransforms(this.view.pageId);
      });
    }
    this.queueEmit();
  }

  /**
   * paper.js and the shader library are loaded when the page first holds a boolean group or a shader fill (here or
   * from a collaborator), not with the editor. Instances drawing boolean groups are expanded again once paper.js is
   * here (until then they show their main's results).
   */
  private needEngines(node: NodeData) {
    if (node.boolean && !booleanEngineReady() && !this.booleanWait) {
      this.booleanWait = onBooleanEngineReady(() => {
        this.booleanWait?.();
        if (this.attached && this.expanded.size) {
          this.rebuildAll();
          this.queueEmit();
        }
      });
      void loadBooleanEngine();
    }
    if (node.shader && !shaderLibraryReady()) void loadShaderLibrary();
  }

  private booleanWait: (() => void) | null = null;

  /** Tags boolean repairs, which are nobody's undo step. */
  private readonly repairOrigin = { booleanRepair: true };
  private unwatchBooleans: (() => void) | null = null;

  detach() {
    if (!this.attached) return;
    this.attached = false;
    this.unfollowPage();
    this.doc.pagesArray.unobserveDeep(this.onPages);
    this.doc.tokensMap.unobserve(this.onTokens);
    this.doc.textStylesMap.unobserve(this.onTextStyles);
    this.doc.keyframesMap.unobserve(this.onKeyframes);
    this.doc.librariesMap.unobserve(this.onLibraries);
    this.shell?.mainsMap.unobserve(this.onMains);
    this.shell?.pageMetaMap.unobserve(this.onMeta);
    this.unsubscribeSource?.();
    this.unsubscribeSource = null;
  }

  /** Follows the shown doc's nodes: the whole file's, or the open page's. */
  private followPage() {
    this.doc.nodesMap.observeDeep(this.onNodes);
    // Boolean results someone else's concurrent edit left stale are worked out again here, in an origin the undo
    // manager doesn't track (CanvasDoc.watchBooleans). People who can only view leave that to editors.
    if (!this.view.readOnly) this.unwatchBooleans = this.doc.watchBooleans(this.repairOrigin);
  }

  private unfollowPage() {
    this.doc.nodesMap.unobserveDeep(this.onNodes);
    this.unwatchBooleans?.();
    this.unwatchBooleans = null;
  }

  // ---- A paged file's pages (packages/doc shell.ts) ----

  /** The store's doc for a loaded page: a CanvasDoc on the shell, with its own undo manager in the shared order. */
  private pageDoc(pageId: string, ydoc: Y.Doc): PageDoc {
    const shell = this.shell;
    if (!shell) throw new Error("Only a paged file has page docs.");
    const known = this.pageDocs.get(pageId);
    if (known?.ydoc === ydoc) return known;
    if (known) this.dropPage(pageId);
    const doc = new CanvasDoc(ydoc, { shell, pageId, origin: this.origin });
    // Renames made here go on the shell's log for the other pages (paged.ts), and are remembered with the undo step
    // they belong to (followRenameUndo).
    followRenames(doc);
    const logged = doc.onTokenRename;
    doc.onTokenRename = (from, to, kind) => {
      logged?.(from, to, kind);
      this.stepRenames.push({ pageId, from, to, ...(kind ? { kind } : {}) });
    };
    const undo = new Y.UndoManager([doc.nodesMap], {
      trackedOrigins: new Set([this.origin]),
      captureTimeout: CAPTURE_MS,
    });
    this.coordinator?.add(undo);
    const writer = new CanvasDoc(ydoc, { shell, pageId, origin: this.renamesOrigin });
    const entry: PageDoc = { ydoc, doc, undo, writer };
    ydoc.on("update", this.onAnyUpdate);
    this.pageDocs.set(pageId, entry);
    return entry;
  }

  /** Token renames made in the edit going on now, for the shell's undo step (followRenameUndo). */
  private stepRenames: { pageId: string; from: string; to: string; kind?: RenameKind }[] = [];

  /**
   * A token rename undone puts its inverse on the shell's rename log, and redone puts it there again: the log only
   * grows, and the other pages (which applied the rename when they caught up) follow the undo the way they followed
   * the rename. The page the undo itself reverted counts the entry as applied. Each step's renames ride on the shell
   * manager's stack item, and move to the item Yjs pushes for the way back.
   */
  private followRenameUndo(shell: ShellDoc, undo: Y.UndoManager) {
    type Renamed = { pageId: string; from: string; to: string; kind?: RenameKind };
    const remember = (event: { stackItem: { meta: Map<string, unknown> }; type: "undo" | "redo" }) => {
      if (event.type !== "undo" || undo.undoing || undo.redoing || !this.stepRenames.length) return;
      const before = (event.stackItem.meta.get("renames") as Renamed[] | undefined) ?? [];
      event.stackItem.meta.set("renames", [...before, ...this.stepRenames]);
      this.stepRenames = [];
    };
    undo.on("stack-item-added", remember);
    undo.on("stack-item-updated", remember);
    undo.on("stack-item-popped", (event: { stackItem: { meta: Map<string, unknown> }; type: "undo" | "redo" }) => {
      const renames = event.stackItem.meta.get("renames") as Renamed[] | undefined;
      if (!renames?.length) return;
      const undoing = event.type === "undo";
      for (const rename of undoing ? [...renames].reverse() : renames) {
        const [from, to] = undoing ? [rename.to, rename.from] : [rename.from, rename.to];
        const writer = this.pageDocs.get(rename.pageId)?.writer;
        if (writer) logAppliedRename(writer, from, to, rename.kind);
        else recordRename(shell, from, to, undefined, rename.kind);
      }
      const back = undoing ? undo.redoStack : undo.undoStack;
      back[back.length - 1]?.meta.set("renames", renames);
    });
  }

  /** The open page while it loads. */
  private blankPage(pageId: string): PageDoc {
    const shell = this.shell;
    if (!shell) throw new Error("Only a paged file has page docs.");
    if (this.placeholder?.doc.pageId === pageId) return this.placeholder;
    this.placeholder?.doc.dispose();
    const ydoc = new Y.Doc();
    this.placeholder = {
      ydoc,
      doc: new CanvasDoc(ydoc, { shell, pageId, origin: this.origin }),
      undo: null,
      writer: null,
    };
    return this.placeholder;
  }

  private dropPage(pageId: string) {
    const entry = this.pageDocs.get(pageId);
    if (!entry) return;
    this.pageDocs.delete(pageId);
    if (entry.undo) {
      this.coordinator?.remove(entry.undo);
      entry.undo.destroy();
    }
    entry.doc.dispose();
    entry.writer?.dispose();
    entry.ydoc.off("update", this.onAnyUpdate);
  }

  /**
   * Shows a page: its doc once loaded, else a blank one until it is (view.pageLoading). Opening a page catches it
   * up on token renames made on other pages, an empty page too.
   */
  private showPage(pageId: string, ydoc: Y.Doc | null) {
    const entry = ydoc ? this.pageDoc(pageId, ydoc) : this.blankPage(pageId);
    if (entry.doc !== this.currentDoc) {
      if (this.attached) this.unfollowPage();
      this.currentYdoc = entry.ydoc;
      this.currentDoc = entry.doc;
      if (this.attached) {
        this.followPage();
        this.rebuildAll();
      }
    }
    if (this.view.pageLoading !== !ydoc) this.view = { ...this.view, pageLoading: !ydoc };
    if (ydoc) {
      this.catchUpRenames();
      this.migrateTransforms(pageId);
    }
    this.queueEmit();
  }

  /** Pages whose transform CSS was moved into the fields this session. */
  private readonly migratedPages = new Set<Y.Doc>();

  /**
   * Moves the open page's transform strings into the fields (@straye/doc transform.ts) once it has loaded, in an
   * origin nobody undoes, so it syncs like any edit and every client and the MCP read the same fields.
   */
  private migrateTransforms(pageId: string) {
    if (this.view.readOnly || this.view.pageLoading) return;
    const writer = this.pageDocs.get(pageId)?.writer;
    if (!writer || writer.ydoc !== this.currentYdoc || this.migratedPages.has(writer.ydoc)) return;
    this.migratedPages.add(writer.ydoc);
    writer.migrateTransforms();
  }

  /** The source connected, loaded or let go of pages. */
  private onSource = () => {
    const source = this.source;
    if (!source) return;
    for (const pageId of Array.from(this.pageDocs.keys()))
      if (source.page(pageId) !== this.pageDocs.get(pageId)?.ydoc && pageId !== this.view.pageId) this.dropPage(pageId);
    const open = source.page(this.view.pageId);
    if (open !== this.currentYdoc) this.showPage(this.view.pageId, open);
  };

  /**
   * Applies to the open page the token renames other pages made that it hasn't, in an origin nobody undoes. Runs on
   * open and before each edit, so a rename made here never meets styles still using an older name.
   */
  private catchUpRenames() {
    if (this.view.readOnly || this.view.pageLoading) return;
    const writer = this.pageDocs.get(this.view.pageId)?.writer;
    if (writer && writer.ydoc === this.currentYdoc) catchUpRenames(writer);
  }

  private onAnyUpdate = (update: Uint8Array, origin: unknown) => {
    for (const listener of this.updateListeners) listener(update, origin);
  };

  /**
   * Calls `listener` for every update to the docs this store holds: the whole file's, or a paged file's shell and
   * every page loaded while it listens. Filter on `origin` for this browser's own edits.
   */
  observeUpdates(listener: (update: Uint8Array, origin: unknown) => void): () => void {
    if (!this.shell) {
      const ydoc = this.currentYdoc;
      ydoc.on("update", listener);
      return () => ydoc.off("update", listener);
    }
    this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  /**
   * A loaded page's doc, for changes that reach past the open page (moving layers to another page, duplicating a
   * page): it connects and loads the page if it isn't. Its edits go in the same undo order as the open page's.
   */
  async loadPage(pageId: string): Promise<CanvasDoc> {
    if (!this.source) throw new Error("Only a paged file loads pages.");
    if (pageId === this.view.pageId && !this.view.pageLoading) return this.doc;
    const ydoc = await this.source.load(pageId);
    return this.pageDoc(pageId, ydoc).doc;
  }

  /** A paged file's loaded pages other than the open one: what search reads live besides the open page. */
  otherLoadedPages(): { pageId: string; doc: CanvasDoc }[] {
    return Array.from(this.pageDocs)
      .filter(([pageId]) => pageId !== this.view.pageId)
      .map(([pageId, entry]) => ({ pageId, doc: entry.doc }));
  }

  /** Connects a page ahead of opening it (hovered in the pages list). */
  preloadPage(pageId: string) {
    this.source?.preload(pageId);
  }

  private onMains = (event: Y.YMapEvent<MainEntry>) => {
    const touched = new Set<string>();
    for (const [key, change] of event.changes.keys) {
      touched.add(key);
      for (const node of (change.oldValue as MainEntry | undefined)?.nodes ?? []) touched.add(node.id);
      for (const node of this.shell?.mainsMap.get(key)?.nodes ?? []) touched.add(node.id);
    }
    this.refreshInstances(touched);
    this.commitChildren();
    this.queueEmit();
  };

  private onMeta = () => this.queueEmit();

  // ---- Subscriptions ----

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Wakes `listener` when node `id` changes in the cache (added, edited, re-expanded or dropped). */
  subscribeNode(id: string, listener: Listener): () => void {
    return keyed(this.nodeListeners, id, listener);
  }

  /** Wakes `listener` when the children list under `key` (parentKey) changes. */
  subscribeChildren(key: string, listener: Listener): () => void {
    return keyed(this.childListeners, key, listener);
  }

  /** Wakes `listener` when one view field changes. */
  subscribeField(field: keyof View, listener: Listener): () => void {
    return keyed(this.fieldListeners, field, listener);
  }

  private emit() {
    for (const listener of this.listeners) listener();
    if (this.allDirty) {
      this.allDirty = false;
      this.dirtyNodes.clear();
      this.dirtyChildren.clear();
      for (const set of this.nodeListeners.values()) for (const listener of set) listener();
      for (const set of this.childListeners.values()) for (const listener of set) listener();
    } else {
      if (this.dirtyNodes.size) {
        const ids = Array.from(this.dirtyNodes);
        this.dirtyNodes.clear();
        for (const id of ids) for (const listener of this.nodeListeners.get(id) ?? NO_LISTENERS) listener();
      }
      if (this.dirtyChildren.size) {
        const keys = Array.from(this.dirtyChildren);
        this.dirtyChildren.clear();
        for (const key of keys) for (const listener of this.childListeners.get(key) ?? NO_LISTENERS) listener();
      }
    }
    const before = this.notifiedView;
    const view = this.view;
    if (before === view) return;
    this.notifiedView = view;
    for (const [field, set] of this.fieldListeners) {
      if (before && before[field] === view[field]) continue;
      for (const listener of set) listener();
    }
  }

  set(patch: Partial<View> | ((view: View) => Partial<View>)) {
    const next = typeof patch === "function" ? patch(this.view) : patch;
    let changed = false;
    for (const key of Object.keys(next) as (keyof View)[]) {
      if (this.view[key] !== next[key]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    const before = this.view;
    this.view = { ...this.view, ...next };
    this.viewMoved(before, this.view);
    this.emit();
    // Someone made an editor while the page was open (their role changed, or the window grew past a phone's).
    if (before.readOnly && !this.view.readOnly) this.migrateTransforms(this.view.pageId);
  }

  /**
   * What a view change means for the boxes kept in `layout`: a new camera only delays keeping DOM reads until the
   * world has been drawn there (boxes are in world units); tokens' preview, the width preview, text editing, a page
   * switch or a layout tick asked for by fonts and images can move anything.
   */
  private viewMoved(before: View, after: View) {
    if (
      before.preview !== after.preview ||
      before.widthPreview !== after.widthPreview ||
      before.editingText !== after.editingText ||
      before.pageId !== after.pageId ||
      before.layoutTick !== after.layoutTick
    )
      this.layout.invalidate();
    else if (before.camera !== after.camera) this.layout.domStale();
  }

  setSettings(patch: Partial<Settings>) {
    const settings = { ...this.view.settings, ...patch };
    this.set({ settings });
    // Saved once a drag of a panel edge settles, not on every pointermove of it.
    if (this.saveSettings) clearTimeout(this.saveSettings);
    this.saveSettings = setTimeout(() => {
      this.saveSettings = null;
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.view.settings));
      } catch {
        // Private mode: settings last for this tab.
      }
    }, 250);
  }

  private saveSettings: ReturnType<typeof setTimeout> | null = null;

  /** Saves a settings change still waiting (the tab is going away). */
  flushSettings() {
    if (!this.saveSettings) return;
    clearTimeout(this.saveSettings);
    this.saveSettings = null;
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.view.settings));
    } catch {
      // Private mode: settings last for this tab.
    }
  }

  /** Coalesces doc-driven notifications to one per microtask. */
  private queueEmit() {
    if (this.emitQueued) return;
    this.emitQueued = true;
    queueMicrotask(() => {
      this.emitQueued = false;
      this.view = { ...this.view, layoutTick: this.view.layoutTick + 1, docTick: this.view.docTick + 1 };
      this.emit();
      // Panels that read sizes from the DOM see the new layout one frame later, once React has committed it.
      if (typeof requestAnimationFrame === "function" && !this.frameQueued) {
        this.frameQueued = true;
        requestAnimationFrame(() => {
          this.frameQueued = false;
          this.view = { ...this.view, layoutTick: this.view.layoutTick + 1 };
          this.emit();
        });
      }
    });
  }

  private frameQueued = false;

  // ---- Doc cache ----

  private rebuildAll() {
    this.allDirty = true;
    this.nodes.clear();
    this.fonts.clear();
    this.expanded.clear();
    this.childDrafts.clear();
    this.layout.clear();
    this.bulk = true;
    for (const [id, map] of this.doc.nodesMap.entries()) this.cacheNode(id, presented(readNode(id, map)));
    for (const node of Array.from(this.nodes.values())) if (linked(node)) this.expand(node.id);
    this.bulk = false;
    this.rebuildChildren();
    this.pageList = this.doc.pages();
    this.tokenList = this.doc.tokens();
    this.fixPage();
  }

  /**
   * Every children list from scratch: on attach and on a page switch, when the whole cache is read again. Edits
   * after that keep the lists up to date per parent (listChild, commitChildren).
   */
  private rebuildChildren() {
    const groups = new Map<string, NodeData[]>();
    for (const node of this.nodes.values()) {
      const key = parentKey(node.parentId, node.pageId);
      const list = groups.get(key);
      if (list) list.push(node);
      else groups.set(key, [node]);
    }
    const next = new Map<string, string[]>();
    for (const [key, list] of groups) {
      const ids = list.sort(bySiblingOrder).map((node) => node.id);
      const previous = this.children.get(key);
      // Keep the old array when nothing moved, so lists that didn't change don't re-render.
      if (previous && sameIds(previous, ids)) next.set(key, previous);
      else {
        next.set(key, ids);
        this.dirtyChildren.add(key);
      }
    }
    for (const key of this.children.keys()) if (!next.has(key)) this.dirtyChildren.add(key);
    this.children = next;
    this.childrenVersion++;
  }

  /**
   * The children lists an edit touched, copied once per batch of changes: a node that came, went or moved gets its
   * old and new parents' lists here, and commitChildren sorts each once. A drag that writes one node's left and top
   * touches no list at all, and a new layer re-sorts its parent's list, not the file's.
   */
  private childDrafts = new Map<string, string[]>();
  /** Rebuilding the whole cache: lists are made once at the end, not per node. */
  private bulk = false;

  private childDraft(key: string): string[] {
    let draft = this.childDrafts.get(key);
    if (!draft) {
      draft = [...(this.children.get(key) ?? EMPTY)];
      this.childDrafts.set(key, draft);
    }
    return draft;
  }

  /** Keeps the children lists in step with one cached node: added, moved to another parent, reordered or dropped. */
  private listChild(id: string, before: NodeData | undefined, after: NodeData | undefined) {
    if (this.bulk) return;
    // The list a node is in follows from its cached read, so no map of where each node is listed is kept.
    const from = before ? parentKey(before.parentId, before.pageId) : undefined;
    const to = after ? parentKey(after.parentId, after.pageId) : undefined;
    if (from !== to) {
      if (from !== undefined) {
        const draft = this.childDraft(from);
        const at = draft.indexOf(id);
        if (at >= 0) draft.splice(at, 1);
      }
      if (to !== undefined) this.childDraft(to).push(id);
    } else if (to !== undefined && before && after && before.index !== after.index) this.childDraft(to);
  }

  /**
   * Sorts the lists the last batch of changes touched, each once, and wakes their listeners. A list that comes out
   * the same keeps its array, so what renders it doesn't re-render.
   */
  private commitChildren() {
    if (!this.childDrafts.size) return;
    let changed = false;
    for (const [key, draft] of this.childDrafts) {
      const previous = this.children.get(key);
      if (!draft.length) {
        if (previous) {
          this.children.delete(key);
          this.dirtyChildren.add(key);
          changed = true;
        }
        continue;
      }
      draft.sort((a, b) => bySiblingOrder(this.nodes.get(a), this.nodes.get(b)));
      if (previous && sameIds(previous, draft)) continue;
      this.children.set(key, draft);
      this.dirtyChildren.add(key);
      changed = true;
    }
    this.childDrafts = new Map();
    if (changed) this.childrenVersion++;
  }

  /** Moves whenever any children list does: childLists() hands out a new map then. */
  private childrenVersion = 0;
  private childListsSnapshot: { version: number; lists: ReadonlyMap<string, string[]> } | null = null;

  private onNodes = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    const changed = new Set<string>();
    // A text layer this person just gave a family, weight or size: new text starts in that type.
    let styledText: string | null = null;
    for (const event of events) {
      if (event.target === this.doc.nodesMap) {
        for (const key of event.changes.keys.keys()) changed.add(key);
        continue;
      }
      const id = event.path[0];
      if (typeof id !== "string") continue;
      changed.add(id);
      if (
        event.transaction.origin === this.origin &&
        event.path[1] === "styles" &&
        [...event.changes.keys.keys()].some((key) => key === "fontFamily" || key === "fontWeight" || key === "fontSize")
      )
        styledText = id;
    }
    // What instances depend on: the changed nodes and their parents before and after (a layer added to a main
    // changes its parent's children).
    const touched = new Set(changed);
    for (const id of changed) {
      // Slot content reads with its slot as parent; the instance that stores it is what re-expands.
      const before = this.nodes.get(id)?.parentId;
      if (before) touched.add(isVirtualId(before) ? splitVirtualId(before).instanceId : before);
      // A breakpoint added, removed or resized changes what the other breakpoints of its design inherit.
      const wasBreakpoint = this.nodes.get(id)?.breakpoint?.baseId;
      if (wasBreakpoint) touched.add(`bp:${wasBreakpoint}`);
      const map = this.doc.nodesMap.get(id);
      if (map) {
        const node = readNode(id, map);
        this.cacheNode(id, presented(node));
        if (node.parentId) touched.add(node.parentId);
        if (node.breakpoint) touched.add(`bp:${node.breakpoint.baseId}`);
      } else this.dropNode(id);
    }
    this.refreshInstances(touched);
    this.commitChildren();
    const styled = styledText ? this.nodes.get(styledText) : undefined;
    if (styled?.type === "text") rememberTextType(styled.styles);
    const selection = this.view.selection.filter((id) => this.nodes.has(id));
    if (selection.length !== this.view.selection.length) this.view = { ...this.view, selection };
    if (this.view.editingText && !this.nodes.has(this.view.editingText))
      this.view = { ...this.view, editingText: null };
    if (this.view.pathEdit && !this.nodes.has(this.view.pathEdit.id)) this.view = { ...this.view, pathEdit: null };
    this.queueEmit();
  };

  private onPages = () => {
    this.pageList = this.doc.pages();
    this.fixPage();
    this.queueEmit();
  };

  private onTokens = () => {
    this.tokenList = this.doc.tokens();
    // Token values are CSS variables on the world: any layer using one may change size and colour.
    this.layout.invalidate(true);
    this.queueEmit();
  };

  private onTextStyles = () => {
    this.queueEmit();
  };

  private keyframeList: { name: string; css: string }[] = [];
  private keyframesText = "";

  private onKeyframes = () => {
    this.keyframeList = this.doc.keyframes();
    // The canvas's <style data-straye-keyframes> (render.ts keyframesStylesheet).
    this.keyframesText = keyframesStylesheet(this.doc);
    this.queueEmit();
  };

  /** The file's shared keyframes, by name (@straye/doc keyframes.ts). */
  keyframes(): { name: string; css: string }[] {
    return this.keyframeList;
  }

  /** The canvas's motion stylesheet: trigger and pause rules, the file's keyframes and the presets. */
  keyframesStylesheet(): string {
    return this.keyframesText;
  }

  private onLibraries = (event: Y.YMapEvent<LibraryCopy>) => {
    const touched = new Set(Array.from(event.changes.keys.keys(), (fileId) => `lib:${fileId}`));
    this.refreshInstances(touched);
    this.commitChildren();
    this.queueEmit();
  };

  /**
   * Re-expands the instances that read anything in `touched` (and expands new ones, drops deleted ones). Returns
   * whether the set of layers changed, so the children lists need rebuilding.
   */
  private refreshInstances(touched: Set<string>): boolean {
    let structural = false;
    for (const [id, entry] of Array.from(this.expanded)) {
      const node = this.nodes.get(id);
      if (linked(node) && !touched.has(id) && !someIn(touched, entry.deps)) continue;
      if (!linked(node)) {
        for (const vid of entry.ids) this.dropNode(vid);
        this.expanded.delete(id);
        structural = true;
        continue;
      }
      if (this.expand(id)) structural = true;
    }
    for (const id of touched) {
      if (this.expanded.has(id)) continue;
      if (linked(this.nodes.get(id)) && this.expand(id)) structural = true;
    }
    return structural;
  }

  /**
   * Puts an instance's resolved root and its layers in the cache. Layers that read the same as before keep their
   * object, so their views don't re-render. Returns whether layers came or went.
   */
  private expand(id: string): boolean {
    const expansion = this.doc.expansion(id);
    const previous = this.expanded.get(id);
    if (!expansion) return false;
    // An instance placed in another instance's slot reads with that slot as its parent, like any slot content.
    this.cacheNode(id, presented(expansion.root));
    const ids = Array.from(expansion.nodes.keys());
    let changed = !previous;
    for (const [vid, node] of expansion.nodes) {
      const old = this.nodes.get(vid);
      // A layer that is new, or moved within the main, changes the children lists.
      if (!old || old.parentId !== node.parentId || old.index !== node.index) changed = true;
      if (!old || !sameNode(old, node)) this.cacheNode(vid, node);
    }
    const kept = new Set(ids);
    for (const vid of previous?.ids ?? []) {
      if (kept.has(vid)) continue;
      this.dropNode(vid);
      changed = true;
    }
    this.expanded.set(id, { ids, deps: expansion.deps });
    return changed;
  }

  /** Keeps the current page pointing at one that exists. */
  private fixPage() {
    if (this.pageList.some((page) => page.id === this.view.pageId)) return;
    const first = this.pageList[0];
    if (!first) return;
    this.view = { ...this.view, pageId: first.id, selection: [], hover: null };
    if (this.source) {
      this.source.open(first.id);
      // After the cache rebuild that called this has finished.
      queueMicrotask(() => {
        if (this.view.pageId === first.id) this.showPage(first.id, this.source?.page(first.id) ?? null);
      });
    }
  }

  node(id: string | null | undefined): NodeData | undefined {
    return id ? this.nodes.get(id) : undefined;
  }

  private cacheNode(id: string, node: NodeData) {
    const before = this.nodes.get(id);
    this.needEngines(node);
    if (!this.bulk) this.layout.changed(id, before, node);
    this.fonts.replace(before, node);
    this.nodes.set(id, node);
    this.listChild(id, before, node);
    this.dirtyNodes.add(id);
  }

  private dropNode(id: string) {
    const before = this.nodes.get(id);
    if (!this.bulk) this.layout.changed(id, before, undefined);
    this.fonts.replace(before, undefined);
    this.nodes.delete(id);
    this.listChild(id, before, undefined);
    this.dirtyNodes.add(id);
  }

  /** The children lists as one value that changes whenever any list does (the layers panel's flattened tree). */
  childLists(): ReadonlyMap<string, string[]> {
    // Lists change in place now (commitChildren), so the map handed out is a copy made once per change.
    const snapshot = this.childListsSnapshot;
    if (snapshot?.version === this.childrenVersion) return snapshot.lists;
    const lists = new Map(this.children);
    this.childListsSnapshot = { version: this.childrenVersion, lists };
    return lists;
  }

  fontFamilies(pageId: string): readonly string[] {
    return this.fonts.families(pageId);
  }

  childIds(parentId: string | null, pageId = this.view.pageId): string[] {
    return this.children.get(parentKey(parentId, pageId)) ?? EMPTY;
  }

  childrenByKey(key: string): string[] {
    return this.children.get(key) ?? EMPTY;
  }

  pages(): Page[] {
    return this.pageList;
  }

  tokens(): Token[] {
    return this.tokenList;
  }

  allNodes(): IterableIterator<NodeData> {
    return this.nodes.values();
  }

  // ---- Tree helpers on the cache ----

  parentOf(id: string): NodeData | undefined {
    return this.node(this.node(id)?.parentId);
  }

  ancestors(id: string): string[] {
    const out: string[] = [];
    let current = this.node(id)?.parentId ?? null;
    while (current) {
      out.push(current);
      current = this.node(current)?.parentId ?? null;
    }
    return out;
  }

  /** From the top-level node down to `id`. */
  path(id: string): string[] {
    return [...this.ancestors(id).reverse(), id];
  }

  /**
   * Whether a top-level frame is part of a responsive design: a breakpoint, or the base some breakpoint on its page
   * draws. Read from the cache (breakpoints are top-level frames), so it is cheap enough to ask on every render.
   */
  isResponsive(rootId: string): boolean {
    const root = this.nodes.get(rootId);
    if (!root || root.parentId !== null) return false;
    if (root.breakpoint) return true;
    for (const id of this.childIds(null, root.pageId))
      if (this.nodes.get(id)?.breakpoint?.baseId === rootId) return true;
    return false;
  }

  isFlexParent(id: string | null | undefined): boolean {
    const node = this.node(id);
    return !!node && node.type === "frame" && node.styles.display === "flex";
  }

  isGridParent(id: string | null | undefined): boolean {
    const node = this.node(id);
    return !!node && node.type === "frame" && node.styles.display === "grid";
  }

  /** A frame that lays its children out itself (flex or grid), rather than placing them with left and top. */
  isLayoutParent(id: string | null | undefined): boolean {
    return this.isFlexParent(id) || this.isGridParent(id);
  }

  /** In a flex or grid parent's flow (so it moves by reordering or between cells), not placed with left and top. */
  inFlow(id: string): boolean {
    const node = this.node(id);
    if (!node || node.parentId === null) return false;
    return this.isLayoutParent(node.parentId) && node.styles.position !== "absolute";
  }

  isLocked(id: string): boolean {
    return [id, ...this.ancestors(id)].some((nodeId) => this.node(nodeId)?.locked);
  }

  /** Hidden itself or inside a hidden layer, so not on the canvas. */
  isHidden(id: string): boolean {
    return [id, ...this.ancestors(id)].some((nodeId) => this.node(nodeId)?.hidden);
  }

  /**
   * Starts typing into a text layer, from a double click, a text-tool click, or Enter. Refused for anything that
   * is not text on the open page, or that is locked, hidden, or in a read-only file. `at` is where the pointer was.
   */
  editText(id: string, at: { x: number; y: number; word: boolean } | null = null): boolean {
    const node = this.node(id);
    if (node?.type !== "text" || node.pageId !== this.view.pageId) return false;
    if (this.view.readOnly || this.isHidden(id)) return false;
    if (this.isLocked(id)) {
      // Said, not silently refused: a locked text otherwise reads as one that can't be edited at all.
      this.notify?.("This text is locked. Unlock it in the layers panel to edit it.");
      return false;
    }
    this.caretHint = at;
    this.select([id]);
    this.set({ tool: "move", editingText: id });
    return true;
  }

  // ---- Geometry ----

  /**
   * A node's box in world coordinates: kept from an earlier read while no edit could have moved it, worked out from
   * the model when the doc says where it is (layout-cache.ts), else measured from the DOM. A layer of an artboard
   * that isn't mounted (off screen) has a box only when the model or an earlier read gives one.
   */
  rect(id: string): Rect | null {
    return this.resolveBox(id)?.box ?? null;
  }

  /** A node's box when it is kept or the model gives it, without reading the DOM: null when only the DOM can tell. */
  knownRect(id: string): Rect | null {
    return this.resolveBox(id, false)?.box ?? null;
  }

  /** A box, and whether it came from the model alone (so it can be kept before the DOM has caught up). */
  private resolveBox(id: string, measure = true): { box: Rect; pure: boolean } | null {
    const kept = this.layout.get(id);
    if (kept) return { box: kept, pure: true };
    const node = this.nodes.get(id);
    if (node && !this.view.widthPreview && this.view.editingText !== id) {
      let pure = true;
      const box = modelBox(node, this.layoutLookup, (parentId) => {
        const parent = this.resolveBox(parentId, measure);
        if (parent && !parent.pure) pure = false;
        return parent?.box ?? null;
      });
      if (box) {
        this.layout.keep(id, box, pure);
        return { box, pure };
      }
    }
    if (!measure) return null;
    const measured = this.measure(id);
    if (!measured) return null;
    // Only a layer of the open page is kept. Right after a page switch the previous page stays mounted until React
    // draws the new one, and a box read from it then (the board plan reads its old ids) would outlive the switch:
    // agents' outlines and tags for frames on other pages landed on this one.
    if (!node) return { box: measured, pure: false };
    // Text being typed into changes size with every key, before the doc hears of it.
    if (!this.view.editingText || this.layout.rootOf(id) !== this.layout.rootOf(this.view.editingText))
      this.layout.keep(id, measured, false);
    return { box: measured, pure: false };
  }

  private readonly layoutLookup = {
    node: (id: string) => this.nodes.get(id),
    childIds: (id: string) => this.children.get(id) ?? EMPTY,
  };

  /** A node's box measured from the DOM, or null when it isn't drawn. */
  measure(id: string): Rect | null {
    const element = this.elements.get(id);
    const viewport = this.viewport;
    if (!element || !viewport || !element.isConnected) return null;
    const box = element.getBoundingClientRect();
    if (box.width === 0 && box.height === 0 && element.offsetParent === null) return null;
    return this.screenToWorldRect(box);
  }

  screenToWorldRect(box: { left: number; top: number; width: number; height: number }): Rect {
    const origin = this.viewportOrigin();
    const { x, y, zoom } = this.view.camera;
    return {
      x: (box.left - origin.left - x) / zoom,
      y: (box.top - origin.top - y) / zoom,
      width: box.width / zoom,
      height: box.height / zoom,
    };
  }

  private originCache: { left: number; top: number } | null = null;

  /**
   * The viewport's corner on screen, kept until the canvas says it moved (viewportMoved, from its ResizeObserver and
   * window resizes): measuring a selection or a marquee asks for it once per node, and every pointer move asks for it
   * once, and each fresh read could force a layout of the whole canvas in the middle of a frame.
   */
  viewportOrigin(): { left: number; top: number } {
    if (this.originCache) return this.originCache;
    const box = this.viewport?.getBoundingClientRect();
    if (!box) return { left: 0, top: 0 };
    this.originCache = { left: box.left, top: box.top };
    // A viewport nobody reports moves for (the prototype player's stage) is read again each frame.
    if (!this.originTracked && typeof requestAnimationFrame === "function")
      requestAnimationFrame(() => {
        this.originCache = null;
      });
    return this.originCache;
  }

  private originTracked = false;

  /** The viewport moved or changed size on screen (the canvas calls this): its corner is read again when next asked. */
  viewportMoved() {
    this.originTracked = true;
    this.originCache = null;
  }

  /** Client (event) coordinates to world coordinates. */
  toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const origin = this.viewportOrigin();
    const { x, y, zoom } = this.view.camera;
    return { x: (clientX - origin.left - x) / zoom, y: (clientY - origin.top - y) / zoom };
  }

  unionRect(ids: string[]): Rect | null {
    let out: Rect | null = null;
    for (const id of ids) {
      const rect = this.rect(id);
      if (rect) out = out ? union(out, rect) : rect;
    }
    return out;
  }

  // ---- Editing ----

  /**
   * Runs a doc change as one undo step, unless the file is read-only. A change the doc refuses (a move inside an
   * instance, an instance inside its own main) is shown to the person instead of failing the gesture; the doc checks
   * before it writes, so nothing half done is left behind.
   */
  edit<T>(fn: (doc: CanvasDoc) => T): T | undefined {
    if (this.view.readOnly || this.refuseWhileLoading()) return undefined;
    try {
      if (this.shell) this.catchUpRenames();
      return this.doc.transact(() => fn(this.doc));
    } catch (error) {
      if (!this.onError) throw error;
      this.onError(error);
      return undefined;
    }
  }

  /**
   * Runs a change that reaches past the open page's doc (a paged file's other pages, through loadPage), unless the
   * file is read-only, with refusals shown as edit() shows them. Its writes make one undo step when they come
   * together: call checkpoint() around it.
   */
  editAcross<T>(fn: () => T): T | undefined {
    if (this.view.readOnly || this.refuseWhileLoading()) return undefined;
    try {
      this.catchUpRenames();
      return fn();
    } catch (error) {
      if (!this.onError) throw error;
      this.onError(error);
      return undefined;
    }
  }

  private loadingNoticeAt = 0;

  /**
   * An edit made while the open page is still loading would land in a doc about to be replaced, so it is refused;
   * the person is told why, once every few seconds, instead of the click silently doing nothing.
   */
  private refuseWhileLoading(): boolean {
    if (!this.view.pageLoading) return false;
    const now = Date.now();
    if (now - this.loadingNoticeAt > 3000) {
      this.loadingNoticeAt = now;
      this.notify?.("This page is still loading. Try again in a moment.");
    }
    return true;
  }

  /** Ends the current undo step, so the next edit starts a new one. */
  checkpoint() {
    this.undo.stopCapturing();
  }

  select(ids: string[]) {
    const current = new Set(this.view.selection);
    const same = ids.length === current.size && ids.every((id) => current.has(id));
    // Reveal selected layers in the tree, in the same update as the selection (one render, not two).
    let expanded = this.view.expanded;
    for (const id of ids) {
      for (const ancestor of this.ancestors(id)) {
        if (expanded.has(ancestor)) continue;
        if (expanded === this.view.expanded) expanded = new Set(expanded);
        (expanded as Set<string>).add(ancestor);
      }
    }
    this.set({
      // The same layers in the same order keep their array, so nothing that reads the selection re-renders.
      selection: same && ids.every((id, i) => this.view.selection[i] === id) ? this.view.selection : ids,
      editingText: ids.includes(this.view.editingText ?? "") ? this.view.editingText : null,
      // A new selection starts upright; picking the same layers again keeps their turned outline.
      selectionAngle: same ? this.view.selectionAngle : null,
      expanded,
    });
  }

  setPage(pageId: string) {
    if (pageId === this.view.pageId) return;
    // A paged file swaps in the page's own doc, or a blank one while it loads.
    if (this.source) {
      this.view = { ...this.view, pageId };
      this.source.open(pageId);
      this.showPage(pageId, this.source.page(pageId));
    }
    this.set({
      pageId,
      selection: [],
      hover: null,
      editingText: null,
      pen: null,
      pathEdit: null,
      gradientEdit: null,
      meshEdit: null,
    });
  }
}

const EMPTY: string[] = [];
const NO_LISTENERS: ReadonlySet<Listener> = new Set();

function keyed<K>(map: Map<K, Set<Listener>>, key: K, listener: Listener): () => void {
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(listener);
  return () => {
    const current = map.get(key);
    if (!current) return;
    current.delete(listener);
    if (!current.size) map.delete(key);
  };
}

/** Instances and breakpoints: nodes whose layers the cache expands from another node. */
function linked(node: NodeData | undefined): boolean {
  return !!(node?.instance || node?.breakpoint);
}

/** Whether any of `keys` is in `set`, without copying either. */
function someIn(keys: ReadonlySet<string>, set: ReadonlySet<string>): boolean {
  for (const key of keys) if (set.has(key)) return true;
  return false;
}

/**
 * Two reads of a layer inside an instance, compared field by field: the styles map shallowly, other objects by their
 * JSON. Re-expanding an instance on every edit to its main compared whole layers as JSON, styles and all.
 */
function sameNode(a: NodeData, b: NodeData): boolean {
  const keys = Object.keys(a) as (keyof NodeData)[];
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    const x = a[key];
    const y = b[key];
    if (x === y) continue;
    if (key === "styles") {
      const sx = x as Record<string, string>;
      const sy = y as Record<string, string>;
      const names = Object.keys(sx);
      if (names.length !== Object.keys(sy).length || names.some((name) => sx[name] !== sy[name])) return false;
      continue;
    }
    if (typeof x !== "object" || typeof y !== "object" || x === null || y === null) return false;
    if (JSON.stringify(x) !== JSON.stringify(y)) return false;
  }
  return true;
}

/** Siblings in their stored order: fractional index, then id. A node missing from the cache sorts last. */
function bySiblingOrder(a: NodeData | undefined, b: NodeData | undefined): number {
  if (!a || !b) return a ? -1 : b ? 1 : 0;
  return a.index < b.index ? -1 : a.index > b.index ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function sameIds(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function contains(outer: Rect, point: { x: number; y: number }): boolean {
  return (
    point.x >= outer.x && point.x <= outer.x + outer.width && point.y >= outer.y && point.y <= outer.y + outer.height
  );
}

// ---- React bindings ----

export const EditorContext = createContext<EditorStore | null>(null);

export function useEditor(): EditorStore {
  const store = useContext(EditorContext);
  if (!store) throw new Error("useEditor() needs an <EditorContext> above it.");
  return store;
}

export function useView<T>(pick: (view: View) => T): T {
  const store = useEditor();
  return useSyncExternalStore(
    store.subscribe,
    () => pick(store.view),
    () => pick(store.view),
  );
}

/**
 * One view field, through a subscription woken only when that field changes. Prefer it to useView in components
 * mounted once per node or row: useView runs its selector on every change to the view.
 */
export function useViewField<K extends keyof View, T = View[K]>(field: K, pick?: (value: View[K]) => T): T {
  const store = useEditor();
  const subscribe = useCallback((listener: Listener) => store.subscribeField(field, listener), [store, field]);
  const read = () => (pick ? pick(store.view[field]) : (store.view[field] as T));
  return useSyncExternalStore(subscribe, read, read);
}

export function useNode(id: string | null | undefined): NodeData | undefined {
  const store = useEditor();
  const subscribe = useCallback(
    (listener: Listener) => (id ? store.subscribeNode(id, listener) : () => {}),
    [store, id],
  );
  return useSyncExternalStore(
    subscribe,
    () => store.node(id),
    () => store.node(id),
  );
}

export function useChildIds(parentId: string | null, pageId?: string): string[] {
  const store = useEditor();
  const key = parentKey(parentId, pageId ?? "");
  const subscribe = useCallback((listener: Listener) => store.subscribeChildren(key, listener), [store, key]);
  return useSyncExternalStore(
    subscribe,
    () => store.childrenByKey(key),
    () => store.childrenByKey(key),
  );
}

export function usePages(): Page[] {
  const store = useEditor();
  return useSyncExternalStore(
    store.subscribe,
    () => store.pages(),
    () => store.pages(),
  );
}

/** The file's shared keyframes (@straye/doc keyframes.ts), following changes. */
export function useKeyframes(): { name: string; css: string }[] {
  const store = useEditor();
  return useSyncExternalStore(
    store.subscribe,
    () => store.keyframes(),
    () => store.keyframes(),
  );
}

/** The canvas's motion stylesheet (store.keyframesStylesheet), following changes. */
export function useKeyframesStylesheet(): string {
  const store = useEditor();
  return useSyncExternalStore(
    store.subscribe,
    () => store.keyframesStylesheet(),
    () => store.keyframesStylesheet(),
  );
}

export function useTokens(): Token[] {
  const store = useEditor();
  return useSyncExternalStore(
    store.subscribe,
    () => store.tokens(),
    () => store.tokens(),
  );
}
