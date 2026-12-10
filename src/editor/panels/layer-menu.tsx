import { Menu } from "@base-ui/react/menu";
import { BOOLEAN_NAMES, BOOLEAN_OPS } from "@straye/doc";
import { cn } from "@straye/ui";
import type { ReactNode } from "react";
import {
  deleteSelection,
  duplicateSelection,
  reorder,
  selectAll,
  setFlex,
  toggleHidden,
  toggleLocked,
  unwrapFrame,
  zoomToFit,
  zoomToSelection,
} from "../actions";
import { copyToClipboard, pasteFromClipboard } from "../clipboard";
import {
  combineSelectionAsVariants,
  createComponentFromSelection,
  detachSelection,
  goToMain,
  resetSelection,
  selectMatchingLayers,
  toggleSlots,
} from "../component-actions";
import { ChevronRight } from "../icons";
import { moveNodesToPage } from "../pages";
import { type EditorStore, useEditor, useView } from "../store";
import { booleanSelection, canBoolean, canFlatten, flattenSelection, outlineSelection } from "../tools/booleans";
import { flipSelection, frameSelection, swapFillAndStroke } from "../tools/commands";
import { canMaskSelection, clearMask, hasMask, maskSelection } from "../tools/masks";
import { canSplitSvg, splitSvgSelection } from "../tools/path-tools";
import { BOOLEAN_KEYS } from "./boolean-section";
import {
  copyAsHtml,
  copyAsPng,
  copyAsReact,
  copyAsSvg,
  copyAsTailwind,
  describeError,
  exportLayer,
} from "./export-section";

// The right-click menu on the canvas and the layers panel: the layer actions with their shortcuts, and "Select
// layer" listing every layer under the pointer (Ctrl right-click shows only that list). It opens at the pointer,
// anchored to a virtual point, so the canvas keeps its own pointer handling.

/** Every layer under a client point, top-most first, on the current page. */
export function layersAt(store: EditorStore, clientX: number, clientY: number): string[] {
  const out: string[] = [];
  for (const element of document.elementsFromPoint(clientX, clientY)) {
    const id = element.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId;
    const node = store.node(id);
    if (!id || !node || node.pageId !== store.view.pageId || out.includes(id)) continue;
    if (store.isLocked(id) || node.hidden) continue;
    out.push(id);
  }
  return out;
}

/** Opens the menu for a right-click on the canvas: what was clicked is selected first, unless already selected. */
export function openCanvasMenu(store: EditorStore, event: React.MouseEvent, target: string | null) {
  const under = layersAt(store, event.clientX, event.clientY);
  const layersOnly = (event.ctrlKey || event.metaKey) && under.length > 0;
  if (!layersOnly) {
    const selection = store.view.selection;
    const inside = target && selection.some((id) => id === target || store.ancestors(target).includes(id));
    if (!target) store.select([]);
    else if (!inside) store.select([target]);
  }
  store.set({ contextMenu: { x: event.clientX, y: event.clientY, under, layersOnly }, hover: null });
}

const itemClass =
  "flex h-7 cursor-default items-center gap-3 rounded-[8px] pr-2 pl-2.5 text-[12.5px] leading-4 text-text outline-none select-none data-[disabled]:opacity-40 data-[highlighted]:bg-tray";
const popupClass =
  "min-w-[220px] max-h-[var(--available-height)] overflow-y-auto rounded-[14px] bg-card p-[5px] shadow-popup outline-none";

function Item({
  children,
  shortcut,
  onClick,
  disabled,
  danger,
}: {
  children: ReactNode;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <Menu.Item
      disabled={disabled}
      onClick={onClick}
      className={cn(itemClass, danger && "text-danger-text data-[highlighted]:bg-danger-bg")}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {shortcut && <span className="shrink-0 font-mono text-[11px] leading-4 text-text-fade">{shortcut}</span>}
    </Menu.Item>
  );
}

function Separator() {
  return (
    <div className="px-2 py-1">
      <div className="h-px bg-border" />
    </div>
  );
}

function Submenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Menu.SubmenuRoot>
      <Menu.SubmenuTrigger className={itemClass}>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-text-2">
          <ChevronRight />
        </span>
      </Menu.SubmenuTrigger>
      <Menu.Portal>
        <Menu.Positioner side="right" align="start" sideOffset={4} className="z-50 outline-none">
          <Menu.Popup className={popupClass}>{children}</Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.SubmenuRoot>
  );
}

