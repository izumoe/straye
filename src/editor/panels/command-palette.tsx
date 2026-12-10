import { Dialog } from "@base-ui/react/dialog";
import { cn } from "@straye/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { hasMod } from "~/lib/platform";
import {
  deleteSelection,
  duplicateSelection,
  openSearch,
  reorder,
  setFlex,
  setGrid,
  toggleHidden,
  toggleInterface,
  toggleLeftPanel,
  toggleLocked,
  unwrapFrame,
  wrapInFrame,
  zoomStep,
  zoomTo100,
  zoomToFit,
  zoomToSelection,
} from "../actions";
import {
  combineSelectionAsVariants,
  createComponentFromSelection,
  detachSelection,
  resetSelection,
  selectMatchingLayers,
} from "../component-actions";
import { OPEN_ICONS } from "../icon-library/panel";
import { SearchIcon } from "../icons";
import { OPEN_SHADERS } from "../shaders/picker";
import { withNotice } from "../shortcuts";
import { type EditorStore, type ToggleSetting, useEditor, usePages, useView } from "../store";
import { booleanSelection, canBoolean, canFlatten, flattenSelection, outlineSelection } from "../tools/booleans";
import {
  align,
  collapseLayers,
  copyStyles,
  distribute,
  eyedropper,
  flipSelection,
  pasteStyles,
  placed,
  resizeTo,
  swapFillAndStroke,
  tidyUp,
  toggleClip,
  unlockAll,
} from "../tools/commands";
import {
  ALPHA_MASK_PRESETS,
  applyAlphaMask,
  applyClipPreset,
  CLIP_PRESETS,
  canMaskSelection,
  clearMask,
  hasMask,
  maskSelection,
} from "../tools/masks";
import { canSplitSvg, enterPathEdit, isEditableVector, splitSvgSelection } from "../tools/path-tools";
import { scaleNodeTree } from "../tools/scale";
import { fieldClass, focusOnMount } from "./controls";
import { copyAsPng, copyAsReact, copyAsTailwind } from "./export-section";
import { PLACE_IMAGE, TOOLBAR_POSITIONS } from "./tool-rail";

export type CommandItem = {
  id: string;
  label: string;
  group: string;
  shortcut?: string;
  keywords?: string;
  run: () => void;
};

/** Scores a command label + keywords against a query: prefix > word start > substring > fuzzy subsequence. */
export function scoreMatch(query: string, label: string, keywords = ""): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const hay = label.toLowerCase();
  if (hay.startsWith(q)) return 1000 - hay.length;
  const wordIndex = hay.indexOf(` ${q}`);
  if (wordIndex >= 0) return 800 - wordIndex;
  const subIndex = hay.indexOf(q);
  if (subIndex >= 0) return 600 - subIndex;
  const kw = keywords.toLowerCase();
  if (kw.includes(q)) return 400;

  let qi = 0;
  let score = 0;
  let prev = -2;
  for (let i = 0; i < hay.length && qi < q.length; i++) {
    if (hay[i] === q[qi]) {
      score += i === prev + 1 ? 15 : i === 0 || hay[i - 1] === " " ? 10 : 3;
      prev = i;
      qi++;
    }
  }
  return qi === q.length ? score : 0;
}

