import type { BooleanOp } from "@straye/doc";
import { useEffect } from "react";
import { hasMod, isMac, isTyping } from "~/lib/platform";
import {
  deleteSelection,
  duplicateSelection,
  goToArtboard,
  goToPage,
  nudge,
  opacityKey,
  openSearch,
  panBy,
  reorder,
  selectAll,
  selectChildren,
  selectParent,
  setFlex,
  toggleHidden,
  toggleInterface,
  toggleLeftPanel,
  toggleLocked,
  unwrapFrame,
  zoomStep,
  zoomTo100,
  zoomToFit,
  zoomToSelection,
} from "./actions";
import type { Interactions } from "./canvas/interactions";
import { copySelection, type PasteMode, pasteFrom, pasteFromClipboard, placeImage } from "./clipboard";
import type { Collab } from "./collab";
import { createComponentFromSelection, detachSelection, placeComponent } from "./component-actions";
import { isRiveFile, placeRive } from "./embeds/place";
import { trackFocusModality } from "./focus-modality";
import { COMPONENT_DRAG } from "./panels/assets-panel";
import { copyAsPng, copyAsReact, copyAsTailwind, describeError, exportLayer } from "./panels/export-section";
import { PLACE_IMAGE } from "./panels/tool-rail";
import { PROTOTYPE_HOTKEYS } from "./prototype/hotkeys";
import { prototypeKey } from "./prototype/keys";
import { OPEN_SHADERS } from "./shaders/picker";
import type { EditorStore, Tool } from "./store";
import { booleanSelection, flattenSelection, outlineSelection } from "./tools/booleans";
import {
  type AlignEdge,
  align,
  collapseLayers,
  copyStyles,
  distribute,
  eyedropper,
  flipSelection,
  frameSelection,
  pasteStyles,
  resizeBy,
  resizeTo,
  selectOthers,
  setTextAlign,
  stepFontSize,
  stepFontWeight,
  stepLetterSpacing,
  stepLineHeight,
  swapFillAndStroke,
  tidyUp,
  toggleBold,
  toggleClip,
  toggleItalic,
  toggleList,
  toggleUnderline,
  unlockAll,
} from "./tools/commands";
import { maskSelection } from "./tools/masks";

// The editor's hotkeys, all on Ctrl. The same table feeds the
// keyboard shortcuts sheet (Ctrl Shift ?).

export type HotkeyGroup = { title: string; keys: [label: string, keys: string][] };

