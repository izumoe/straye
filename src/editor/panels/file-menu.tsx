import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Submenu,
  SubmenuPopup,
  SubmenuTrigger,
} from "@straye/ui";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { api, type Id } from "~/lib/api";
import { useMutation } from "~/lib/live";
import { toggleInterface, toggleLeftPanel } from "../actions";
import { readClipboard } from "../clipboard";
import { useCollab, useCollabView } from "../collab";
import { ChevronDown } from "../icons";
import { type EditorStore, type ToggleSetting, useEditor, useView } from "../store";
import { applyTheme, parseTheme, themeClipboard } from "../theme-clipboard";

// The file menu, on the file's name in the left panel's header: sharing, renaming and duplicating the file, version
// history, comments, the view toggles, copying and pasting the theme, nudge settings and the keyboard shortcuts.

const VIEW: { key: ToggleSetting; label: string; shortcut?: string }[] = [
  { key: "pixelGrid", label: "Pixel grid", shortcut: "Ctrl '" },
  { key: "snapToPixel", label: "Snap to pixel", shortcut: "Ctrl Shift '" },
  { key: "layoutGuides", label: "Layout guides", shortcut: "Shift G" },
  { key: "cursors", label: "Multiplayer cursors", shortcut: "Shift M" },
  { key: "deepSelection", label: "Deep selection" },
];

/** The last theme copied in this tab, for pasting when the browser won't hand over the clipboard. */
let lastTheme: { html: string; text: string } | null = null;

async function copyTheme(store: EditorStore) {
  const tokens = store.tokens();
  if (!tokens.length) {
    store.notify?.("This file has no tokens to copy");
    return;
  }
  const payload = themeClipboard(tokens);
  lastTheme = payload;
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/html": new Blob([payload.html], { type: "text/html" }),
        "text/plain": new Blob([payload.text], { type: "text/plain" }),
      }),
    ]);
  } catch {
    // Pasting in this tab still works from lastTheme.
  }
  store.notify?.(tokens.length === 1 ? "Copied 1 token" : `Copied ${tokens.length} tokens`);
}

async function pasteTheme(store: EditorStore) {
  const content = (await readClipboard()) ?? lastTheme;
  let tokens = content ? parseTheme(content) : [];
  if (!tokens.length && lastTheme) tokens = parseTheme(lastTheme);
  if (!tokens.length) {
    store.notify?.("No tokens on the clipboard");
    return;
  }
  store.checkpoint();
  const result = store.edit((doc) => applyTheme(doc, tokens));
  store.checkpoint();
  if (result) store.notify?.(`Theme pasted: ${result.created} new, ${result.updated} updated`);
}

function Check({ on, children }: { on: boolean; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2">
      <span className="w-3 text-accent">{on ? "✓" : ""}</span>
      {children}
    </span>
  );
}

export function FileMenu({ children, onRename }: { children: ReactNode; onRename?: () => void }) {
  const collab = useCollab();
  const store = useEditor();
  const navigate = useNavigate();
  const readOnly = useView((view) => view.readOnly);
  const settings = useView((view) => view.settings);
  const hideUi = useView((view) => view.hideUi);
  const leftPanel = useView((view) => view.leftPanel);
  const panel = useCollabView((view) => view.panel);
  const showComments = useView((view) => view.settings.comments);
  const duplicateFile = useMutation(api.files.duplicate);

  const duplicate = async () => {
    try {
      const [copy] = await duplicateFile({ fileIds: [collab.fileId as Id<"files">] });
      if (!copy) return;
      // The new file gets this one's design in Convex (convex/docClone.ts), scheduled by the mutation.
      store.notify?.("Duplicated. The copy is in the same folder.");
      void navigate({ to: "/file/$fileId", params: { fileId: copy.id } });
    } catch (error) {
      store.onError?.(error);
    }
  };

  return (
    <Menu>
      <MenuTrigger
        aria-label="File menu"
        className="-mx-1 flex min-w-0 flex-1 items-center gap-1 rounded-[7px] px-1 py-1 text-left outline-none hover:bg-hover data-[popup-open]:bg-hover"
      >
        {children}
        <span className="shrink-0 text-text-2">
          <ChevronDown size={10} />
        </span>
      </MenuTrigger>
      <MenuPopup align="start" side="bottom">
        {collab.teamMember && <MenuItem onClick={() => collab.set({ sharing: true })}>Share…</MenuItem>}
        {!readOnly && onRename && <MenuItem onClick={onRename}>Rename file…</MenuItem>}
        {!readOnly && <MenuItem onClick={() => void duplicate()}>Duplicate file</MenuItem>}
        <MenuSeparator />
        <MenuItem onClick={() => collab.togglePanel("history")}>
          {panel === "history" ? "Hide version history" : "Version history"}
        </MenuItem>
        {!readOnly && <MenuItem onClick={() => collab.set({ naming: true })}>Name this version…</MenuItem>}
        <MenuSeparator />
        <MenuItem onClick={() => collab.togglePanel("comments")}>
          {panel === "comments" ? "Hide comments panel" : "Comments"}
        </MenuItem>
        <MenuItem onClick={() => store.setSettings({ comments: !showComments })} shortcut="Shift C">
          {showComments ? "Hide comments" : "Show comments"}
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => store.set({ librariesDialog: true })}>Libraries…</MenuItem>
        {!readOnly && <MenuItem onClick={() => store.set({ publishDialog: true })}>Publish library…</MenuItem>}
        <MenuSeparator />
        <Submenu>
          <SubmenuTrigger>View</SubmenuTrigger>
          <SubmenuPopup>
            {VIEW.map((toggle) => (
              <MenuItem
                key={toggle.key}
                closeOnClick={false}
                shortcut={toggle.shortcut}
                onClick={() => store.setSettings({ [toggle.key]: !store.view.settings[toggle.key] })}
              >
                <Check on={settings[toggle.key]}>{toggle.label}</Check>
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem shortcut="Shift ." onClick={() => toggleLeftPanel(store)}>
              <Check on={leftPanel}>Left panel</Check>
            </MenuItem>
            <MenuItem shortcut="Ctrl ." onClick={() => toggleInterface(store)}>
              <Check on={!hideUi}>Interface</Check>
            </MenuItem>
          </SubmenuPopup>
        </Submenu>
        <Submenu>
          <SubmenuTrigger>Theme</SubmenuTrigger>
          <SubmenuPopup>
            <MenuItem onClick={() => void copyTheme(store)}>Copy theme</MenuItem>
            {!readOnly && <MenuItem onClick={() => void pasteTheme(store)}>Paste theme</MenuItem>}
          </SubmenuPopup>
        </Submenu>
        <MenuSeparator />
        {!readOnly && <MenuItem onClick={() => store.set({ nudgeSettings: true })}>Nudge settings…</MenuItem>}
        <MenuItem onClick={() => store.set({ hotkeys: true })} shortcut="Ctrl Shift ?">
          Keyboard shortcuts…
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
