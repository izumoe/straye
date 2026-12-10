import { ContextMenu } from "@base-ui/react/context-menu";
import { BOOLEAN_NAMES, type NodeData, PAGE_ICONS, parentKey, renameLayer } from "@straye/doc";
import { cn } from "@straye/ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { openSearch, toggleHidden, toggleLocked } from "../actions";
import { placeNodes } from "../canvas/layout";
import {
  ChevronDown,
  ChevronRight,
  ColumnsIcon,
  EyeIcon,
  EyeOffIcon,
  FrameIcon,
  GridLayoutIcon,
  ImageIcon,
  LockIcon,
  PageGlyph,
  PlusIcon,
  RectangleIcon,
  RowsIcon,
  SearchIcon,
  SvgIcon,
  UnlockIcon,
} from "../icons";
import { deletePage, duplicatePage } from "../pages";
import {
  type EditorStore,
  type Rect,
  useChildIds,
  useEditor,
  useNode,
  usePages,
  useView,
  useViewField,
} from "../store";
import { AssetsPanel } from "./assets-panel";
import { BooleanIcon } from "./boolean-section";
import { ComponentGlyph, ComponentSetGlyph, InstanceGlyph, SlotGlyph } from "./component-icons";
import { PageWorkingIndicator } from "./page-working-indicator";
import { SearchPanel } from "./search-panel";
import { ThemePanel } from "./theme-panel";

// The left panel (03 Editor, 5F5-0): the file header, the Design and Theme tabs, pages, and the layers tree.

const TAB_LABELS = { design: "Design", theme: "Theme", assets: "Assets" } as const;
const TAB_KEYS = { design: "Alt 1", theme: "Alt 2", assets: "Alt 3" } as const;

export function LeftPanel({ header }: { header: ReactNode }) {
  const store = useEditor();
  const tab = useView((view) => view.leftTab);
  const search = useView((view) => view.search !== null);
  const width = useView((view) => view.settings.leftWidth);
  return (
    <aside
      className="relative flex h-full shrink-0 flex-col bg-card shadow-[inset_-1px_0_0_var(--color-border)] max-sm:hidden"
      style={{ width }}
    >
      <ResizeEdge />
      {header}
      <div className="mx-3 flex shrink-0 gap-0.5 rounded-[9px] bg-tray p-[3px] shadow-ring" role="tablist">
        {(["design", "theme", "assets"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            title={TAB_KEYS[value]}
            onClick={() => store.set({ leftTab: value })}
            className={cn(
              "h-[26px] flex-1 rounded-[7px] text-[12.5px] leading-4 transition-colors",
              tab === value ? "bg-plate font-semibold text-text shadow-plate" : "text-text-2 hover:text-text",
            )}
          >
            {TAB_LABELS[value]}
          </button>
        ))}
      </div>
      {tab === "design" && search ? (
        <SearchPanel />
      ) : tab === "design" ? (
        <>
          <PagesList />
          <LayersTree />
        </>
      ) : tab === "assets" ? (
        <AssetsPanel />
      ) : (
        <ThemePanel />
      )}
    </aside>
  );
}

/** The left panel's right edge: drag to resize it (200 to 480 px), double click for the default width. */
function ResizeEdge() {
  const store = useEditor();
  const drag = useRef<{ x: number; width: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the left panel"
      className="absolute top-0 -right-1 z-10 h-full w-2 cursor-col-resize hover:bg-accent/20"
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, width: store.view.settings.leftWidth };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start) return;
        const leftWidth = Math.round(Math.min(480, Math.max(200, start.width + event.clientX - start.x)));
        if (leftWidth !== store.view.settings.leftWidth) store.setSettings({ leftWidth });
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onDoubleClick={() => store.setSettings({ leftWidth: 240 })}
    />
  );
}

export { FileHeader } from "./file-header";

// ---- Pages ----

/**
 * Marks a scrolling list with data-more-above and data-more-below while it has more to scroll to that way, which
 * fades that edge (.straye-scroll in app.css): the cue that more pages or layers sit past the edge. `size` is the
 * number of rows, for a virtualized list whose height changes without its children changing.
 */
