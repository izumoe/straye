import {
  Avatar,
  ContextMenu,
  ContextMenuPopup,
  ContextMenuTrigger,
  cn,
  focusRing,
  Menu,
  MenuPopup,
  MenuTrigger,
  Tooltip,
} from "@straye/ui";
import { Link, useRouter } from "@tanstack/react-router";
import {
  createContext,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AgentMark } from "~/components/agent-mark";
import { cancelWarm } from "~/editor/room-pass";
import { edited, plural, relativeTime } from "~/lib/format";
import { THUMBNAIL_BOX } from "~/lib/page-thumbnail";
import { portraitFor } from "~/lib/people";
import { MARKS, markPaintOnce } from "~/lib/perf";
import { CheckIcon, DotsIcon, FolderTileIcon, PenIcon } from "../icons";
import type { FileView, FolderView } from "./file-actions";
import { useFileDrag, useFolderDrag, useProjectDrop } from "./file-drag";
import { FileMenuItems } from "./file-menu";
import { isPending } from "./optimistic";
import { ProjectIcon } from "./project-icon";

type Pick = (file: FileView, event: MouseEvent) => void;

/**
 * What a card or row does before the click lands: hovering starts loading the editor (its code and the route check),
 * so the click that follows opens the file at once, and a middle click opens it in a new tab.
 */
function useOpenIntent(file: FileView) {
  const router = useRouter({ warn: false });
  return {
    preloadEditor: () => {
      if (isPending(file._id)) return;
      void router?.preloadRoute({ to: "/file/$fileId", params: { fileId: file._id } }).catch(() => {});
    },
    /** The pointer moved on before resting: the file's docs aren't fetched after all (room-pass.ts scheduleWarm). */
    leave: () => cancelWarm(file._id),
    openInNewTab: (event: MouseEvent) => {
      if (event.button !== 1) return;
      event.preventDefault();
      window.open(`/file/${file._id}`, "_blank", "noopener");
    },
  };
}

type MenuTarget = { file: FileView; selection?: FileView[] };

/** The file a press or right-click inside a FileMenuArea last landed on. */
const MenuTargetContext = createContext<RefObject<MenuTarget | null> | null>(null);

/**
 * One right-click menu for a whole list of files, showing the items of the file the click landed on. A menu per
 * file costs every card and row its own menu state on each render, which was most of the time a long list took to
 * appear. A right-click between files opens nothing.
 */
export function FileMenuArea({ children }: { children: ReactNode }) {
  const target = useRef<MenuTarget | null>(null);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<MenuTarget | null>(null);
  // Capture runs from the area down to the file, so a file's own handler (WithFileMenu) has the last word.
  const forget = () => {
    target.current = null;
  };
  return (
    <MenuTargetContext.Provider value={target}>
      <ContextMenu
        open={open}
        onOpenChange={(next) => {
          if (next) {
            if (!target.current) return;
            setShown(target.current);
          }
          setOpen(next);
        }}
      >
        <ContextMenuTrigger
          render={<div className="contents" />}
          onContextMenuCapture={forget}
          onPointerDownCapture={forget}
        >
          {children}
        </ContextMenuTrigger>
        <ContextMenuPopup>{shown && <FileMenuItems file={shown.file} selection={shown.selection} />}</ContextMenuPopup>
      </ContextMenu>
    </MenuTargetContext.Provider>
  );
}

/**
 * Right-click anywhere on a file for its menu (for the whole selection when the file is part of one): the list's
 * shared menu inside a FileMenuArea, else a menu of its own.
 */
function WithFileMenu({ file, selection, children }: { file: FileView; selection?: FileView[]; children: ReactNode }) {
  const area = useContext(MenuTargetContext);
  if (area) {
    const aim = () => {
      area.current = { file, selection };
    };
    return (
      <div className="contents" onContextMenuCapture={aim} onPointerDownCapture={aim}>
        {children}
      </div>
    );
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div className="contents" />}>{children}</ContextMenuTrigger>
      <ContextMenuPopup>
        <FileMenuItems file={file} selection={selection} />
      </ContextMenuPopup>
    </ContextMenu>
  );
}

