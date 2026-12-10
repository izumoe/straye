import { Menu } from "@base-ui/react/menu";
import { cn, Tooltip } from "@straye/ui";
import { type ReactNode, useEffect, useRef } from "react";
import { placeImage } from "../clipboard";
import { useCollab } from "../collab";
import { CommentIcon } from "../comments/icons";
import { IconsButton } from "../icon-library/panel";
import {
  CheckIcon,
  FrameIcon,
  HandIcon,
  ImageIcon,
  MoveToolIcon,
  PenToolIcon,
  RectangleIcon,
  TextGlyph,
} from "../icons";
import { ShadersButton } from "../shaders/picker";
import { type Tool, type ToolbarPosition, useEditor, useView } from "../store";
import { finishPenDraft } from "../tools/path-tools";
import { editorMenuItemClass, editorPopupClass } from "./controls";

// The floating toolbar (bottom by default; user can dock it to bottom, left, right, or top).

/** Fired by the Place image shortcut. */
export const PLACE_IMAGE = "straye:place-image";

const TOOLS: { tool: Tool; label: string; key: string; icon: ReactNode; edits: boolean }[] = [
  { tool: "move", label: "Move", key: "V", icon: <MoveToolIcon />, edits: false },
  { tool: "hand", label: "Hand", key: "H", icon: <HandIcon />, edits: false },
  { tool: "frame", label: "Frame", key: "F", icon: <FrameIcon />, edits: true },
  { tool: "rectangle", label: "Rectangle", key: "R", icon: <RectangleIcon />, edits: true },
  { tool: "pen", label: "Pen", key: "P", icon: <PenToolIcon />, edits: true },
  { tool: "text", label: "Text", key: "T", icon: <TextGlyph />, edits: true },
  { tool: "comment", label: "Comment", key: "C", icon: <CommentIcon />, edits: false },
];

export const TOOLBAR_POSITIONS: { value: ToolbarPosition; label: string }[] = [
  { value: "bottom", label: "Bottom" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "top", label: "Top" },
];

const POSITION_CLASS: Record<ToolbarPosition, string> = {
  bottom: "bottom-4 left-1/2 -translate-x-1/2 flex-row",
  top: "top-3 left-1/2 -translate-x-1/2 flex-row",
  left: "left-3 top-1/2 -translate-y-1/2 flex-col",
  right: "right-3 top-1/2 -translate-y-1/2 flex-col",
};

const POPOVER_SIDE: Record<ToolbarPosition, "top" | "bottom" | "left" | "right"> = {
  bottom: "top",
  top: "bottom",
  left: "right",
  right: "left",
};

export function ToolRail() {
  const store = useEditor();
  const current = useView((view) => view.tool);
  const readOnly = useView((view) => view.readOnly);
  const position = useView((view) => view.settings.toolbarPosition);
  const fileInput = useRef<HTMLInputElement | null>(null);

  // Ctrl Shift K opens the same picker.
  useEffect(() => {
    const open = () => fileInput.current?.click();
    window.addEventListener(PLACE_IMAGE, open);
    return () => window.removeEventListener(PLACE_IMAGE, open);
  }, []);
  const member = useCollab().member;
  const tools = TOOLS.filter((tool) => (!readOnly || !tool.edits) && (member || tool.tool !== "comment"));
  const horizontal = position === "bottom" || position === "top";
  const side = POPOVER_SIDE[position];
  const dividerClass = horizontal ? "mx-0.5 h-5 w-px bg-border" : "my-0.5 h-px w-5 bg-border";

  return (
    <nav
      aria-label="Tools"
      onPointerDown={(event) => event.stopPropagation()}
      className={cn(
        "pointer-events-auto absolute z-20 flex items-center gap-1 rounded-[14px] bg-card/95 p-1 shadow-bar backdrop-blur-md max-sm:hidden",
        POSITION_CLASS[position],
      )}
    >
      {tools.map((tool, i) => (
        <div key={tool.tool} className={cn("flex items-center gap-1", horizontal ? "flex-row" : "flex-col")}>
          {i === 2 && <span className={dividerClass} />}
          <Tooltip label={tool.label} shortcut={tool.key} side={side}>
            <button
              type="button"
              aria-label={tool.label}
              aria-pressed={current === tool.tool}
              onClick={() => {
                if (store.view.pen && tool.tool !== "pen") finishPenDraft(store, false, { editAfter: false });
                store.set({ tool: tool.tool });
                if (tool.tool === "comment") store.setSettings({ comments: true });
              }}
              className={cn(
                "flex size-8 items-center justify-center rounded-[9px] transition-[background,color,transform] duration-150 ease-[var(--ease-out)] active:scale-[0.93] active:duration-75 motion-reduce:active:scale-100",
                current === tool.tool ? "bg-accent text-white" : "text-text-2 hover:bg-hover hover:text-text",
              )}
            >
              {tool.icon}
            </button>
          </Tooltip>
        </div>
      ))}
      {!readOnly && (
        <>
          <span className={dividerClass} />
          <Tooltip label="Place image" shortcut="Ctrl Shift K" side={side}>
            <button
              type="button"
              aria-label="Place image"
              onClick={() => fileInput.current?.click()}
              className="flex size-8 items-center justify-center rounded-[9px] text-text-2 hover:bg-hover hover:text-text"
            >
              <ImageIcon />
            </button>
          </Tooltip>
          <ShadersButton side={side} />
          <IconsButton side={side} />
          <input
            ref={fileInput}
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml"
            className="hidden"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              void (async () => {
                for (const file of files) await placeImage(store, file);
              })().catch((error: unknown) => store.onError?.(error));
            }}
          />
        </>
      )}
      <span className={dividerClass} />
      <Menu.Root>
        <Tooltip label="Toolbar position" side={side}>
          <Menu.Trigger
            aria-label="Toolbar position"
            className="flex size-8 items-center justify-center rounded-[9px] text-text-2 transition-colors outline-none hover:bg-hover hover:text-text data-[popup-open]:bg-hover data-[popup-open]:text-text"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
              <circle cx="8" cy="3.5" r="1.25" />
              <circle cx="8" cy="8" r="1.25" />
              <circle cx="8" cy="12.5" r="1.25" />
            </svg>
          </Menu.Trigger>
        </Tooltip>
        <Menu.Portal>
          <Menu.Positioner side={side} align="end" sideOffset={8} className="z-50 outline-none">
            <Menu.Popup className={cn(editorPopupClass, "w-[144px]")}>
              {TOOLBAR_POSITIONS.map((entry) => (
                <Menu.Item
                  key={entry.value}
                  onClick={() => store.setSettings({ toolbarPosition: entry.value })}
                  className={cn(editorMenuItemClass, "justify-start gap-1.5")}
                >
                  <span className="flex w-4 shrink-0 justify-center text-accent">
                    {position === entry.value && <CheckIcon size={12} />}
                  </span>
                  <span>{entry.label}</span>
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </nav>
  );
}