function useScrollEdges(ref: React.RefObject<HTMLElement | null>, size = 0) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: size changes the scroll height.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => {
      const { scrollTop, scrollHeight, clientHeight } = element;
      element.toggleAttribute("data-more-above", scrollTop > 1);
      element.toggleAttribute("data-more-below", scrollTop + clientHeight < scrollHeight - 1);
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    // Rows coming and going change the height without resizing the list itself.
    const mutations = new MutationObserver(update);
    mutations.observe(element, { childList: true });
    return () => {
      element.removeEventListener("scroll", update);
      observer.disconnect();
      mutations.disconnect();
    };
  }, [ref, size]);
}

const PAGES_MIN = 64;

function PagesList() {
  const store = useEditor();
  const pages = usePages();
  const current = useView((view) => view.pageId);
  const readOnly = useView((view) => view.readOnly);
  const height = useView((view) => view.settings.pagesHeight);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const dragging = useRef<string | null>(null);
  const section = useRef<HTMLDivElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const resize = useRef<{ y: number; height: number } | null>(null);
  useScrollEdges(list);

  // Keep the open page in view, however long the list (switching from the canvas, search or a shortcut).
  useEffect(() => {
    list.current?.querySelector(`[data-page="${CSS.escape(current)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const add = () => {
    const id = store.edit((doc) => doc.createPage());
    if (id) {
      store.setPage(id);
      setRenaming(id);
    }
  };

  return (
    <div
      ref={section}
      // Fits its pages up to half the panel, or the height dragged from its bottom line (up to three quarters).
      style={height === null ? { maxHeight: "50%" } : { height, maxHeight: "75%" }}
      className="relative flex shrink-0 flex-col gap-px px-2 pt-3 pb-2 shadow-[inset_0_-1px_0_var(--color-border)]"
    >
      <div className="flex h-7 shrink-0 items-center justify-between pr-1.5 pl-2">
        <span className="text-[12.5px] leading-4 font-semibold">Pages</span>
        <span className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label="Search in file"
            title="Search in file (Ctrl F)"
            onClick={() => openSearch(store)}
            className="flex size-6 items-center justify-center rounded-[6px] text-text-2 hover:bg-hover hover:text-text"
          >
            <SearchIcon size={13} />
          </button>
          {!readOnly && (
            <button
              type="button"
              aria-label="Add page"
              title="Add page"
              onClick={add}
              className="flex size-6 items-center justify-center rounded-[6px] text-text-2 hover:bg-hover hover:text-text"
            >
              <PlusIcon />
            </button>
          )}
        </span>
      </div>
      <div ref={list} className="straye-scroll flex min-h-0 flex-1 flex-col gap-px overflow-y-auto">
        {pages.map((page, index) => {
          const active = page.id === current;
          return (
            <ContextMenu.Root key={page.id}>
              <ContextMenu.Trigger
                render={
                  <div
                    data-page={page.id}
                    draggable={!readOnly && renaming !== page.id}
                    onDragStart={(event) => {
                      dragging.current = page.id;
                      event.dataTransfer.effectAllowed = "move";
                      event.dataTransfer.setData("text/x-straye-page", page.id);
                    }}
                    onDragOver={(event) => {
                      if (!dragging.current) return;
                      event.preventDefault();
                      const box = event.currentTarget.getBoundingClientRect();
                      setDrop({ id: page.id, after: event.clientY > box.top + box.height / 2 });
                    }}
                    onDragLeave={() => setDrop(null)}
                    onDrop={(event) => {
                      event.preventDefault();
                      const moving = dragging.current;
                      dragging.current = null;
                      setDrop(null);
                      if (!moving || moving === page.id) return;
                      const from = pages.findIndex((p) => p.id === moving);
                      let to = index + (drop?.after ? 1 : 0);
                      if (from < to) to--;
                      store.edit((doc) => doc.movePage(moving, to));
                    }}
                    onDragEnd={() => {
                      dragging.current = null;
                      setDrop(null);
                    }}
                    onClick={() => store.setPage(page.id)}
                    // A paged file connects a hovered page ahead of the click (paged-room.ts).
                    onPointerEnter={() => store.preloadPage(page.id)}
                    onDoubleClick={() => !readOnly && setRenaming(page.id)}
                    className={cn(
                      "relative flex h-7 shrink-0 cursor-default items-center gap-2 rounded-[8px] px-2 text-[12.5px] leading-4",
                      active ? "bg-field font-semibold text-text" : "text-text-2 hover:bg-hover",
                    )}
                  />
                }
              >
                {drop?.id === page.id && (
                  <span
                    className={cn(
                      "pointer-events-none absolute right-1 left-1 h-0.5 rounded-full bg-accent",
                      drop.after ? "-bottom-px" : "-top-px",
                    )}
                  />
                )}
                <PageGlyph icon={page.icon} />
                {renaming === page.id ? (
                  <InlineRename
                    value={page.name}
                    onDone={(name) => {
                      setRenaming(null);
                      if (name !== null) store.edit((doc) => doc.renamePage(page.id, name));
                    }}
                  />
                ) : (
                  <span className="min-w-0 truncate">{page.name}</span>
                )}
                <PageWorkingIndicator pageId={page.id} />
              </ContextMenu.Trigger>
              {!readOnly && (
                <ContextMenu.Portal>
                  <ContextMenu.Positioner className="z-50 outline-none">
                    <ContextMenu.Popup className="min-w-[180px] rounded-[12px] bg-card p-[5px] shadow-popup outline-none">
                      <MenuItem onClick={() => setRenaming(page.id)}>Rename page</MenuItem>
                      <MenuItem onClick={() => void duplicatePage(store, page.id, index + 1)}>Duplicate page</MenuItem>
                      <ContextMenu.SubmenuRoot>
                        <ContextMenu.SubmenuTrigger className={menuItemClass("text-text data-[highlighted]:bg-tray")}>
                          <span className="min-w-0 flex-1">Change icon</span>
                          <span className="text-text-2">
                            <ChevronRight />
                          </span>
                        </ContextMenu.SubmenuTrigger>
                        <ContextMenu.Portal>
                          <ContextMenu.Positioner
                            side="right"
                            align="start"
                            sideOffset={4}
                            className="z-50 outline-none"
                          >
                            <ContextMenu.Popup
                              aria-label="Page icon"
                              className="grid grid-cols-4 gap-0.5 rounded-[12px] bg-card p-[5px] shadow-popup outline-none"
                            >
                              {PAGE_ICONS.map((icon) => (
                                <ContextMenu.Item
                                  key={icon}
                                  aria-label={icon === "page" ? "Plain page" : icon}
                                  onClick={() => store.edit((doc) => doc.setPageIcon(page.id, icon))}
                                  className={cn(
                                    "flex size-7 cursor-default items-center justify-center rounded-[8px] text-text-2 outline-none data-[highlighted]:bg-tray data-[highlighted]:text-text",
                                    (page.icon ?? "page") === icon && "bg-tray text-text",
                                  )}
                                >
                                  <PageGlyph icon={icon} size={14} />
                                </ContextMenu.Item>
                              ))}
                            </ContextMenu.Popup>
                          </ContextMenu.Positioner>
                        </ContextMenu.Portal>
                      </ContextMenu.SubmenuRoot>
                      <MenuItem onClick={() => store.edit((doc) => doc.setPageDivider(page.id, !page.divider))}>
                        {page.divider ? "Remove divider" : "Add divider below"}
                      </MenuItem>
                      <MenuItem danger disabled={pages.length <= 1} onClick={() => deletePage(store, page.id)}>
                        Delete page
                      </MenuItem>
                    </ContextMenu.Popup>
                  </ContextMenu.Positioner>
                </ContextMenu.Portal>
              )}
              {page.divider && (
                <div role="separator" data-page-divider={page.id} className="shrink-0 px-2 py-1">
                  <div className="h-px bg-border" />
                </div>
              )}
            </ContextMenu.Root>
          );
        })}
      </div>
      {/* The line under the pages: drag to give pages or layers more room, double click to fit the pages again. */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the pages list"
        className="absolute right-0 -bottom-1 left-0 z-10 h-2 cursor-row-resize hover:bg-accent/20"
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          resize.current = { y: event.clientY, height: section.current?.getBoundingClientRect().height ?? PAGES_MIN };
        }}
        onPointerMove={(event) => {
          const start = resize.current;
          if (!start) return;
          const pagesHeight = Math.round(Math.max(PAGES_MIN, start.height + event.clientY - start.y));
          if (pagesHeight !== store.view.settings.pagesHeight) store.setSettings({ pagesHeight });
        }}
        onPointerUp={() => {
          resize.current = null;
        }}
        onDoubleClick={() => store.setSettings({ pagesHeight: null })}
      />
    </div>
  );
}

const menuItemClass = (tone: string) =>
  cn(
    "flex h-7 cursor-default items-center gap-3 rounded-[8px] px-2.5 text-[12.5px] leading-4 outline-none select-none data-[disabled]:opacity-40",
    tone,
  );

function MenuItem({
  children,
  onClick,
  danger,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <ContextMenu.Item
      disabled={disabled}
      onClick={onClick}
      className={menuItemClass(
        danger ? "text-danger-text data-[highlighted]:bg-danger-bg" : "text-text data-[highlighted]:bg-tray",
      )}
    >
      {children}
    </ContextMenu.Item>
  );
}

function InlineRename({ value, onDone }: { value: string; onDone: (value: string | null) => void }) {
  const ref = useRef<HTMLInputElement | null>(null);
  const finished = useRef(false);
  const done = useRef(onDone);
  done.current = onDone;
  const finish = (next: string | null) => {
    if (finished.current) return;
    finished.current = true;
    done.current(next);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per rename; finish reads refs.
  useEffect(() => {
    const input = ref.current;
    input?.focus();
    input?.select();
    // The tree is virtualized: a row scrolled out of view unmounts without a blur, so the name typed so far is kept.
    return () => finish(input?.value ?? null);
  }, []);
  return (
    <input
      ref={ref}
      defaultValue={value}
      maxLength={60}
      className="min-w-0 flex-1 rounded-[4px] bg-card px-1 text-[12.5px] leading-4 font-normal text-text shadow-[0_0_0_1px_var(--color-accent)] outline-none"
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") finish(null);
      }}
    />
  );
}

// ---- Layers ----

type DropSpot = { id: string; where: "before" | "after" | "inside" };

/** A row of the layers tree: a layer and how deep it sits. */
type TreeRow = { id: string; depth: number };

/** A row's height plus the 1px gap between rows. */
const ROW_STRIDE = 29;
const TREE_PADDING = 8;

/**
 * The expanded tree as a flat list of rows, worked out again only when a children list or the expanded set changes:
 * the tree is drawn virtualized, so only the rows in view are mounted however big the file is.
 */
function useTreeRows(store: EditorStore, pageId: string): TreeRow[] {
  const cache = useRef<{
    lists: ReadonlyMap<string, string[]>;
    expanded: ReadonlySet<string>;
    pageId: string;
    rows: TreeRow[];
  } | null>(null);
  const read = () => {
    const lists = store.childLists();
    const expanded = store.view.expanded;
    const cached = cache.current;
    if (cached && cached.lists === lists && cached.expanded === expanded && cached.pageId === pageId)
      return cached.rows;
    const rows: TreeRow[] = [];
    const walk = (ids: string[], depth: number) => {
      for (const id of ids) {
        rows.push({ id, depth });
        if (expanded.has(id)) walk(store.childrenByKey(parentKey(id, "")), depth + 1);
      }
    };
    walk(store.childrenByKey(parentKey(null, pageId)), 0);
    cache.current = { lists, expanded, pageId, rows };
    return rows;
  };
  return useSyncExternalStore(store.subscribe, read, read);
}

function LayersTree() {
  const store = useEditor();
  const pageId = useView((view) => view.pageId);
  const loading = useView((view) => view.pageLoading);
  const rows = useTreeRows(store, pageId);
  const [drop, setDrop] = useState<DropSpot | null>(null);
  const dragging = useRef<string[] | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const selection = useView((view) => view.selection);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => list.current,
    estimateSize: () => ROW_STRIDE,
    paddingStart: TREE_PADDING,
    overscan: 12,
    getItemKey: (index) => rows[index]?.id ?? index,
  });

  // Keep the first selected layer in view. Selecting reveals it (store.select expands its ancestors) in the same
  // update, so its row is already in the list here.
  useEffect(() => {
    const first = selection[0];
    if (!first) return;
    const index = rowsRef.current.findIndex((row) => row.id === first);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" });
  }, [selection, virtualizer]);

  useScrollEdges(list, rows.length);

  // A drag that ends anywhere (Escape, a drop outside the tree) forgets its layers. The row it started from may have
  // scrolled out of the virtualized list, and an unmounted row never hears its own dragend.
  useEffect(() => {
    const end = () => {
      dragging.current = null;
      setDrop(null);
    };
    document.addEventListener("dragend", end);
    return () => document.removeEventListener("dragend", end);
  }, []);

  const context = useMemo(() => ({ drop, setDrop, dragging, rows: rowsRef }), [drop]);
  return (
    <div
      ref={list}
      className="straye-scroll flex min-h-0 flex-1 flex-col overflow-y-auto px-2"
      role="tree"
      aria-label="Layers"
    >
      {rows.length === 0 ? (
        loading ? (
          <div className="flex flex-col gap-2 px-2 pt-3">
            <span className="sr-only">Loading layers</span>
            <div className="h-3 w-20 animate-pulse rounded-full bg-tray" />
            <div className="h-3 w-32 animate-pulse rounded-full bg-tray" />
            <div className="h-3 w-24 animate-pulse rounded-full bg-tray" />
          </div>
        ) : (
          <p className="px-2 pt-3 pb-1.5 text-xs leading-4 text-text-fade">
            Empty page. Press F and drag to draw a frame.
          </p>
        )
      ) : (
        <div className="relative w-full shrink-0" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            return (
              <div
                key={item.key}
                className="absolute top-0 left-0 w-full"
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <LayerRow id={row.id} depth={row.depth} context={context} />
              </div>
            );
          })}
        </div>
      )}
      <div
        className="min-h-6 flex-1"
        onDragOver={(event) => {
          if (!dragging.current) return;
          event.preventDefault();
          const last = store.childIds(null)[store.childIds(null).length - 1];
          if (last) setDrop({ id: last, where: "after" });
        }}
        onDrop={(event) => {
          event.preventDefault();
          finishDrop(store, dragging, drop, setDrop);
        }}
        onClick={() => store.select([])}
      />
    </div>
  );
}
type TreeContext = {
  drop: DropSpot | null;
  setDrop: (spot: DropSpot | null) => void;
  dragging: React.RefObject<string[] | null>;
  /** The rows of the tree in order, for Shift click ranges (rows out of view are not in the DOM). */
  rows: React.RefObject<TreeRow[]>;
};

function finishDrop(
  store: EditorStore,
  dragging: React.RefObject<string[] | null>,
  drop: DropSpot | null,
  setDrop: (spot: DropSpot | null) => void,
) {
  const moving = dragging.current;
  dragging.current = null;
  setDrop(null);
  if (!moving?.length || !drop) return;
  const target = store.node(drop.id);
  if (!target) return;
  if (moving.includes(target.id) || moving.some((id) => store.ancestors(target.id).includes(id))) return;
  const rects = new Map<string, Rect>();
  for (const id of moving) {
    const rect = store.rect(id);
    if (rect) rects.set(id, rect);
  }
  store.checkpoint();
  if (drop.where === "inside") {
    placeNodes(store, moving, target.id, { index: store.childIds(target.id).length, rects });
  } else {
    const siblings = store.childIds(target.parentId, target.pageId).filter((id) => !moving.includes(id));
    const index = siblings.indexOf(target.id) + (drop.where === "after" ? 1 : 0);
    placeNodes(store, moving, target.parentId, { index, rects });
  }
  store.checkpoint();
  store.select(moving);
}

function iconFor(node: NodeData): ReactNode {
  if (node.component) return <ComponentGlyph />;
  if (node.slot && !node.instance) return <SlotGlyph />;
  if (node.componentSet) return <ComponentSetGlyph />;
  if (node.instance) return <InstanceGlyph />;
  if (node.type === "text") return <span className="text-[11px] leading-none font-semibold tracking-normal">Aa</span>;
  if (node.boolean) return <BooleanIcon op={node.boolean.op} size={13} />;
  if (node.type === "rectangle") return <RectangleIcon size={13} stroke={1.8} />;
  if (node.type === "svg" || node.type === "shape") return <SvgIcon />;
  if (/url\(/.test(node.styles.backgroundImage ?? "")) return <ImageIcon size={13} stroke={1.8} />;
  if (node.styles.display === "flex") {
    return (node.styles.flexDirection ?? "row").startsWith("column") ? <RowsIcon /> : <ColumnsIcon />;
  }
  if (node.styles.display === "grid") return <GridLayoutIcon />;
  return <FrameIcon size={13} stroke={1.8} />;
}

// Memoised, and each of its reads wakes it only for its own layer: a row re-renders when its layer, its selection or
// its hover changes, not every time anything in the editor does.
const LayerRow = memo(function LayerRow({ id, depth, context }: { id: string; depth: number; context: TreeContext }) {
  const store = useEditor();
  const node = useNode(id);
  const children = useChildIds(id);
  const selected = useViewField("selection", (selection) => selection.includes(id));
  const expanded = useViewField("expanded", (open) => open.has(id));
  const renaming = useViewField("renaming", (renamed) => renamed === id);
  const hovered = useViewField("hover", (hover) => hover === id);
  const readOnly = useViewField("readOnly");
  if (!node) return null;
  const hasChildren = children.length > 0;
  // Mains, sets and instances are violet (08 Components); layers inside an instance are the main's, so they can't
  // be dragged or locked here.
  const component = !!(node.component || node.componentSet || node.instance || node.slot);
  // Layers drop inside frames, but inside an instance only into its slots.
  const takesLayers =
    (node.type === "frame" &&
      !node.instance &&
      !node.breakpoint &&
      (!node.source || (!!node.slot && !node.source.breakpoint))) ||
    (!!node.boolean && !node.source);
  // A slot an instance filled: how many of its own layers it holds.
  const filled = node.source && node.slot ? children.filter((child) => !child.includes(";")).length : 0;
  const inInstance = !!node.source;
  // A flex child taken out of the flow, marked in the layer tree.
  const absolute = node.styles.position === "absolute" && store.isLayoutParent(node.parentId);
  const spot = context.drop?.id === id ? context.drop.where : null;

  const toggle = () => {
    const next = new Set(store.view.expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    store.set({ expanded: next });
  };

  const click = (event: React.MouseEvent) => {
    const selection = store.view.selection;
    if (event.shiftKey && selection.length) {
      // A range among the rows between the last selected and this one.
      const rows = context.rows.current.map((row) => row.id);
      const from = rows.indexOf(selection[selection.length - 1] as string);
      const to = rows.indexOf(id);
      if (from >= 0 && to >= 0) {
        const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1);
        store.select(Array.from(new Set([...selection, ...range])));
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      store.select(selection.includes(id) ? selection.filter((other) => other !== id) : [...selection, id]);
      return;
    }
    store.select([id]);
  };

  return (
    <div
      data-layer={id}
      role="treeitem"
      aria-selected={selected}
      aria-expanded={hasChildren ? expanded : undefined}
      draggable={!readOnly && !renaming && !inInstance}
      onDragStart={(event) => {
        const ids = store.view.selection.includes(id) ? store.view.selection : [id];
        context.dragging.current = ids.filter((nodeId) => !store.isLocked(nodeId));
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/x-straye-layer", id);
      }}
      onDragOver={(event) => {
        if (!context.dragging.current) return;
        event.preventDefault();
        event.stopPropagation();
        const box = event.currentTarget.getBoundingClientRect();
        const y = (event.clientY - box.top) / box.height;
        const where = takesLayers && y > 0.25 && y < 0.75 ? "inside" : y < 0.5 ? "before" : "after";
        if (context.drop?.id !== id || context.drop.where !== where) context.setDrop({ id, where });
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        finishDrop(store, context.dragging, context.drop, context.setDrop);
      }}
      onDragEnd={() => {
        context.dragging.current = null;
        context.setDrop(null);
      }}
      onClick={click}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!store.view.selection.includes(id)) store.select([id]);
        store.set({ contextMenu: { x: event.clientX, y: event.clientY, under: [], layersOnly: false } });
      }}
      onDoubleClick={() => !readOnly && store.set({ renaming: id })}
      onPointerEnter={() => store.set({ hover: id })}
      onPointerLeave={() => store.view.hover === id && store.set({ hover: null })}
      className={cn(
        "group relative flex h-7 shrink-0 cursor-default items-center gap-1 rounded-[8px] pr-1.5 text-[12.5px] leading-4",
        selected
          ? component
            ? "bg-violet/12 font-semibold text-violet"
            : "bg-accent-tint font-semibold text-accent-text"
          : hovered
            ? "bg-hover"
            : "hover:bg-hover",
        !selected && (node.hidden ? "text-text-3" : component ? "text-violet" : "text-text"),
        spot === "inside" && "shadow-[inset_0_0_0_1.5px_var(--color-accent)]",
      )}
      style={{ paddingLeft: 4 + depth * 16 }}
    >
      {spot === "before" && (
        <span
          className="pointer-events-none absolute -top-px right-1 h-0.5 rounded-full bg-accent"
          style={{ left: 4 + depth * 16 }}
        />
      )}
      {spot === "after" && (
        <span
          className="pointer-events-none absolute right-1 -bottom-px h-0.5 rounded-full bg-accent"
          style={{ left: 4 + depth * 16 }}
        />
      )}
      <span className="flex w-3.5 shrink-0 justify-center">
        {hasChildren && (
          <button
            type="button"
            aria-label={expanded ? "Collapse" : "Expand"}
            className={cn("flex size-3.5 items-center justify-center", selected ? "text-accent-text" : "text-text-3")}
            onClick={(event) => {
              event.stopPropagation();
              toggle();
            }}
          >
            {expanded ? <ChevronDown /> : <ChevronRight />}
          </button>
        )}
      </span>
      <span
        className={cn(
          "flex w-[18px] shrink-0 justify-center",
          component ? "text-violet" : selected ? "text-accent-text" : "text-text-2",
        )}
      >
        {iconFor(node)}
      </span>
      {renaming ? (
        <InlineRename
          value={node.name}
          onDone={(name) => {
            store.set({ renaming: null });
            if (name !== null) store.edit((doc) => renameLayer(doc, id, name));
          }}
        />
      ) : (
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
      )}
      {filled > 0 && !renaming && (
        <span
          className="shrink-0 pr-1 font-mono text-[11px] leading-[14px] text-text-3"
          title="Layers this instance put in the slot"
        >
          {filled}
        </span>
      )}
      {node.boolean && !renaming && (
        <span
          className={cn(
            "shrink-0 rounded-[5px] px-1 text-[10.5px] leading-[15px] font-medium",
            selected ? "bg-accent/15 text-accent-text" : "bg-tray text-text-2",
          )}
          title={`Boolean group: ${BOOLEAN_NAMES[node.boolean.op].toLowerCase()} of its layers, worked out live`}
        >
          {BOOLEAN_NAMES[node.boolean.op]}
        </span>
      )}
      {absolute && !renaming && (
        <span
          className={cn("flex shrink-0", selected ? "text-accent-text" : "text-text-3")}
          title="Absolute position: placed on its own, outside the flex layout"
        >
          <AbsoluteIcon />
        </span>
      )}
      {!readOnly && !renaming && (
        <span
          className={cn("flex shrink-0 items-center", !(node.locked || node.hidden) && "invisible group-hover:visible")}
        >
          {!inInstance && (
            <RowToggle
              label={node.locked ? "Unlock" : "Lock"}
              on={node.locked}
              onClick={() => toggleLocked(store, [id])}
            >
              {node.locked ? <LockIcon size={12} /> : <UnlockIcon size={12} />}
            </RowToggle>
          )}
          <RowToggle label={node.hidden ? "Show" : "Hide"} on={node.hidden} onClick={() => toggleHidden(store, [id])}>
            {node.hidden ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
          </RowToggle>
        </span>
      )}
    </div>
  );
});

/** A dashed box with a dot: laid out on its own inside a flex parent. */
function AbsoluteIcon() {
  return (
    <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden>
      <rect x="1.5" y="1.5" width="9" height="9" rx="2" stroke="currentColor" strokeDasharray="2 1.5" />
      <circle cx="6" cy="6" r="1.5" fill="currentColor" />
    </svg>
  );
}

function RowToggle({
  label,
  on,
  onClick,
  children,
}: {
  label: string;
  on: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(
        "flex size-5 items-center justify-center rounded-[5px] text-text-2 hover:bg-card hover:text-text",
        !on && "invisible group-hover:visible",
      )}
    >
      {children}
    </button>
  );
}