// ---- Grid ----

/**
 * A file card (02 Dashboard, Recents): name and "Edited …" on the tray with the last editor's avatar at the right,
 * the thumbnail on a canvas plate below. The thumbnail is the file's whole first page, drawn by the editor or the
 * room; files nobody has drawn in say so.
 */
export function FileCard({
  file,
  selected,
  onPick,
  onOpen,
  location,
  selection,
}: {
  file: FileView;
  selected?: boolean;
  onPick: Pick;
  onOpen?: (file: FileView) => void;
  location?: string;
  selection?: FileView[];
}) {
  const drag = useFileDrag(file, selection);
  const intent = useOpenIntent(file);
  return (
    <WithFileMenu file={file} selection={selection}>
      <button
        type="button"
        data-file-id={file._id}
        {...drag}
        onClick={(event) => onPick(file, event)}
        onAuxClick={intent.openInNewTab}
        onPointerEnter={intent.preloadEditor}
        onPointerLeave={intent.leave}
        onKeyDown={(event) => {
          if (onOpen && event.key === "Enter") {
            event.preventDefault();
            onOpen(file);
          }
        }}
        aria-pressed={selected}
        className={cn(
          "group flex w-full select-none cursor-pointer flex-col rounded-[18px] bg-tray p-[5px] text-left transition-shadow duration-150",
          drag.draggable && "cursor-grab active:cursor-grabbing",
          selected
            ? "shadow-[0_0_0_1.5px_var(--color-accent)]"
            : "shadow-ring hover:shadow-[0_0_0_1px_var(--color-line)]",
          focusRing,
        )}
      >
        <span className="flex items-start gap-2 px-2.5 pt-2 pb-[11px]">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex h-5 items-center gap-1.5">
              <span className="truncate text-sm leading-[18px] font-semibold">{file.name}</span>
              {file.isScratchpad && (
                <span className="text-text-fade">
                  <PenIcon size={13} />
                </span>
              )}
            </span>
            <span className="truncate text-[13px] leading-4 text-text-2">
              {file.isScratchpad ? "Personal scratchpad" : location ? `In ${location}` : edited(file.lastEditedAt)}
            </span>
          </span>
          {file.lastEditor && !file.isScratchpad && <LastEditor editor={file.lastEditor} />}
        </span>
        <span className="relative flex flex-col">
          <FileThumb file={file} />
        </span>
      </button>
    </WithFileMenu>
  );
}

/** Who edited the file last, in the card's top right: their portrait or initials, or the agent mark. */
function LastEditor({ editor }: { editor: NonNullable<FileView["lastEditor"]> }) {
  const label = editor.kind === "agent" ? `Last edited by ${editor.name}, an agent` : `Last edited by ${editor.name}`;
  return (
    <Tooltip label={label}>
      <span role="img" aria-label={label} className="mt-[3px] flex shrink-0">
        {editor.kind === "agent" ? (
          <AgentMark size={24} />
        ) : (
          <Avatar name={editor.name} src={portraitFor(editor.email)} size={24} />
        )}
      </span>
    </Tooltip>
  );
}

/**
 * The colour round a thumbnail's contents, for the plate it sits on: its top left pixel, which is always inside the
 * picture's margin. A page with a background of its own fills the whole plate with it, whatever the plate's shape;
 * a page on the canvas colour is drawn on nothing, so the pixel is clear and the plate keeps its canvas colour.
 */
function usePlateColour(url: string | null): [string | undefined, (event: SyntheticEvent<HTMLImageElement>) => void] {
  const [read, setRead] = useState<{ url: string; colour: string | undefined }>();
  const known = url ? plateColours.get(url) : undefined;
  const colour = known !== undefined ? known || undefined : read?.url === url ? read.colour : undefined;
  const onLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const image = event.currentTarget;
    const src = url;
    if (!src || plateColours.has(src)) return;
    // Reading a pixel back stalls on the GPU, and a page of cards loads its pictures together: each waits for an
    // idle moment instead of all landing in the frame that decodes them.
    whenIdle(() => {
      // A card gone before its turn came reads nothing, and leaves the colour for the next card to read.
      if (!image.isConnected) return;
      const colour = readCorner(image);
      plateColours.set(src, colour ?? "");
      setRead({ url: src, colour });
    });
  };
  return [colour, onLoad];
}