/** The image a layer is filled with, if any: the first url() in its background. */
function imageOf(store: EditorStore, id: string | undefined): string | null {
  const background = store.node(id)?.styles.backgroundImage ?? "";
  return /url\(["']?(.*?)["']?\)/.exec(background)?.[1] ?? null;
}

export function LayerContextMenu() {
  const store = useEditor();
  const menu = useView((view) => view.contextMenu);
  const selection = useView((view) => view.selection);
  const readOnly = useView((view) => view.readOnly);
  const close = () => store.set({ contextMenu: null });
  const run = (work: () => void | Promise<void>, notice?: string | (() => string)) => {
    close();
    void (async () => {
      try {
        await work();
        if (notice) store.notify?.(typeof notice === "string" ? notice : notice());
      } catch (error) {
        store.onError?.(new Error(describeError(error)));
      }
    })();
  };
  if (!menu) return null;

  const nodes = selection.map((id) => store.node(id)).filter((node) => !!node);
  const any = nodes.length > 0;
  const first = nodes[0];
  // One page (a top-level frame) copies as a page too, with its head (seo/copy.ts).
  const page = nodes.length === 1 && first?.parentId === null && first.type === "frame";
  const frames = nodes.filter((node) => node?.type === "frame" && !node.instance && !node.source);
  const instances = nodes.filter((node) => node?.instance);
  const mains = nodes.filter((node) => node?.component);
  // Frames inside a main can be slots (instances put their own layers there).
  const slotCandidates = nodes.filter(
    (node): node is NonNullable<typeof node> =>
      !!node &&
      node.type === "frame" &&
      !node.source &&
      !node.instance &&
      !node.component &&
      !node.componentSet &&
      store.ancestors(node.id).some((id) => store.node(id)?.component),
  );
  // Layers stored on this page (not drawn from an instance's main) can move to another page.
  const stored = nodes.filter((node) => !node?.source).map((node) => node?.id as string);
  const otherPages = store.pages().filter((candidate) => candidate.id !== store.view.pageId);
  // The selected artboard is already the file's cover.
  const cover = page && store.pages().some((each) => each.id === store.view.pageId && each.cover === first?.id);
  const hidden = any && nodes.every((node) => node?.hidden);
  const locked = any && nodes.every((node) => node?.locked);
  const image = nodes.length === 1 ? imageOf(store, first?.id) : null;
  const anchor = {
    getBoundingClientRect: () => DOMRect.fromRect({ x: menu.x, y: menu.y, width: 0, height: 0 }),
  };

  const layers = (
    <>
      {menu.under.map((id) => {
        const node = store.node(id);
        if (!node) return null;
        const depth = store.ancestors(id).length;
        return (
          <Item key={id} onClick={() => run(() => store.select([id]))}>
            <span
              className={cn(selection.includes(id) && "font-semibold text-accent-text")}
              style={{ paddingLeft: depth * 10 }}
            >
              {node.name}
            </span>
          </Item>
        );
      })}
    </>
  );

  return (
    <Menu.Root
      open
      onOpenChange={(open, details) => {
        // With no trigger of its own, the menu hears its own submenu opening as a sibling menu; it stays open.
        if (!open && details.reason !== "sibling-open") close();
      }}
    >
      <Menu.Portal>
        <Menu.Positioner
          anchor={anchor}
          side="bottom"
          align="start"
          sideOffset={2}
          collisionPadding={8}
          className="z-50 outline-none"
        >
          <Menu.Popup className={popupClass} aria-label={menu.layersOnly ? "Select layer" : "Layer actions"}>
            {menu.layersOnly ? (
              layers
            ) : (
              <>
                {any && (
                  <>
                    <Item shortcut="Ctrl C" onClick={() => run(() => copyToClipboard(store))}>
                      Copy
                    </Item>
                    {!readOnly && (
                      <Item shortcut="Ctrl X" onClick={() => run(() => copyToClipboard(store, true))}>
                        Cut
                      </Item>
                    )}
                  </>
                )}
                {!readOnly && (
                  <>
                    <Item shortcut="Ctrl V" onClick={() => run(() => pasteFromClipboard(store, "normal"))}>
                      Paste
                    </Item>
                    {any && (
                      <>
                        <Item shortcut="Ctrl Shift V" onClick={() => run(() => pasteFromClipboard(store, "over"))}>
                          Paste on top
                        </Item>
                        <Item onClick={() => run(() => pasteFromClipboard(store, "replace"))}>Paste to replace</Item>
                        <Item shortcut="Ctrl D" onClick={() => run(() => duplicateSelection(store))}>
                          Duplicate
                        </Item>
                        <Item shortcut="Delete" danger onClick={() => run(() => deleteSelection(store))}>
                          Delete
                        </Item>
                        {/* A paged file moves layers between its pages' rooms (pages.ts). */}
                        {store.shell && otherPages.length > 0 && stored.length > 0 && (
                          <Submenu label="Move to page">
                            {otherPages.map((target) => (
                              <Item
                                key={target.id}
                                onClick={() => run(() => moveNodesToPage(store, stored, target.id))}
                              >
                                {target.name}
                              </Item>
                            ))}
                          </Submenu>
                        )}
                        {/* An artboard can be the file's cover on the dashboard (thumbnails.ts thumbnailIds). */}
                        {page && first && (
                          <Item
                            onClick={() =>
                              run(
                                () =>
                                  void store.edit((doc) => doc.setCover(store.view.pageId, cover ? null : first.id)),
                                cover ? "The file's card shows the first page again" : "Set as the file's thumbnail",
                              )
                            }
                          >
                            {cover ? "Remove as thumbnail" : "Set as thumbnail"}
                          </Item>
                        )}
                      </>
                    )}
                  </>
                )}
                {any && first && (
                  <>
                    <Separator />
                    <Submenu label="Copy as">
                      <Item
                        shortcut="Ctrl Shift C"
                        onClick={() => run(() => copyAsPng(store, first.id), "Copied as PNG")}
                      >
                        PNG
                      </Item>
                      <Item onClick={() => run(() => copyAsSvg(store, first.id), "Copied as SVG")}>SVG</Item>
                      <Item shortcut="Alt T" onClick={() => run(() => copyAsTailwind(store), "Copied as Tailwind")}>
                        Tailwind
                      </Item>
                      <Item shortcut="Alt R" onClick={() => run(() => copyAsReact(store), "Copied as React CSS")}>
                        React CSS
                      </Item>
                      {page && (
                        <>
                          <Item onClick={() => run(() => copyAsReact(store, "next"), "Copied as a Next.js page")}>
                            Next.js page
                          </Item>
                          <Item
                            onClick={() =>
                              run(() => copyAsReact(store, "tanstack"), "Copied as a TanStack Start route")
                            }
                          >
                            TanStack Start route
                          </Item>
                          <Item onClick={() => run(() => copyAsHtml(store, [first.id]), "Copied as an HTML page")}>
                            HTML page
                          </Item>
                        </>
                      )}
                    </Submenu>
                    <Item
                      shortcut="Ctrl Shift E"
                      onClick={() => {
                        let files = 0;
                        run(
                          async () => {
                            for (const id of selection) files += await exportLayer(store, id);
                          },
                          () => (files === 1 ? "Exported 1 file to Downloads" : `Exported ${files} files to Downloads`),
                        );
                      }}
                    >
                      Export
                    </Item>
                  </>
                )}
                {any && !readOnly && (
                  <>
                    <Separator />
                    <Item shortcut="]" onClick={() => run(() => reorder(store, "front"))}>
                      Bring to front
                    </Item>
                    <Item shortcut="Ctrl ]" onClick={() => run(() => reorder(store, "forward"))}>
                      Bring forward
                    </Item>
                    <Item shortcut="Ctrl [" onClick={() => run(() => reorder(store, "backward"))}>
                      Send backward
                    </Item>
                    <Item shortcut="[" onClick={() => run(() => reorder(store, "back"))}>
                      Send to back
                    </Item>
                    <Separator />
                    <Item shortcut="Shift F" onClick={() => run(() => void frameSelection(store))}>
                      Frame selection
                    </Item>
                    {canMaskSelection(store) && (
                      <Item shortcut="Ctrl Alt M" onClick={() => run(() => void maskSelection(store))}>
                        Use as mask
                      </Item>
                    )}
                    {hasMask(nodes) && <Item onClick={() => run(() => clearMask(store))}>Remove mask</Item>}
                    {frames.length > 0 && (
                      <Item shortcut="Ctrl Shift G" onClick={() => run(() => unwrapFrame(store))}>
                        Unwrap frame
                      </Item>
                    )}
                    {canBoolean(store) && (
                      <Submenu label="Boolean">
                        {BOOLEAN_OPS.map((op) => (
                          <Item
                            key={op}
                            shortcut={BOOLEAN_KEYS[op]}
                            onClick={() => run(() => booleanSelection(store, op))}
                          >
                            {BOOLEAN_NAMES[op]}
                          </Item>
                        ))}
                      </Submenu>
                    )}
                    {nodes.some((node) => node?.boolean) && (
                      <Item shortcut="Ctrl Shift G" onClick={() => run(() => unwrapFrame(store))}>
                        Release boolean
                      </Item>
                    )}
                    {canFlatten(store) && (
                      <Item shortcut="Ctrl E" onClick={() => run(() => flattenSelection(store))}>
                        Flatten
                      </Item>
                    )}
                    {nodes.some((node) => node?.type === "text" || (node?.type === "svg" && !node.boolean)) && (
                      <Item shortcut="Ctrl Shift O" onClick={() => run(() => outlineSelection(store))}>
                        {nodes.every((node) => node?.type === "text") ? "Outline text" : "Outline stroke"}
                      </Item>
                    )}
                    {canSplitSvg(store) && (
                      <Item
                        onClick={() =>
                          run(() => {
                            splitSvgSelection(store);
                          })
                        }
                      >
                        Split into paths
                      </Item>
                    )}
                    {frames.length > 0 &&
                      (frames.every((node) => node?.styles.display === "flex") ? (
                        <Item shortcut="Alt Shift A" onClick={() => run(() => setFlex(store, false))}>
                          Remove flex
                        </Item>
                      ) : (
                        <Item shortcut="Shift A" onClick={() => run(() => setFlex(store, true))}>
                          Add flex layout
                        </Item>
                      ))}
                    <Item shortcut="Shift X" onClick={() => run(() => swapFillAndStroke(store))}>
                      Swap fill and stroke
                    </Item>
                    <Item shortcut="Shift H" onClick={() => run(() => flipSelection(store, "x"))}>
                      Flip horizontal
                    </Item>
                    <Item shortcut="Shift V" onClick={() => run(() => flipSelection(store, "y"))}>
                      Flip vertical
                    </Item>
                    <Separator />
                    {instances.length > 0 ? (
                      <>
                        <Item onClick={() => run(() => goToMain(store, instances[0]?.id ?? ""))}>
                          Go to main component
                        </Item>
                        <Item onClick={() => run(() => resetSelection(store))}>Reset all changes</Item>
                        <Item shortcut="Ctrl Alt B" onClick={() => run(() => detachSelection(store))}>
                          Detach instance
                        </Item>
                      </>
                    ) : mains.length > 1 && mains.length === nodes.length ? (
                      <Item onClick={() => run(() => combineSelectionAsVariants(store))}>Combine as variants</Item>
                    ) : (
                      !nodes.some((node) => node?.component || node?.source) && (
                        <Item shortcut="Ctrl Alt K" onClick={() => run(() => createComponentFromSelection(store))}>
                          Create component
                        </Item>
                      )
                    )}
                    {slotCandidates.length > 0 && slotCandidates.length === nodes.length && (
                      <Item
                        onClick={() =>
                          run(() =>
                            toggleSlots(
                              store,
                              slotCandidates.map((node) => node.id),
                            ),
                          )
                        }
                      >
                        {slotCandidates.every((node) => node.slot) ? "Make a plain frame" : "Make slot"}
                      </Item>
                    )}
                    {(mains.length > 0 || instances.length > 0 || nodes.some((node) => node?.source)) && (
                      <Item onClick={() => run(() => selectMatchingLayers(store))}>Select matching layers</Item>
                    )}
                    <Separator />
                    <Item shortcut="Ctrl Shift H" onClick={() => run(() => toggleHidden(store))}>
                      {hidden ? "Show" : "Hide"}
                    </Item>
                    <Item shortcut="Ctrl Shift L" onClick={() => run(() => toggleLocked(store))}>
                      {locked ? "Unlock" : "Lock"}
                    </Item>
                    {first && (
                      <Item
                        onClick={() =>
                          run(() =>
                            store.set({
                              renaming: first.id,
                              leftTab: "design",
                              leftPanel: true,
                              hideUi: false,
                              search: null,
                            }),
                          )
                        }
                      >
                        Rename
                      </Item>
                    )}
                  </>
                )}
                {image && (
                  <>
                    <Separator />
                    <Item onClick={() => run(() => void window.open(image, "_blank", "noopener"))}>
                      Open image in new tab
                    </Item>
                  </>
                )}
                {!any && (
                  <>
                    <Separator />
                    <Item shortcut="Ctrl A" onClick={() => run(() => selectAll(store))}>
                      Select all
                    </Item>
                    <Item shortcut="Shift 1" onClick={() => run(() => zoomToFit(store))}>
                      Zoom to fit
                    </Item>
                  </>
                )}
                {any && (
                  <Item shortcut="Shift 2" onClick={() => run(() => zoomToSelection(store))}>
                    Zoom to selection
                  </Item>
                )}
                {menu.under.length > 1 && (
                  <>
                    <Separator />
                    <Submenu label="Select layer">{layers}</Submenu>
                  </>
                )}
              </>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