export const HOTKEYS: HotkeyGroup[] = [
  {
    title: "Tools",
    keys: [
      ["Move", "V"],
      ["Hand", "H"],
      ["Pan while held", "Space"],
      ["Frame", "F"],
      ["Rectangle", "R"],
      ["Text", "T"],
      ["Pen", "P"],
      ["Shaders", "S"],
      ["Comment", "C"],
      ["Zoom while held (Alt zooms out)", "Z, Ctrl Space"],
      ["Eyedropper", "I"],
      ["Measure while held", "Alt"],
      ["Search in file", "Ctrl F"],
      ["Command palette", "Ctrl K"],
      ["Keyboard shortcuts", "Ctrl Shift ?"],
    ],
  },
  {
    title: "Selection",
    keys: [
      ["Select children, edit text or path", "Enter"],
      ["Select parent", "Esc"],
      ["Select parent", "Shift Enter"],
      ["Next and previous sibling", "Tab"],
      ["Select all siblings", "Ctrl A"],
      ["Select others", "Ctrl Shift A"],
      ["Clear selection", "Shift Esc, Ctrl Esc"],
      ["Select parent", "\\"],
      ["Deep select", "Ctrl click"],
      ["Next and previous artboard", "N"],
      ["Next and previous page", "Page Down"],
    ],
  },
  {
    title: "Layers",
    keys: [
      ["Show or hide", "Ctrl Shift H"],
      ["Lock or unlock", "Ctrl Shift L"],
      ["Design tab, Theme tab, Assets tab", "Alt 1, Alt 2, Alt 3"],
      ["Collapse all layers", "Alt L"],
      ["Unlock all", "Ctrl Alt Shift L"],
      ["Delete", "Delete"],
      ["Bring to front, send to back", "], ["],
      ["Move forward, backward", "Ctrl ], Ctrl ["],
    ],
  },
  {
    title: "3D",
    keys: [
      ["Orbit a layer in 3D", "Alt drag a rotate handle"],
      ["Turn about X or Y", "Drag a gizmo ring"],
      ["Snap turns to 15°", "Shift while turning"],
      ["Move the origin", "Drag the gizmo crosshair"],
      ["Snap the origin to edges", "Shift while dragging it"],
    ],
  },
  {
    title: "Edit",
    keys: [
      ["Undo", "Ctrl Z"],
      ["Redo", "Ctrl Shift Z"],
      ["Copy, cut, paste", "Ctrl C, X, V"],
      ["Paste on top", "Ctrl Shift V"],
      ["Copy as PNG", "Ctrl Shift C"],
      ["Copy as Tailwind", "Alt T"],
      ["Copy as React CSS", "Alt R"],
      ["Export", "Ctrl Shift E"],
      ["Duplicate", "Ctrl D"],
      ["Wrap in frame", "Ctrl Alt G"],
      ["Use as mask", "Ctrl Alt M"],
      ["Unwrap frame", "Ctrl Shift G"],
      ["Add flex layout", "Shift A"],
      ["Remove flex", "Alt Shift A"],
      ["Nudge", "Arrows"],
      ["Large nudge", "Shift arrows"],
      ["Resize", "Ctrl arrows"],
      ["Resize to fit, to fill", "Ctrl Alt Shift R, F"],
      ["Align top, bottom, left, right", "Alt W, S, A, D"],
      ["Align centres", "Alt V, Alt H"],
      ["Distribute", "Alt Shift H, V"],
      ["Tidy up", "Ctrl Alt Shift T"],
      ["Clip content", "Alt C"],
      ["Frame selection", "Shift F"],
      ["Copy and paste styles", "Ctrl Alt C, V"],
      ["Opacity", "0 to 9"],
      ["Swap fill and stroke", "Shift X"],
    ],
  },
  {
    title: "Components",
    keys: [
      ["Create component", "Ctrl Alt K"],
      ["Detach instance", "Ctrl Alt B"],
      ["Insert detached from Assets", "Alt drag"],
    ],
  },
  {
    title: "Boolean",
    keys: [
      ["Union", "Ctrl Alt U"],
      ["Subtract", "Ctrl Alt S"],
      ["Intersect", "Ctrl Alt I"],
      ["Exclude", "Ctrl Alt X"],
      ["Flatten", "Ctrl E"],
      ["Outline text and stroke", "Ctrl Shift O"],
      ["Release a boolean group", "Ctrl Shift G"],
    ],
  },
  {
    title: "Text",
    keys: [
      ["Bold", "Ctrl B"],
      ["Italic", "Ctrl I"],
      ["Underline", "Ctrl U"],
      ["Bulleted list", "Ctrl Shift 8"],
      ["Numbered list", "Ctrl Shift 7"],
      ["Nest or unnest a list item, in a text", "Tab, Shift Tab"],
      ["New line inside a list item, in a text", "Shift Enter"],
      ["Link, while typing in a text", "Ctrl K"],
      ["Paste without formatting, in a text", "Ctrl Shift V"],
      ["Font size down, up", "Ctrl Shift <, >"],
      ["Font weight down, up", "Ctrl Alt <, >"],
      ["Letter spacing down, up", "Alt <, >"],
      ["Line height down, up", "Alt Shift <, >"],
      ["Align left, centre, right, justify", "Ctrl Alt L, T, R, J"],
    ],
  },
  {
    title: "View",
    keys: [
      ["Zoom in", "Ctrl ="],
      ["Zoom out", "Ctrl -"],
      ["Zoom to 100%", "Shift 0"],
      ["Zoom to fit", "Shift 1"],
      ["Zoom to selection", "Shift 2"],
      ["Show pixel grid", "Ctrl '"],
      ["Snap to pixel", "Ctrl Shift '"],
      ["Layout guides", "Shift G"],
      ["Show or hide cursors", "Shift M"],
      ["Show or hide comments", "Shift C"],
      ["Show or hide the interface", "Ctrl ."],
      ["Show or hide the left panel", "Shift ."],
      ["Go to dashboard", "Ctrl Shift D"],
    ],
  },
  PROTOTYPE_HOTKEYS,
];