/**
 * Each picture's plate colour, read once per URL for the tab: the same thumbnail in the grid, the list and back
 * again after a navigation reuses it. An empty string records that the corner was clear.
 */
const plateColours = new Map<string, string>();

function readCorner(image: HTMLImageElement): string | undefined {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return undefined;
    context.drawImage(image, 0, 0, 1, 1, 0, 0, 1, 1);
    const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
    return alpha === 255 ? `rgb(${red}, ${green}, ${blue})` : undefined;
  } catch {
    return undefined;
  }
}

/** Runs `work` when the browser is idle (or soon, where it has no idle callbacks: Safari). */
function whenIdle(work: () => void) {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(work, { timeout: 500 });
  else setTimeout(work, 50);
}

/**
 * The thumbnail's URL while it loads, or null once it failed (gone from storage): the card then shows its empty
 * state instead of the browser's broken image, and the editor draws a new one when the file next opens.
 */
function useThumbUrl(url: string | null): [string | null, () => void] {
  const [failed, setFailed] = useState<string | null>(null);
  return [url && url !== failed ? url : null, () => setFailed(url)];
}

/**
 * The first page, as the room or the editor drew it (src/lib/page-thumbnail.ts): already fit and centred with its
 * margin, on the page's background or on nothing, so the plate's canvas colour shows round the artboards.
 */
export function FileThumb({ file }: { file: FileView }) {
  const [url, onError] = useThumbUrl(file.thumbnailUrl);
  const [plate, onLoad] = usePlateColour(url);
  return (
    <span
      className={cn(
        "flex h-40 items-center justify-center overflow-hidden rounded-[13px]",
        file.isScratchpad ? "bg-card shadow-inner" : "bg-canvas shadow-ring",
      )}
      style={plate && url ? { background: plate } : undefined}
    >
      {url ? (
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          // The picture's own size, so the browser knows its shape before it loads; CSS still fits it to the plate.
          width={THUMBNAIL_BOX.width}
          height={THUMBNAIL_BOX.height}
          draggable={false}
          onLoad={onLoad}
          onError={onError}
          className="size-full object-contain"
        />
      ) : file.thumbnailUrl ? null : (
        // A picture that failed to load leaves the bare plate: the file isn't empty, its picture is just gone.
        <span className="text-[13px] leading-4 text-text-3">Empty</span>
      )}
    </span>
  );
}

/**
 * Marks the first frame a dashboard page (Recents, Files) paints with files in it, from the cached copy or the live
 * one (lib/perf.ts MARKS.dashboardGrid): what the perf suite times a repeat open by.
 */
export function useFilesPaintedMark(count: number | undefined) {
  useLayoutEffect(() => {
    if (count) markPaintOnce(MARKS.dashboardGrid, { files: count });
  }, [count]);
}

export function FileGrid({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(236px,1fr))] gap-5 max-md:grid-cols-1 max-md:gap-3">
      {children}
    </div>
  );
}

// ---- List ----

export type Column = { label: string; width: number; value: (file: FileView) => string };

export const lastEditedColumn: Column = {
  label: "Last edited",
  width: 180,
  value: (file) => relativeTime(file.lastEditedAt),
};
export const createdByColumn: Column = { label: "Created by", width: 160, value: (file) => file.createdByName };

export function ListHeader({
  columns,
  selectable = true,
  trailingWidth = 32,
}: {
  columns: Column[];
  selectable?: boolean;
  trailingWidth?: number;
}) {
  return (
    <div className="flex h-9 shrink-0 items-center px-3 text-[13px] leading-4 tracking-normal text-text-2 shadow-[inset_0_-1px_0_var(--color-border)]">
      {selectable && <span className="w-7 shrink-0" />}
      <span className="min-w-0 flex-1">Name</span>
      {columns.map((column) => (
        <span key={column.label} style={{ width: column.width }} className="shrink-0 max-md:hidden">
          {column.label}
        </span>
      ))}
      <span style={{ width: trailingWidth }} className="shrink-0" />
    </div>
  );
}

