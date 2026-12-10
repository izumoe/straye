import { Popover } from "@base-ui/react/popover";
import { newShaderFill, SHADER_GROUPS, SHADERS, type ShaderDef } from "@straye/doc";
import { Tooltip } from "@straye/ui";
import { useEffect, useMemo, useState } from "react";
import { focusOnMount } from "../panels/controls";
import { type EditorStore, useEditor, useView } from "../store";
import { useShaderLibrary } from "./library";
import { ShaderPreview } from "./shader-editor";

// The Shaders picker (09 Shaders, "Shaders picker"; the S key): every shader by group with a still
// preview. Clicking one fills the selected frames and rectangles with it, or, with nothing selected, places a new
// rectangle filled with it in the middle of the view.

/** Fired by the S shortcut. */
export const OPEN_SHADERS = "straye:open-shaders";

const PLACED = { width: 640, height: 400 };

export function applyShader(store: EditorStore, def: ShaderDef) {
  const fill = newShaderFill(def.id);
  const targets = store.view.selection.filter((id) => {
    const type = store.node(id)?.type;
    return type === "frame" || type === "rectangle";
  });
  if (targets.length) {
    // A picked shader goes on top of the fills, a video fill's included.
    const withVideo = targets.filter((id) => store.node(id)?.video);
    const rest = targets.filter((id) => !store.node(id)?.video);
    store.edit((doc) => {
      if (rest.length) doc.setShader(rest, fill);
      if (withVideo.length) doc.setShader(withVideo, { ...fill, overVideo: true });
    });
    return;
  }
  const box = store.viewport?.getBoundingClientRect();
  const centre = box ? store.toWorld(box.left + box.width / 2, box.top + box.height / 2) : { x: 0, y: 0 };
  const id = store.edit((doc) =>
    doc.createNode(
      {
        type: "rectangle",
        name: def.label,
        shader: fill,
        styles: {
          width: PLACED.width,
          height: PLACED.height,
          left: Math.round(centre.x - PLACED.width / 2),
          top: Math.round(centre.y - PLACED.height / 2),
        },
      },
      { parentId: null, pageId: store.view.pageId },
    ),
  );
  if (id) store.select([id]);
}

function Tile({ def, onPick }: { def: ShaderDef; onPick: () => void }) {
  // Previews hold still: dozens of them moving at once would spend the GPU on the menu, not the canvas.
  const still = useMemo(() => {
    const fill = newShaderFill(def.id);
    fill.params.speed = 0;
    return fill;
  }, [def.id]);
  return (
    <button
      type="button"
      onClick={onPick}
      title={def.description}
      className="group flex min-w-0 flex-col gap-[5px] rounded-[10px] text-left outline-none"
    >
      <ShaderPreview
        fill={still}
        className="h-[72px] group-hover:shadow-[0_0_0_1.5px_var(--color-accent),0_0_0_4px_var(--color-accent-tint)] group-focus-visible:shadow-[0_0_0_1.5px_var(--color-accent),0_0_0_4px_var(--color-accent-tint)]"
      />
      <span className="truncate text-xs leading-4 text-text">{def.label}</span>
    </button>
  );
}

/** A blob with a soft highlight: the shaders mark. */
function ShaderIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.8" />
      <path d="M7.5 10.5c1.5-3 5.5-4 8-2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="14.5" cy="14.5" r="2" fill="currentColor" />
    </svg>
  );
}

export function ShadersButton({ side = "right" }: { side?: "top" | "right" | "bottom" | "left" } = {}) {
  const store = useEditor();
  const readOnly = useView((view) => view.readOnly);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // The list is the library's: asked for when the picker opens, listed once it is here.
  useShaderLibrary(open);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_SHADERS, show);
    return () => window.removeEventListener(OPEN_SHADERS, show);
  }, []);
  if (readOnly) return null;
  const q = query.trim().toLowerCase();
  const shown = SHADERS.filter(
    (def) => !q || def.label.toLowerCase().includes(q) || def.description.toLowerCase().includes(q),
  );
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <Tooltip label="Shaders" shortcut="S" side={side}>
        <Popover.Trigger
          aria-label="Shaders"
          className="flex size-8 items-center justify-center rounded-[9px] text-text-2 hover:bg-hover hover:text-text data-[popup-open]:bg-accent data-[popup-open]:text-white"
        >
          <ShaderIcon />
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner side={side} align="start" sideOffset={10} collisionPadding={12} className="z-50">
          <Popover.Popup className="flex max-h-[min(640px,calc(100vh-24px))] w-[396px] flex-col gap-2.5 overflow-y-auto overscroll-contain rounded-[14px] bg-card p-2.5 shadow-popup outline-none">
            <input
              ref={focusOnMount}
              aria-label="Search shaders"
              placeholder="Search shaders"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-7 shrink-0 rounded-[8px] bg-field px-2.5 text-xs leading-4 text-text outline-none placeholder:text-text-fade"
            />
            {SHADER_GROUPS.map((group) => {
              const defs = shown.filter((def) => def.group === group.id);
              if (!defs.length) return null;
              return (
                <div key={group.id} className="flex shrink-0 flex-col gap-2">
                  <div className="flex justify-between px-0.5">
                    <span className="text-xs leading-4 text-text-2">{group.label}</span>
                    {group.id === "gradients" && (
                      <span className="text-xs leading-4 text-text-fade">Click to fill the selection</span>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {defs.map((def) => (
                      <Tile
                        key={def.id}
                        def={def}
                        onPick={() => {
                          applyShader(store, def);
                          setOpen(false);
                        }}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
            {!shown.length && <p className="px-0.5 text-xs leading-4 text-text-fade">No shader by that name.</p>}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