const BOOLEAN_KEYS: Record<string, BooleanOp> = {
  KeyU: "union",
  KeyS: "subtract",
  KeyI: "intersect",
  KeyX: "exclude",
};

/**
 * Whether the key's target is a button-like control the keyboard brought focus to (focus-modality.ts). One that was
 * clicked keeps focus, and the canvas keys still work after it, as they always have.
 */
function isControl(target: EventTarget | null, modality: ReturnType<typeof trackFocusModality>): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (!target.matches("button, a[href], [role=button], [role=checkbox], [role=radio], [role=switch], [role=tab]"))
    return false;
  return modality.byKeyboard(target);
}

/**
 * Keys the editor never takes from the browser: reload and hard reload (Ctrl R, Ctrl Shift R), the address bar
 * (Ctrl L), new and close tab (Ctrl T, Ctrl W), and devtools (F12, Ctrl Shift I, or Cmd Alt I on a Mac). With Alt or
 * Shift added, L, T and R are still the editor's (lock, text alignment, resize to fit); Ctrl Alt J, Ctrl Alt C and
 * Ctrl Shift C stay Justify, Copy styles and Copy as PNG, so devtools opens with F12 or Cmd Alt I instead.
 */
export function isBrowserKey(event: KeyboardEvent): boolean {
  if (event.key === "F12") return true;
  if (!hasMod(event)) return false;
  if (event.code === "KeyI") return isMac() ? event.altKey && !event.shiftKey : event.shiftKey && !event.altKey;
  if (event.altKey) return false;
  if (event.code === "KeyR") return true;
  return !event.shiftKey && (event.code === "KeyL" || event.code === "KeyT" || event.code === "KeyW");
}