function Checkbox({ checked, onToggle, label }: { checked: boolean; onToggle: () => void; label: string }) {
  // A real checkbox, drawn over: the native input takes the clicks and focus, the box underneath shows the state.
  return (
    <span
      className={cn(
        "relative grid size-4 place-items-center rounded-[5px] text-white transition-opacity duration-150 has-[:focus-visible]:opacity-100 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
        checked
          ? "bg-accent"
          : "bg-card opacity-0 shadow-[inset_0_0_0_1px_var(--color-line-strong)] group-hover:opacity-100 max-md:opacity-100",
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        aria-label={label}
        onChange={onToggle}
        className="absolute inset-0 m-0 cursor-pointer appearance-none rounded-[5px] outline-none"
      />
      {checked && (
        <span className="pointer-events-none">
          <CheckIcon />
        </span>
      )}
    </span>
  );
}

/** The row's small copy of the card's thumbnail, on the same plate. */
function RowThumb({ file }: { file: FileView }) {
  const [url, onError] = useThumbUrl(file.thumbnailUrl);
  const [plate, onLoad] = usePlateColour(url);
  return (
    <span
      className="flex h-7 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[6px] bg-canvas shadow-[inset_0_0_0_1px_var(--color-line-soft)]"
      style={plate && url ? { background: plate } : undefined}
    >
      {url && (
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          width={THUMBNAIL_BOX.width}
          height={THUMBNAIL_BOX.height}
          draggable={false}
          onLoad={onLoad}
          onError={onError}
          className="size-full object-contain"
        />
      )}
    </span>
  );
}

/** A 52 px list row (Files, list view). Selected rows take the selected tint and its inset line. */
export function FileRow({
  file,
  columns,
  selected,
  onPick,
  onOpen,
  onToggle,
  selectable,
  trailing,
  selection,
}: {
  file: FileView;
  columns: Column[];
  selected?: boolean;
  onPick: Pick;
  onOpen?: (file: FileView) => void;
  onToggle?: (file: FileView) => void;
  selectable?: boolean;
  trailing?: ReactNode;
  selection?: FileView[];
}) {
  const drag = useFileDrag(file, selection);
  const intent = useOpenIntent(file);
  return (
    <WithFileMenu file={file} selection={selection}>
      <div
        {...drag}
        data-file-id={file._id}
        className={cn(
          "group relative flex h-[52px] select-none shrink-0 items-center rounded-control px-3 transition-colors duration-100",
          drag.draggable && "cursor-grab active:cursor-grabbing",
          selected ? "bg-selected shadow-[inset_0_0_0_1px_var(--color-selected-line)]" : "hover:bg-hover",
        )}
      >
        {onToggle && (
          <span className="relative z-10 flex w-7 shrink-0">
            <Checkbox checked={!!selected} onToggle={() => onToggle(file)} label={`Select ${file.name}`} />
          </span>
        )}
        {!onToggle && selectable && <span className="w-7 shrink-0" />}
        <span className="flex min-w-0 flex-1 items-center gap-3 pr-4">
          <RowThumb file={file} />
          {/* The name is the row's real control; its ::after stretches over the row so a click anywhere opens it. */}
          <button
            type="button"
            onClick={(event) => onPick(file, event)}
            onAuxClick={intent.openInNewTab}
            onPointerEnter={intent.preloadEditor}
            onPointerLeave={intent.leave}
            onKeyDown={(event) => {
              if (onOpen && event.key === "Enter") {
                event.preventDefault();
                onOpen(file);
              }
            }}
            className="cursor-pointer truncate text-left text-sm leading-[18px] font-semibold outline-none after:absolute after:inset-0 after:rounded-control focus-visible:after:outline-2 focus-visible:after:outline-accent"
          >
            {file.name}
          </button>
        </span>
        {columns.map((column) => (
          <span
            key={column.label}
            style={{ width: column.width }}
            className="shrink-0 truncate text-sm leading-[18px] text-text-2 max-md:hidden"
          >
            {column.value(file)}
          </span>
        ))}
        <span className="relative z-10 flex shrink-0">{trailing ?? <RowMenu file={file} selection={selection} />}</span>
      </div>
    </WithFileMenu>
  );
}
const rowMenuButton =
  "grid size-7 cursor-pointer place-items-center rounded-[8px] text-text-2 outline-none hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-accent data-[popup-open]:bg-hover";

/**
 * A row's "more" menu. A plain button until a mouse comes near or it takes focus (or a tap opens it), so a long
 * list renders no menu state for rows nobody reaches for.
 */
function RowMenu({ file, selection }: { file: FileView; selection?: FileView[] }) {
  const [armed, setArmed] = useState(false);
  const [open, setOpen] = useState(false);
  // Focus on the plain button moves to the real one that replaces it.
  const refocus = useRef(false);
  if (!armed) {
    const near = (event: PointerEvent) => {
      if (event.pointerType === "mouse") setArmed(true);
    };
    return (
      <span className="flex w-8 shrink-0 justify-center">
        <button
          type="button"
          aria-label={`More for ${file.name}`}
          aria-haspopup="menu"
          onPointerEnter={near}
          onFocus={() => {
            refocus.current = true;
            setArmed(true);
          }}
          onClick={(event) => {
            event.stopPropagation();
            setArmed(true);
            setOpen(true);
          }}
          className={rowMenuButton}
        >
          <DotsIcon />
        </button>
      </span>
    );
  }
  return (
    <span className="flex w-8 shrink-0 justify-center">
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          aria-label={`More for ${file.name}`}
          ref={(element: HTMLButtonElement | null) => {
            if (element && refocus.current) {
              refocus.current = false;
              element.focus();
            }
          }}
          onClick={(event) => event.stopPropagation()}
          className={rowMenuButton}
        >
          <DotsIcon />
        </MenuTrigger>
        <MenuPopup>
          <FileMenuItems file={file} selection={selection} />
        </MenuPopup>
      </Menu>
    </span>
  );
}

// ---- Folders ----

export function FolderTiles({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-3 max-md:grid max-md:grid-cols-2">{children}</div>;
}

/** A folder tile (Files): 220 × 56, inset plate, the count below the name. Right-click for Rename and Delete. */
export function FolderTile({ folder, menu }: { folder: FolderView; menu?: ReactNode }) {
  const drag = useFolderDrag(folder._id);
  const { over, dropProps } = useProjectDrop(folder._id, folder.name);
  const tile = (
    <Link
      to="/files/$folderId"
      params={{ folderId: folder._id }}
      // A folder still being made (optimistic.ts) has nowhere to go yet.
      {...(isPending(folder._id)
        ? { preload: false as const, onClick: (event: MouseEvent) => event.preventDefault() }
        : {})}
      {...drag}
      {...dropProps}
      className={cn(
        "flex h-14 w-[220px] shrink-0 items-center gap-3 rounded-[14px] bg-inset px-3.5 shadow-ring transition-shadow duration-150 hover:shadow-[0_0_0_1px_var(--color-line)] max-md:w-auto",
        focusRing,
        over && "bg-selected outline-2 outline-accent",
      )}
    >
      {folder.isProject ? (
        <ProjectIcon name={folder.name} domain={folder.domain} imageUrl={folder.imageUrl} size={28} />
      ) : (
        <FolderTileIcon />
      )}
      <span className="flex min-w-0 flex-col gap-px">
        <span className="truncate text-sm leading-[18px] font-semibold">{folder.name}</span>
        <span className="truncate text-[12.5px] leading-4 tracking-normal text-text-2">
          {folder.fileCount === undefined ? (folder.domain ?? "Project") : plural(folder.fileCount, "file")}
        </span>
      </span>
    </Link>
  );
  if (!menu) return tile;
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div className="contents" />}>{tile}</ContextMenuTrigger>
      <ContextMenuPopup>{menu}</ContextMenuPopup>
    </ContextMenu>
  );
}
