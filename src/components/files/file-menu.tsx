import { MenuItem, MenuSeparator, Submenu, SubmenuPopup, SubmenuTrigger } from "@straye/ui";
import { api, type Id } from "~/lib/api";
import { useQuery } from "~/lib/live";
import { useModKey } from "~/lib/platform";
import { canEdit, useMe } from "../signed-in";
import { type FileView, type FolderView, useFileActions } from "./file-actions";

/** Folders in tree order with their depth, for the Move to menu. */
export function folderTree(folders: FolderView[]): { folder: FolderView; depth: number }[] {
  const byParent = new Map<string, FolderView[]>();
  for (const folder of folders) {
    const key = folder.parentId ?? "root";
    byParent.set(key, [...(byParent.get(key) ?? []), folder]);
  }
  const out: { folder: FolderView; depth: number }[] = [];
  const walk = (key: string, depth: number) => {
    for (const folder of byParent.get(key) ?? []) {
      out.push({ folder, depth });
      walk(folder._id, depth + 1);
    }
  };
  walk("root", 0);
  return out;
}

/** "Move to…" with every folder, the top of Files first. Shared by the file menu and the batch bar. */
export function MoveToItems({ files, onMoved }: { files: FileView[]; onMoved?: () => void }) {
  const folders = useQuery(api.folders.catalog, {});
  const actions = useFileActions();
  const here =
    files.length > 0 && files.every((file) => file.folderId === files[0]?.folderId) ? files[0]?.folderId : "mixed";
  const move = (folderId: Id<"folders"> | undefined, name: string) => {
    actions.move(files, folderId, name);
    onMoved?.();
  };
  return (
    <>
      <MenuItem disabled={here === null} onClick={() => move(undefined, "Files")}>
        Files
        {here === null && <span className="ml-auto pl-3 text-xs text-text-3">Current location</span>}
      </MenuItem>
      {folderTree(folders ?? []).map(({ folder, depth }) => (
        <MenuItem key={folder._id} disabled={here === folder._id} onClick={() => move(folder._id, folder.name)}>
          <span style={{ paddingLeft: depth * 12 }}>{folder.name}</span>
          {here === folder._id && <span className="ml-auto pl-3 text-xs text-text-3">Current location</span>}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem
        onClick={() => {
          actions.newFolder(undefined, files);
          onMoved?.();
        }}
      >
        New folder…
      </MenuItem>
    </>
  );
}

/** "Move to…" for a folder: the top of Files and every folder it could go into (not itself or what it holds). */
export function FolderMoveItems({ folder }: { folder: FolderView }) {
  const folders = useQuery(api.folders.catalog, {});
  const actions = useFileActions();
  const inside = new Set<string>([folder._id]);
  const tree = folderTree(folders ?? []);
  // Tree order lists a folder's contents right after it, deeper: everything until the depth comes back up.
  const start = tree.findIndex((entry) => entry.folder._id === folder._id);
  for (let i = start + 1; start >= 0 && i < tree.length && (tree[i]?.depth ?? 0) > (tree[start]?.depth ?? 0); i++)
    inside.add(tree[i]?.folder._id ?? "");
  return (
    <>
      <MenuItem disabled={folder.parentId === null} onClick={() => actions.moveFolder(folder, undefined, "Files")}>
        Files
      </MenuItem>
      {tree
        .filter(({ folder: target }) => !inside.has(target._id))
        .map(({ folder: target, depth }) => (
          <MenuItem
            key={target._id}
            disabled={folder.parentId === target._id}
            onClick={() => actions.moveFolder(folder, target._id, target.name)}
          >
            <span style={{ paddingLeft: depth * 12 }}>{target.name}</span>
          </MenuItem>
        ))}
    </>
  );
}

/**
 * The file context menu (06 Dialogs and menus), in the board's order. Viewers get the read-only half. A Scratchpad
 * shows the rest disabled, because it is permanent.
 */
export function FileMenuItems({ file, selection }: { file: FileView; selection?: FileView[] }) {
  const me = useMe();
  const actions = useFileActions();
  const mod = useModKey();
  const editable = canEdit(me);
  const locked = file.isScratchpad;
  const archived = file.archivedAt !== null;
  // Right-clicking one of several selected files acts on all of them ("Move N items to…").
  const files = selection && selection.length > 1 && selection.some((f) => f._id === file._id) ? selection : null;

  if (files) {
    const n = files.length;
    const anyLocked = files.some((f) => f.isScratchpad);
    const allArchived = files.every((f) => f.archivedAt !== null);
    return editable ? (
      <>
        <MenuItem
          onClick={() => {
            for (const f of files) actions.openInNewTab(f);
          }}
        >
          Open {n} files in new tabs
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={() => actions.duplicate(files)}>Duplicate {n} files</MenuItem>
        {me.controller && (
          <>
            <MenuItem disabled={anyLocked} onClick={() => actions.transfer(files, "move")}>
              Move {n} files to organisation…
            </MenuItem>
            <MenuItem onClick={() => actions.transfer(files, "copy")}>Copy {n} files to organisation…</MenuItem>
          </>
        )}
        {!allArchived && (
          <Submenu disabled={anyLocked}>
            <SubmenuTrigger>Move {n} items to…</SubmenuTrigger>
            <SubmenuPopup>
              <MoveToItems files={files} />
            </SubmenuPopup>
          </Submenu>
        )}
        <MenuSeparator />
        {allArchived ? (
          <MenuItem onClick={() => actions.unarchive(files)}>Unarchive {n} items</MenuItem>
        ) : (
          <MenuItem disabled={anyLocked} onClick={() => actions.archive(files)}>
            Archive {n} items
          </MenuItem>
        )}
        <MenuItem danger disabled={anyLocked} onClick={() => actions.remove(files)}>
          Delete {n} files
        </MenuItem>
      </>
    ) : (
      <MenuItem
        onClick={() => {
          for (const f of files) actions.openInNewTab(f);
        }}
      >
        Open {n} files in new tabs
      </MenuItem>
    );
  }

  return (
    <>
      <MenuItem onClick={() => actions.open(file)}>Open</MenuItem>
      <MenuItem onClick={() => actions.openInNewTab(file)}>Open in new tab</MenuItem>
      <MenuItem onClick={() => actions.copyLink(file)} shortcut={`${mod} L`}>
        Copy link
      </MenuItem>
      <MenuSeparator />
      {editable && (
        <MenuItem disabled={locked} onClick={() => actions.rename(file)}>
          Rename
        </MenuItem>
      )}
      {editable && <MenuItem onClick={() => actions.duplicate([file])}>Duplicate</MenuItem>}
      {!archived && (
        <MenuItem onClick={() => actions.toggleFavorite(file)}>
          {file.isFavorite ? "Remove from favorites" : "Add to favorites"}
        </MenuItem>
      )}
      {editable && !archived && (
        <Submenu disabled={locked}>
          <SubmenuTrigger>Move to…</SubmenuTrigger>
          <SubmenuPopup>
            <MoveToItems files={[file]} />
          </SubmenuPopup>
        </Submenu>
      )}
      {editable && me.controller && (
        <>
          <MenuItem disabled={locked} onClick={() => actions.transfer([file], "move")}>
            Move to organisation…
          </MenuItem>
          <MenuItem onClick={() => actions.transfer([file], "copy")}>Copy to organisation…</MenuItem>
        </>
      )}
      {editable && (
        <>
          <MenuSeparator />
          {archived ? (
            <MenuItem onClick={() => actions.unarchive([file])}>Unarchive</MenuItem>
          ) : (
            <MenuItem disabled={locked} onClick={() => actions.archive([file])}>
              Archive
            </MenuItem>
          )}
          <MenuItem danger disabled={locked} onClick={() => actions.remove([file])}>
            Delete
          </MenuItem>
        </>
      )}
    </>
  );
}