export function filterCommands<T extends { label: string; group: string; keywords?: string }>(
  items: T[],
  query: string,
): T[] {
  const q = query.trim();
  if (!q) return items;
  return items
    .map((item, index) => ({ item, index, score: scoreMatch(q, item.label, `${item.group} ${item.keywords ?? ""}`) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}

export type CommandSource = {
  store: EditorStore;
  readOnly: boolean;
  hideUi: boolean;
  selection: string[];
  settings: EditorStore["view"]["settings"];
  pages: { id: string; name: string }[];
};

export function buildCommands({ store, readOnly, hideUi, selection, settings, pages }: CommandSource): CommandItem[] {
  const items: CommandItem[] = [];
  const add = (item: CommandItem) => items.push(item);
  const hasSelection = selection.length > 0;
  const nodes = selection.map((id) => store.node(id)).filter((node): node is NonNullable<typeof node> => !!node);
  const single = nodes.length === 1 ? nodes[0] : undefined;
  const hasInstance = nodes.some((node) => node.instance || node.source);
  const hasSvg = nodes.some((node) => node.type === "svg" && !node.boolean);
  const canEditVector = Boolean(!readOnly && single && isEditableVector(store, single.id));

  if (!readOnly && hasSelection) {
    add({
      id: "wrap-frame",
      group: "Edit",
      label: "Wrap in frame",
      shortcut: "Shift F",
      run: () => wrapInFrame(store),
    });
    add({
      id: "unwrap-frame",
      group: "Edit",
      label: "Unwrap frame",
      shortcut: "Ctrl Backspace",
      run: () => unwrapFrame(store),
    });
    add({
      id: "flex-add",
      group: "Layout",
      label: "Add Flex layout",
      keywords: "auto layout stack flexbox",
      shortcut: "Shift A",
      run: () => setFlex(store, true),
    });
    add({
      id: "grid-add",
      group: "Layout",
      label: "Add CSS Grid layout",
      keywords: "columns rows",
      run: () => setGrid(store),
    });
    add({
      id: "flex-remove",
      group: "Layout",
      label: "Remove Flex / Grid layout",
      shortcut: "Alt Shift A",
      run: () => setFlex(store, false),
    });
    add({
      id: "duplicate",
      group: "Edit",
      label: "Duplicate",
      shortcut: "Ctrl D",
      run: () => duplicateSelection(store),
    });
    add({
      id: "delete",
      group: "Edit",
      label: "Delete selection",
      shortcut: "Backspace",
      run: () => deleteSelection(store),
    });
    add({
      id: "toggle-hidden",
      group: "Edit",
      label: "Hide / Show selection",
      shortcut: "Ctrl Shift H",
      run: () => toggleHidden(store),
    });
    add({
      id: "toggle-locked",
      group: "Edit",
      label: "Lock / Unlock selection",
      shortcut: "Ctrl Shift L",
      run: () => toggleLocked(store),
    });
    add({
      id: "bring-front",
      group: "Arrange",
      label: "Bring to front",
      shortcut: "]",
      run: () => reorder(store, "front"),
    });
    add({
      id: "send-back",
      group: "Arrange",
      label: "Send to back",
      shortcut: "[",
      run: () => reorder(store, "back"),
    });
    add({
      id: "copy-styles",
      group: "Edit",
      label: "Copy styles",
      shortcut: "Ctrl Alt C",
      run: () => copyStyles(store),
    });
    add({
      id: "paste-styles",
      group: "Edit",
      label: "Paste styles",
      shortcut: "Ctrl Alt V",
      run: () => pasteStyles(store),
    });
    add({
      id: "swap-paint",
      group: "Edit",
      label: "Swap fill and stroke",
      shortcut: "Shift X",
      run: () => swapFillAndStroke(store),
    });
    add({
      id: "flip-x",
      group: "Edit",
      label: "Flip horizontal",
      shortcut: "Shift H",
      keywords: "mirror",
      run: () => flipSelection(store, "x"),
    });
    add({
      id: "flip-y",
      group: "Edit",
      label: "Flip vertical",
      shortcut: "Shift V",
      keywords: "mirror",
      run: () => flipSelection(store, "y"),
    });
    add({
      id: "toggle-clip",
      group: "Edit",
      label: "Toggle clip content",
      shortcut: "Alt C",
      run: () => toggleClip(store),
    });
    add({
      id: "scale-2x",
      group: "Edit",
      label: "Scale 2×",
      keywords: "proportion resize double",
      run: () => {
        scaleNodeTree(store, selection, 2);
      },
    });
    add({
      id: "scale-half",
      group: "Edit",
      label: "Scale 0.5×",
      keywords: "proportion resize half",
      run: () => {
        scaleNodeTree(store, selection, 0.5);
      },
    });
    add({
      id: "resize-fit",
      group: "Layout",
      label: "Resize to fit content",
      keywords: "hug",
      run: () => resizeTo(store, "fit"),
    });
    add({
      id: "resize-fill",
      group: "Layout",
      label: "Resize to fill container",
      run: () => resizeTo(store, "fill"),
    });
    if (canEditVector && single) {
      add({
        id: "edit-vector",
        group: "Vector",
        label: "Edit vector points",
        keywords: "pen path nodes",
        shortcut: "Enter",
        run: () => enterPathEdit(store, single.id),
      });
    }

    add({
      id: "align-left",
      group: "Align",
      label: "Align left",
      shortcut: "Alt A",
      run: () => align(store, "left"),
    });
    add({
      id: "align-hcenter",
      group: "Align",
      label: "Align horizontal centers",
      shortcut: "Alt H",
      run: () => align(store, "hcenter"),
    });
    add({
      id: "align-right",
      group: "Align",
      label: "Align right",
      shortcut: "Alt D",
      run: () => align(store, "right"),
    });
    add({ id: "align-top", group: "Align", label: "Align top", shortcut: "Alt W", run: () => align(store, "top") });
    add({
      id: "align-vcenter",
      group: "Align",
      label: "Align vertical centers",
      shortcut: "Alt V",
      run: () => align(store, "vcenter"),
    });
    add({
      id: "align-bottom",
      group: "Align",
      label: "Align bottom",
      shortcut: "Alt S",
      run: () => align(store, "bottom"),
    });
    if (selection.length >= 2) {
      add({
        id: "dist-x",
        group: "Align",
        label: "Distribute horizontally",
        shortcut: "Alt Shift H",
        run: () => distribute(store, "x"),
      });
      add({
        id: "dist-y",
        group: "Align",
        label: "Distribute vertically",
        shortcut: "Alt Shift V",
        run: () => distribute(store, "y"),
      });
    }
    if (placed(store, selection).length >= 3) {
      add({
        id: "tidy-up",
        group: "Align",
        label: "Tidy up",
        shortcut: "Ctrl Alt Shift T",
        keywords: "smart selection grid space distribute",
        run: () => tidyUp(store),
      });
    }

    if (canBoolean(store)) {
      add({
        id: "bool-union",
        group: "Vector",
        label: "Union selection",
        keywords: "boolean combine",
        run: () => void booleanSelection(store, "union"),
      });
      add({
        id: "bool-subtract",
        group: "Vector",
        label: "Subtract selection",
        keywords: "boolean",
        run: () => void booleanSelection(store, "subtract"),
      });
      add({
        id: "bool-intersect",
        group: "Vector",
        label: "Intersect selection",
        keywords: "boolean",
        run: () => void booleanSelection(store, "intersect"),
      });
      add({
        id: "bool-exclude",
        group: "Vector",
        label: "Exclude selection",
        keywords: "boolean xor",
        run: () => void booleanSelection(store, "exclude"),
      });
    }
    if (canFlatten(store)) {
      add({
        id: "flatten",
        group: "Vector",
        label: "Flatten vector",
        keywords: "boolean",
        shortcut: "Ctrl E",
        run: () => void flattenSelection(store),
      });
    }
    if (hasSvg) {
      add({
        id: "outline-stroke",
        group: "Vector",
        label: "Outline stroke",
        shortcut: "Ctrl Shift O",
        run: () => void outlineSelection(store),
      });
    }
    if (canSplitSvg(store)) {
      add({
        id: "split-svg",
        group: "Vector",
        label: "Split SVG into paths",
        keywords: "explode ungroup separate paths",
        run: () => splitSvgSelection(store),
      });
    }
    if (canMaskSelection(store)) {
      add({
        id: "mask-selection",
        group: "Mask",
        label: "Use as mask",
        keywords: "clip alpha mask container",
        shortcut: "Ctrl Alt M",
        run: () => maskSelection(store),
      });
    }
    if (hasMask(nodes)) {
      add({
        id: "mask-remove",
        group: "Mask",
        label: "Remove mask",
        keywords: "clip alpha",
        run: () => clearMask(store),
      });
    }
    add({
      id: "mask-circle",
      group: "Mask",
      label: "Mask as circle",
      keywords: "clip path shape",
      run: () => applyClipPreset(store, CLIP_PRESETS[0].value),
    });
    add({
      id: "mask-fade-bottom",
      group: "Mask",
      label: "Mask with bottom fade",
      keywords: "alpha gradient mask image",
      run: () => applyAlphaMask(store, ALPHA_MASK_PRESETS[0].value),
    });

    add({
      id: "create-comp",
      group: "Components",
      label: "Create component",
      shortcut: "Ctrl Alt K",
      run: () => createComponentFromSelection(store),
    });
    if (nodes.some((node) => node.instance)) {
      add({
        id: "detach-inst",
        group: "Components",
        label: "Detach instance",
        shortcut: "Ctrl Alt B",
        run: () => detachSelection(store),
      });
    }
    if (hasInstance) {
      add({
        id: "reset-overrides",
        group: "Components",
        label: "Reset component overrides",
        run: () => resetSelection(store),
      });
    }
    if (selection.length >= 2) {
      add({
        id: "combine-variants",
        group: "Components",
        label: "Combine as variants",
        run: () => combineSelectionAsVariants(store),
      });
    }
    add({
      id: "select-matching",
      group: "Selection",
      label: "Select matching layers",
      run: () => selectMatchingLayers(store),
    });
  }

  if (hasSelection) {
    add({
      id: "copy-tailwind",
      group: "Export",
      label: "Copy as Tailwind CSS",
      shortcut: "Alt T",
      run: () => void withNotice(store, () => copyAsTailwind(store), "Copied as Tailwind"),
    });
    add({
      id: "copy-react",
      group: "Export",
      label: "Copy as React JSX",
      shortcut: "Alt R",
      run: () => void withNotice(store, () => copyAsReact(store), "Copied as React CSS"),
    });
    add({
      id: "copy-png",
      group: "Export",
      label: "Copy as PNG",
      shortcut: "Ctrl Shift C",
      run: () => {
        const [first] = store.view.selection;
        if (first) void withNotice(store, () => copyAsPng(store, first), "Copied as PNG");
      },
    });
  }

  add({ id: "tool-move", group: "Tools", label: "Move tool", shortcut: "V", run: () => store.set({ tool: "move" }) });
  add({ id: "tool-hand", group: "Tools", label: "Hand tool", shortcut: "H", run: () => store.set({ tool: "hand" }) });
  if (!readOnly) {
    add({
      id: "tool-frame",
      group: "Tools",
      label: "Frame tool",
      shortcut: "F",
      run: () => store.set({ tool: "frame" }),
    });
    add({
      id: "tool-rect",
      group: "Tools",
      label: "Rectangle tool",
      shortcut: "R",
      run: () => store.set({ tool: "rectangle" }),
    });
    add({ id: "tool-pen", group: "Tools", label: "Pen tool", shortcut: "P", run: () => store.set({ tool: "pen" }) });
    add({
      id: "tool-scale",
      group: "Tools",
      label: "Scale tool",
      shortcut: "K",
      run: () => store.set({ tool: "scale" }),
    });
    add({
      id: "tool-text",
      group: "Tools",
      label: "Text tool",
      shortcut: "T",
      run: () => store.set({ tool: "text" }),
    });
    // Place image, Shaders, and Icons dispatch events handled by ToolRail, which is unmounted when hideUi is active.
    if (!hideUi) {
      add({
        id: "insert-image",
        group: "Insert",
        label: "Place image",
        shortcut: "Ctrl Shift K",
        run: () => window.dispatchEvent(new Event(PLACE_IMAGE)),
      });
      add({
        id: "insert-shaders",
        group: "Insert",
        label: "Open Shaders",
        shortcut: "S",
        run: () => window.dispatchEvent(new Event(OPEN_SHADERS)),
      });
      add({
        id: "insert-icons",
        group: "Insert",
        label: "Open Icons",
        run: () => window.dispatchEvent(new Event(OPEN_ICONS)),
      });
    }
    add({
      id: "eyedropper",
      group: "Tools",
      label: "Eyedropper",
      shortcut: "I",
      run: () =>
        void eyedropper(store)
          .then((msg) => msg && store.notify?.(msg))
          .catch((err: unknown) => store.onError?.(err)),
    });
  }
  add({
    id: "tool-comment",
    group: "Tools",
    label: "Comment tool",
    shortcut: "C",
    run: () => {
      store.set({ tool: "comment" });
      store.setSettings({ comments: true });
    },
  });

  add({ id: "zoom-in", group: "View", label: "Zoom in", shortcut: "Ctrl =", run: () => zoomStep(store, 1) });
  add({ id: "zoom-out", group: "View", label: "Zoom out", shortcut: "Ctrl -", run: () => zoomStep(store, -1) });
  add({ id: "zoom-100", group: "View", label: "Zoom to 100%", shortcut: "Shift 0", run: () => zoomTo100(store) });
  add({ id: "zoom-fit", group: "View", label: "Zoom to fit", shortcut: "Shift 1", run: () => zoomToFit(store) });
  add({
    id: "zoom-selection",
    group: "View",
    label: "Zoom to selection",
    shortcut: "Shift 2",
    run: () => zoomToSelection(store),
  });
  add({
    id: "toggle-ui",
    group: "View",
    label: "Show / Hide UI",
    shortcut: "Ctrl \\",
    run: () => toggleInterface(store),
  });
  add({
    id: "toggle-left",
    group: "View",
    label: "Toggle left panel",
    shortcut: "Shift \\",
    run: () => toggleLeftPanel(store),
  });
  add({
    id: "collapse-layers",
    group: "View",
    label: "Collapse all layers",
    shortcut: "Alt L",
    run: () => collapseLayers(store),
  });
  if (!readOnly) add({ id: "unlock-all", group: "View", label: "Unlock all layers", run: () => unlockAll(store) });
  if (store.view.manualGuides.length > 0) {
    add({
      id: "clear-guides",
      group: "View",
      label: "Clear guides",
      run: () => store.set({ manualGuides: [] }),
    });
  }
  add({ id: "search-file", group: "View", label: "Find in file", shortcut: "Ctrl F", run: () => openSearch(store) });
  add({
    id: "hotkeys",
    group: "View",
    label: "Keyboard shortcuts",
    shortcut: "Ctrl Shift ?",
    run: () => store.set({ hotkeys: true }),
  });

  const toggles: { key: ToggleSetting; label: string; shortcut?: string }[] = [
    { key: "pixelGrid", label: "Toggle pixel grid", shortcut: "Ctrl '" },
    { key: "snapToPixel", label: "Toggle snap to pixel", shortcut: "Ctrl Shift '" },
    { key: "layoutGuides", label: "Toggle layout guides", shortcut: "Shift G" },
    { key: "rulers", label: "Toggle rulers", shortcut: "Shift R" },
    { key: "cursors", label: "Toggle multiplayer cursors", shortcut: "Shift M" },
    { key: "comments", label: "Toggle comments", shortcut: "Shift C" },
    { key: "playMotion", label: "Toggle play motion" },
  ];
  for (const toggle of toggles) {
    add({
      id: `setting-${toggle.key}`,
      group: "Settings",
      label: toggle.label,
      shortcut: toggle.shortcut,
      run: () => store.setSettings({ [toggle.key]: !settings[toggle.key] }),
    });
  }

  for (const pos of TOOLBAR_POSITIONS) {
    add({
      id: `toolbar-${pos.value}`,
      group: "Toolbar",
      label: `Dock toolbar to ${pos.value}`,
      keywords: "toolbar position",
      run: () => store.setSettings({ toolbarPosition: pos.value }),
    });
  }

  if (pages.length > 1) {
    for (const page of pages) {
      add({
        id: `page-${page.id}`,
        group: "Pages",
        label: `Go to page: ${page.name}`,
        run: () => store.setPage(page.id),
      });
    }
  }

  return items;
}

/** Command palette (Ctrl K / Ctrl /): quick launcher for tools, layout, booleans, components, view settings, and pages. */
export function CommandPalette() {
  const open = useView((view) => view.commandPalette);
  return open ? <CommandPaletteDialog /> : null;
}

function CommandPaletteDialog() {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const hideUi = useView((view) => view.hideUi);
  const selection = useView((view) => view.selection);
  const settings = useView((view) => view.settings);
  const pages = usePages();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const commands = useMemo(
    () => buildCommands({ store, readOnly, hideUi, selection, settings, pages }),
    [store, readOnly, hideUi, selection, settings, pages],
  );

  const filtered = useMemo(() => filterCommands(commands, query), [commands, query]);
  const boundedActive = filtered.length ? Math.min(active, filtered.length - 1) : 0;

  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-idx="${boundedActive}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [boundedActive]);

  const execute = (item: CommandItem | undefined) => {
    if (!item) return;
    store.set({ commandPalette: false });
    item.run();
  };

  return (
    <Dialog.Root open onOpenChange={(next) => store.set({ commandPalette: next })}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-backdrop transition-opacity data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup
          onKeyDown={(event) => {
            if (
              hasMod(event) &&
              (event.key.toLowerCase() === "k" || event.key === "/") &&
              !event.shiftKey &&
              !event.altKey
            ) {
              event.preventDefault();
              event.stopPropagation();
              store.set({ commandPalette: false });
              return;
            }
            if (event.key === "ArrowDown") {
              event.preventDefault();
              event.stopPropagation();
              if (filtered.length) setActive((boundedActive + 1) % filtered.length);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              event.stopPropagation();
              if (filtered.length) setActive((boundedActive - 1 + filtered.length) % filtered.length);
            } else if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              execute(filtered[boundedActive]);
            }
          }}
          className="fixed top-[16%] left-1/2 z-50 flex max-h-[min(500px,calc(100dvh-64px))] w-[min(520px,calc(100vw-32px))] -translate-x-1/2 flex-col overflow-hidden rounded-[16px] bg-card shadow-dialog outline-none"
        >
          <Dialog.Title className="sr-only">Command palette</Dialog.Title>
          <div className="p-2.5 shadow-[inset_0_-1px_0_var(--color-border)]">
            <label className={cn(fieldClass, "h-9 px-3")}>
              <span className="text-text-2">
                <SearchIcon size={14} />
              </span>
              <input
                ref={focusOnMount}
                aria-label="Run a command"
                placeholder="Type a command or search..."
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                className="w-full bg-transparent text-[13px] leading-4 outline-none placeholder:text-text-fade"
              />
            </label>
          </div>
          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
            {filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs text-text-fade">No matching commands.</p>
            ) : (
              filtered.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  data-idx={i}
                  onMouseEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onClick={() => execute(item)}
                  className={cn(
                    "flex h-8 w-full items-center gap-2.5 rounded-[9px] px-2.5 text-left text-[12.5px] leading-4 transition-colors",
                    i === boundedActive ? "bg-tray text-text" : "text-text-2 hover:text-text",
                  )}
                >
                  <span className="w-[74px] shrink-0 truncate text-[11px] text-text-fade">{item.group}</span>
                  <span className="min-w-0 flex-1 truncate font-medium text-text">{item.label}</span>
                  {item.shortcut && (
                    <kbd className="shrink-0 rounded-[5px] bg-card px-1.5 py-0.5 font-mono text-[10.5px] leading-4 text-text-2 shadow-[inset_0_0_0_1px_var(--color-line-soft)]">
                      {item.shortcut}
                    </kbd>
                  )}
                </button>
              ))
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