export function useShortcuts(store: EditorStore, interactions: Interactions, collab?: Collab) {
  useEffect(() => {
    let zoomReturn: Tool | null = null;
    /** What holds the spring-loaded zoom tool: Z, or Ctrl Space (the Windows key). */
    let zoomHeld: "z" | "space" | null = null;
    const holdZoom = (by: "z" | "space") => {
      if (store.view.tool === "zoom") return;
      zoomReturn = store.view.tool;
      zoomHeld = by;
      store.set({ tool: "zoom", hover: null, panning: false });
    };
    const releaseZoom = () => {
      if (store.view.tool === "zoom" && zoomReturn) store.set({ tool: zoomReturn });
      zoomReturn = null;
      zoomHeld = null;
    };
    /** A paste shortcut waiting for the browser's paste event, which carries the clipboard. */
    let pendingPaste: { mode: PasteMode; at: number } | null = null;
    const modality = trackFocusModality(window);
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = hasMod(event);
      const lower = event.key.toLowerCase();
      if (store.view.commandPalette) {
        if (mod && !event.shiftKey && !event.altKey && (lower === "k" || event.key === "/")) {
          event.preventDefault();
          store.set({ commandPalette: false });
        }
        return;
      }
      if (isTyping(event.target)) return;
      // The pen and path edit mode take Enter, Escape, Delete and arrows while they are in use.
      if (interactions.paths.key(event)) return;
      if (prototypeKey(store, event)) return;
      // Reload, the address bar, tabs and devtools are the browser's, whatever the editor is doing.
      if (isBrowserKey(event)) return;
      const key = event.key;
      // A button, checkbox or radio in a panel or popup that has focus takes Tab and Enter as the browser means
      // them, moving focus on and pressing it; the canvas keeps them while nothing outside it has focus.
      if ((key === "Tab" || key === "Enter") && !mod && isControl(event.target, modality)) return;
      const readOnly = store.view.readOnly;
      const handled = () => event.preventDefault();
      const run = (fn: () => void) => {
        event.preventDefault();
        fn();
      };

      if (key === " ") {
        handled();
        // Ctrl Space held: the zoom tool, as Z is (Windows design tools' key). Cmd Space stays the system's.
        if (event.ctrlKey && !event.metaKey) {
          if (!event.repeat) holdZoom("space");
          return;
        }
        if (!event.repeat) store.set({ panning: true, hover: null });
        return;
      }
      // Alt held: distances from the selection to what the pointer is over.
      if (key === "Alt") {
        handled();
        if (!store.view.measuring) store.set({ measuring: true });
        return;
      }

      // ---- With Ctrl ----
      if (mod) {
        if (lower === "z" && !event.shiftKey) {
          handled();
          if (!readOnly) store.undo.undo();
          return;
        }
        if ((lower === "z" && event.shiftKey) || lower === "y") {
          handled();
          if (!readOnly) store.undo.redo();
          return;
        }
        if (key === "=" || key === "+") return run(() => zoomStep(store, 1));
        if (key === "-" || key === "_") return run(() => zoomStep(store, -1));
        if (key === "0") return run(() => zoomTo100(store));
        if (lower === "a" && !event.shiftKey) return run(() => selectAll(store));
        if (key === "Enter" && !event.shiftKey) return run(() => enter(store, interactions));
        if (lower === "a" && event.shiftKey && !event.altKey) return run(() => selectOthers(store));
        if (key === "Escape") return run(() => store.select([]));
        // Ctrl S saves nothing (the file saves itself); Ctrl Alt S is subtract, below.
        if (lower === "s" && !event.altKey) return handled();
        if (key === "'" || key === '"') {
          handled();
          if (event.shiftKey) store.setSettings({ snapToPixel: !store.view.settings.snapToPixel });
          else store.setSettings({ pixelGrid: !store.view.settings.pixelGrid });
          return;
        }
        if ((key === "?" || key === "/") && event.shiftKey)
          return run(() => store.set({ hotkeys: !store.view.hotkeys }));
        if ((lower === "k" || key === "/") && !event.shiftKey && !event.altKey)
          return run(() => store.set({ commandPalette: !store.view.commandPalette }));
        // Ctrl . and Ctrl \ show and hide the whole interface; Ctrl Shift \ only the left panel, like Shift .
        if (!event.altKey && !event.shiftKey && (event.code === "Period" || event.code === "Backslash"))
          return run(() => toggleInterface(store));
        if (!event.altKey && event.shiftKey && event.code === "Backslash") return run(() => toggleLeftPanel(store));
        if (lower === "f" && !event.shiftKey && !event.altKey) return run(() => openSearch(store));
        if (lower === "c" && event.shiftKey) {
          handled();
          const [first] = store.view.selection;
          if (first) void withNotice(store, () => copyAsPng(store, first), "Copied as PNG");
          return;
        }
        if (lower === "e" && event.shiftKey) {
          handled();
          const ids = store.view.selection;
          let files = 0;
          void withNotice(
            store,
            async () => {
              for (const id of ids) files += await exportLayer(store, id);
            },
            () => (files === 1 ? "Exported 1 file to Downloads" : `Exported ${files} files to Downloads`),
          );
          return;
        }
        if (readOnly) return;
        // Ctrl Alt: text steps and alignment, copy and paste styles, wrap in frame, resize to fit or fill.
        if (event.altKey) {
          if (event.shiftKey && event.code === "KeyL") return run(() => unlockAll(store));
          if (event.shiftKey && event.code === "KeyR") return run(() => resizeTo(store, "fit"));
          if (event.shiftKey && event.code === "KeyF") return run(() => resizeTo(store, "fill"));
          if (event.shiftKey && event.code === "KeyT" && store.view.selection.length >= 3)
            return run(() => tidyUp(store));
          if (event.code === "Comma") return run(() => stepFontWeight(store, -1));
          if (event.code === "Period") return run(() => stepFontWeight(store, 1));
          if (event.code === "KeyL") return run(() => setTextAlign(store, "left"));
          if (event.code === "KeyT") return run(() => setTextAlign(store, "center"));
          if (event.code === "KeyR") return run(() => setTextAlign(store, "right"));
          if (event.code === "KeyJ") return run(() => setTextAlign(store, "justify"));
          if (event.code === "KeyC") return run(() => void (copyStyles(store) && store.notify?.("Copied styles")));
          if (event.code === "KeyV") return run(() => void pasteStyles(store));
          if (event.code === "KeyG") return run(() => frameSelection(store));
          if (event.code === "KeyM" && !event.shiftKey) return run(() => maskSelection(store));
          if (event.code === "KeyK") return run(() => createComponentFromSelection(store));
          if (event.code === "KeyB") return run(() => detachSelection(store));
          // Boolean operations, Figma's keys with Ctrl (none of them clashes with another command).
          const op = BOOLEAN_KEYS[event.code];
          if (op && !event.shiftKey) return run(() => void booleanSelection(store, op));
          // Ctrl Alt ] and [: to the front and to the back (alternate keys).
          if (event.code === "BracketRight") return run(() => reorder(store, "front"));
          if (event.code === "BracketLeft") return run(() => reorder(store, "back"));
          return;
        }
        // Ctrl Shift 8 and 7: bulleted and numbered lists, Figma's keys.
        if (event.shiftKey && event.code === "Digit8") return run(() => toggleList(store, "bullet"));
        if (event.shiftKey && event.code === "Digit7") return run(() => toggleList(store, "ordered"));
        if (event.shiftKey && event.code === "Comma") return run(() => stepFontSize(store, -1));
        if (event.shiftKey && event.code === "Period") return run(() => stepFontSize(store, 1));
        if (lower === "b" && !event.shiftKey) return run(() => toggleBold(store));
        if (lower === "i" && !event.shiftKey) return run(() => toggleItalic(store));
        if (lower === "u" && !event.shiftKey) return run(() => toggleUnderline(store));
        // Ctrl Shift ] and [ (the Windows keys): to the front and to the back.
        if (event.shiftKey && event.code === "BracketRight") return run(() => reorder(store, "front"));
        if (event.shiftKey && event.code === "BracketLeft") return run(() => reorder(store, "back"));
        if (key.startsWith("Arrow")) {
          const step = event.shiftKey ? store.view.settings.nudgeLarge : store.view.settings.nudgeSmall;
          return run(() =>
            resizeBy(
              store,
              key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0,
              key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0,
            ),
          );
        }
        if (lower === "k" && event.shiftKey) return run(() => window.dispatchEvent(new Event(PLACE_IMAGE)));
        // Ctrl Shift V: paste on top. The browser still fires its paste event (so the clipboard is read without
        // asking), which picks up the mode; if none comes, the clipboard is read directly.
        if (lower === "v" && event.shiftKey) {
          pendingPaste = { mode: "over", at: Date.now() };
          const token = pendingPaste;
          setTimeout(() => {
            if (pendingPaste !== token) return;
            pendingPaste = null;
            void pasteFromClipboard(store, "over");
          }, 250);
          return;
        }
        if (lower === "d" && !event.shiftKey) return run(() => duplicateSelection(store));
        // Ctrl E: flatten (Figma's key); Ctrl Shift O: outline text and strokes (Figma's outline stroke).
        if (lower === "e" && !event.shiftKey) return run(() => void flattenSelection(store));
        if (lower === "o" && event.shiftKey) return run(() => void outlineSelection(store));
        if (lower === "g" && event.shiftKey) return run(() => unwrapFrame(store));
        // A plain Ctrl G is deliberately blocked (there are no groups, only frames): it is swallowed so the
        // browser's find next never fires, and wrapping lives on Ctrl Alt G.
        if (lower === "g") return handled();
        if (lower === "h" && event.shiftKey) return run(() => toggleHidden(store));
        if (lower === "l" && event.shiftKey) return run(() => toggleLocked(store));
        if (key === "]") return run(() => reorder(store, "forward"));
        if (key === "[") return run(() => reorder(store, "backward"));
        if (key === "Backspace" && store.view.selection.length) return run(() => unwrapFrame(store));
        return;
      }

      // ---- With Alt ----
      if (event.altKey) {
        if (event.code === "Digit1") return run(() => store.set({ leftTab: "design" }));
        if (event.code === "Digit2") return run(() => store.set({ leftTab: "theme" }));
        if (event.code === "Digit3") return run(() => store.set({ leftTab: "assets" }));
        if (event.code === "KeyA" && event.shiftKey && !readOnly) return run(() => setFlex(store, false));
        if (event.code === "KeyT" && !event.shiftKey && store.view.selection.length)
          return run(() => void withNotice(store, () => copyAsTailwind(store), "Copied as Tailwind"));
        if (event.code === "KeyR" && !event.shiftKey && store.view.selection.length)
          return run(() => void withNotice(store, () => copyAsReact(store), "Copied as React CSS"));
        if (event.code === "KeyL" && !event.shiftKey) return run(() => collapseLayers(store));
        if (readOnly) return;
        // Align and distribute (the Windows keys), clip content, letter spacing and line height.
        if (!event.shiftKey) {
          const edges: Record<string, AlignEdge> = {
            KeyW: "top",
            KeyS: "bottom",
            KeyA: "left",
            KeyD: "right",
            KeyV: "vcenter",
            KeyH: "hcenter",
          };
          const edge = edges[event.code];
          if (edge) return run(() => align(store, edge));
          if (event.code === "KeyC") return run(() => toggleClip(store));
          if (event.code === "Comma") return run(() => stepLetterSpacing(store, -1));
          if (event.code === "Period") return run(() => stepLetterSpacing(store, 1));
        } else {
          if (event.code === "KeyW") return run(() => align(store, "vcenter"));
          if (event.code === "KeyS") return run(() => align(store, "hcenter"));
          if (event.code === "KeyH") return run(() => distribute(store, "x"));
          if (event.code === "KeyV") return run(() => distribute(store, "y"));
          if (event.code === "Comma") return run(() => stepLineHeight(store, -1));
          if (event.code === "Period") return run(() => stepLineHeight(store, 1));
        }
        return;
      }

      // ---- Shift combinations ----
      if (event.shiftKey) {
        // Shift Esc: deselect everything, wherever the selection is (Esc alone climbs to the parent).
        if (key === "Escape") return run(() => store.select([]));
        if (event.code === "Digit0") return run(() => zoomTo100(store));
        if (event.code === "Digit1") return run(() => zoomToFit(store));
        if (event.code === "Digit2") return run(() => zoomToSelection(store));
        if (key === "Enter") return run(() => selectParent(store));
        if (lower === "n") return run(() => goToArtboard(store, -1));
        if (lower === "a" && !readOnly) return run(() => setFlex(store, true));
        if (lower === "g") return run(() => store.setSettings({ layoutGuides: !store.view.settings.layoutGuides }));
        if (lower === "r") return run(() => store.setSettings({ rulers: !store.view.settings.rulers }));
        if (lower === "f" && !readOnly) return run(() => frameSelection(store));
        if (lower === "h" && !readOnly) return run(() => flipSelection(store, "x"));
        if (lower === "v" && !readOnly) return run(() => flipSelection(store, "y"));
        if (lower === "x" && !readOnly) return run(() => swapFillAndStroke(store));
        if (key === "Tab") return run(() => cycleSibling(store, -1));
        if (lower === "m") return run(() => store.setSettings({ cursors: !store.view.settings.cursors }));
        if (event.code === "Quote") return run(() => store.setSettings({ pixelGrid: !store.view.settings.pixelGrid }));
        if (event.code === "Period" || event.code === "Backslash") return run(() => toggleLeftPanel(store));
        if (lower === "c") return run(() => store.setSettings({ comments: !store.view.settings.comments }));
      }

      if (key.startsWith("Arrow")) {
        handled();
        // Nudge settings: 1 and 8 by default (8 is a multiple of the 4 px grid).
        const step = event.shiftKey ? store.view.settings.nudgeLarge : store.view.settings.nudgeSmall;
        const dx = key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0;
        const dy = key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0;
        if (!store.view.selection.length) panBy(store, -dx * 10, -dy * 10);
        else if (!readOnly) nudge(store, dx, dy);
        return;
      }
      if (event.shiftKey) return;

      switch (key) {
        case "Escape":
          handled();
          if (interactions.gesture) interactions.cancel();
          else if (store.view.tool !== "move") store.set({ tool: "move" });
          // Then the side panels that stand in for the inspector (version history, comments) and search, before
          // the selection: Esc peels off what was opened last. Popovers, dialogs, a version preview, a comment
          // card and following someone take their Esc first, in their own handlers.
          else if (collab && collab.view.panel !== "inspector") collab.set({ panel: "inspector" });
          else if (store.view.search !== null) store.set({ search: null });
          else selectParent(store);
          return;
        case "Enter":
          handled();
          enter(store, interactions);
          return;
        case "Tab":
          handled();
          cycleSibling(store, 1);
          return;
        case "\\":
          handled();
          selectParent(store);
          return;
        case "Delete":
        case "Backspace":
          handled();
          if (!readOnly) deleteSelection(store);
          return;
        case "PageDown":
          handled();
          goToPage(store, 1);
          return;
        case "PageUp":
          handled();
          goToPage(store, -1);
          return;
        case "=":
        case "+":
          handled();
          zoomStep(store, 1);
          return;
        case "-":
          handled();
          zoomStep(store, -1);
          return;
        case "]":
          if (!readOnly) reorder(store, "front");
          return;
        case "[":
          if (!readOnly) reorder(store, "back");
          return;
      }

      if (/^[0-9]$/.test(key)) {
        if (store.view.settings.numberKeysZoom) {
          if (key === "0") zoomTo100(store);
          else if (key === "1") zoomToFit(store);
          else if (key === "2") zoomToSelection(store);
          return;
        }
        if (!readOnly) opacityKey(store, key);
        return;
      }

      // Z held: the zoom tool, until it is let go (a spring-loaded zoom).
      if (lower === "z") {
        handled();
        if (!event.repeat) holdZoom("z");
        return;
      }
      if (lower === "i") {
        handled();
        void eyedropper(store)
          .then((message) => message && store.notify?.(message))
          .catch((error: unknown) => store.onError?.(error));
        return;
      }

      // S: the Shaders picker.
      if (lower === "s" && !readOnly) {
        handled();
        window.dispatchEvent(new Event(OPEN_SHADERS));
        return;
      }
      const tools: Record<string, typeof store.view.tool> = {
        v: "move",
        h: "hand",
        f: "frame",
        a: "frame",
        r: "rectangle",
        t: "text",
        c: "comment",
        y: "comment",
        p: "pen",
        k: "scale",
        // M: the move tool, which inside path editing moves points.
        m: "move",
      };
      const tool = tools[lower];
      if (tool && (!readOnly || tool === "move" || tool === "hand" || tool === "comment")) {
        handled();
        store.set({ tool, editingText: null });
        // Placing a comment shows comments, so the new one is visible.
        if (tool === "comment") store.setSettings({ comments: true });
        return;
      }
      if (lower === "n") {
        handled();
        goToArtboard(store, 1);
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === " ") store.set({ panning: false });
      if (event.key === "Alt") store.set({ measuring: false });
      if (zoomHeld === "z" && event.key.toLowerCase() === "z") releaseZoom();
      if (zoomHeld === "space" && (event.key === " " || event.key === "Control")) releaseZoom();
    };
    const onBlur = () => {
      store.set({ panning: false, measuring: false });
      // A key let go in another window never comes back as a keyup.
      if (zoomHeld) releaseZoom();
    };

    const onCopy = (event: ClipboardEvent) => {
      if (isTyping(event.target) || !event.clipboardData) return;
      if (copySelection(store, event.clipboardData)) event.preventDefault();
    };
    const onCut = (event: ClipboardEvent) => {
      if (isTyping(event.target) || !event.clipboardData) return;
      if (copySelection(store, event.clipboardData, true)) event.preventDefault();
    };
    const onPaste = (event: ClipboardEvent) => {
      if (isTyping(event.target) || !event.clipboardData) return;
      event.preventDefault();
      const mode = pendingPaste && Date.now() - pendingPaste.at < 1000 ? pendingPaste.mode : "normal";
      pendingPaste = null;
      void pasteFrom(store, event.clipboardData, mode).catch((error: unknown) => store.onError?.(error));
    };

    // Images and Rive files dropped from the desktop land where they are dropped.
    const onDragOver = (event: DragEvent) => {
      const types = event.dataTransfer?.types ?? [];
      if ((types.includes("Files") || types.includes(COMPONENT_DRAG)) && !store.view.readOnly) event.preventDefault();
      // Alt while dragging from Assets inserts plain layers: say so with the copy cursor.
      if (types.includes(COMPONENT_DRAG) && event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const onDrop = (event: DragEvent) => {
      // A component from the Assets tab: an instance where it lands, or its layers with Alt.
      const ref = event.dataTransfer?.getData(COMPONENT_DRAG);
      if (ref) {
        if (store.view.readOnly || !(event.target as Element | null)?.closest?.("[data-canvas]")) return;
        event.preventDefault();
        placeComponent(store, ref, event.clientX, event.clientY, event.altKey);
        return;
      }
      const files = Array.from(event.dataTransfer?.files ?? []).filter(
        (file) => file.type.startsWith("image/") || /\.svg$/i.test(file.name) || isRiveFile(file),
      );
      if (!files.length || store.view.readOnly) return;
      if (!(event.target as Element | null)?.closest?.("[data-canvas]")) return;
      event.preventDefault();
      void (async () => {
        const at = { clientX: event.clientX, clientY: event.clientY };
        for (const file of files) {
          if (isRiveFile(file)) await placeRive(store, file, at);
          else await placeImage(store, file, at);
        }
      })().catch((error: unknown) => store.onError?.(error));
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      modality.stop();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, [store, interactions, collab]);
}

/** Runs a copy or export, then confirms it, or shows what went wrong. */
export async function withNotice(store: EditorStore, work: () => Promise<void>, message: string | (() => string)) {
  try {
    await work();
    store.notify?.(typeof message === "string" ? message : message());
  } catch (error) {
    store.onError?.(new Error(describeError(error)));
  }
}

/** Enter (and Ctrl Enter): into a selected SVG's paths, into a text, or down to the children. */
function enter(store: EditorStore, interactions: Interactions) {
  const [first] = store.view.selection;
  if (store.node(first)?.type === "svg" && first && interactions.paths.enterEdit(first)) return;
  selectChildren(store);
}

function cycleSibling(store: EditorStore, delta: 1 | -1) {
  const [first] = store.view.selection;
  const node = store.node(first);
  if (!node) {
    const [top] = store.childIds(null);
    if (top) store.select([top]);
    return;
  }
  const siblings = store.childIds(node.parentId, node.pageId).filter((id) => !store.node(id)?.hidden);
  const at = siblings.indexOf(node.id);
  const next = siblings[(at + delta + siblings.length) % siblings.length];
  if (next) store.select([next]);
}
