import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  Modal,
  Submenu,
  SubmenuPopup,
  SubmenuTrigger,
} from "@straye/ui";
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useState } from "react";
import { api, type Id } from "~/lib/api";
import { useQuery } from "~/lib/live";
import { hasMod, isTyping } from "~/lib/platform";
import { EmptyState, Skeleton } from "../empty-state";
import { GuestSharing } from "../guests/guest-sharing";
import { ChevronDownIcon, ChevronRightIcon } from "../icons";
import { canEdit, useMe } from "../signed-in";
import { type FileView, type FolderView, useFileActions } from "./file-actions";
import { useProjectDrop } from "./file-drag";
import { FolderMoveItems } from "./file-menu";
import { useFileSelection } from "./file-selection";
import {
  createdByColumn,
  FileCard,
  FileGrid,
  FileMenuArea,
  FileRow,
  FolderTile,
  FolderTiles,
  ListHeader,
  lastEditedColumn,
  useFilesPaintedMark,
} from "./file-views";
import { BatchBar, NewFileButton, Page, PageHeader, useView, ViewToggle } from "./page-bits";
import { ProjectIcon } from "./project-icon";

type Sort = "edited" | "name" | "created" | "createdBy" | "opened";
type Order = "desc" | "asc";
const SORT_LABEL: Record<Sort, string> = {
  edited: "Last edited",
  opened: "Last opened",
  created: "Created",
  name: "Name",
  createdBy: "Created by",
};

/**
 * The file sorts. Dates read newest first by default and names A to Z; the order flips either (Newest first,
 * Oldest first).
 */
export function sortFiles(files: FileView[], sort: Sort, order: Order = "desc") {
  const text = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  const compare: Record<Sort, (a: FileView, b: FileView) => number> = {
    edited: (a, b) => b.lastEditedAt - a.lastEditedAt,
    opened: (a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0),
    created: (a, b) => b.createdAt - a.createdAt,
    name: (a, b) => text(a.name, b.name),
    createdBy: (a, b) => text(a.createdByName, b.createdByName) || b.lastEditedAt - a.lastEditedAt,
  };
  const flip = order === "asc" ? -1 : 1;
  return [...files].sort((a, b) => compare[sort](a, b) * flip);
}

/** The trail from Files down to `folderId`, top first. */
function trail(folders: FolderView[], folderId: Id<"folders"> | undefined) {
  const byId = new Map(folders.map((folder) => [folder._id, folder]));
  const out: FolderView[] = [];
  let at = folderId ? byId.get(folderId) : undefined;
  while (at && out.length < 20) {
    out.unshift(at);
    at = at.parentId ? byId.get(at.parentId) : undefined;
  }
  return out;
}

/** Files (02 Dashboard): folders above, files below, list or grid, multi-select with the floating batch bar. */
export function FileBrowser({ folderId }: { folderId?: Id<"folders"> }) {
  const me = useMe();
  const editable = canEdit(me);
  const actions = useFileActions();
  const folders = useQuery(api.folders.all, {});
  const files = useQuery(api.files.inFolder, { folderId });
  const [view, setView] = useView("files", "list");
  const [sort, setSort] = useState<Sort>("edited");
  const [order, setOrder] = useState<Order>("desc");
  const [sharing, setSharing] = useState(false);

  const sorted = useMemo(() => sortFiles(files ?? [], sort, order), [files, sort, order]);
  useFilesPaintedMark(files?.length);
  const children = useMemo(
    () =>
      (folders ?? [])
        .filter((folder) => (folder.parentId ?? undefined) === folderId)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
    [folders, folderId],
  );
  const crumbs = trail(folders ?? [], folderId);
  const { selected, picked, pick, toggle, clear } = useFileSelection(sorted, editable, actions.open);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target)) return;
      const only = picked.length === 1 ? picked[0] : undefined;
      if (hasMod(event) && event.key.toLowerCase() === "l" && only) {
        event.preventDefault();
        actions.copyLink(only);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picked, actions]);

  const current = crumbs[crumbs.length - 1];
  const { over, dropProps } = useProjectDrop(folderId, current?.name ?? "Files");
  const title = (
    <>
      {crumbs.length === 0 ? (
        <span>Files</span>
      ) : (
        <Link to="/files" className="shrink-0 text-text-2 hover:text-text">
          Files
        </Link>
      )}
      {crumbs.map((folder, index) => (
        <Fragment key={folder._id}>
          <span className="text-text-3">
            <ChevronRightIcon size={16} />
          </span>
          {index === crumbs.length - 1 ? (
            <span className="flex min-w-0 items-center gap-2">
              {folder.isProject && <ProjectIcon name={folder.name} domain={folder.domain} imageUrl={folder.imageUrl} />}
              <span className="truncate">{folder.name}</span>
            </span>
          ) : (
            <Link
              to="/files/$folderId"
              params={{ folderId: folder._id }}
              className="truncate text-text-2 hover:text-text"
            >
              {folder.name}
            </Link>
          )}
        </Fragment>
      ))}
    </>
  );

  const loading = files === undefined || folders === undefined;
  const empty = !loading && sorted.length === 0 && children.length === 0;
  const columns = [lastEditedColumn, createdByColumn];

  return (
    <Page gap={24}>
      <PageHeader title={title} subtitle={current?.domain ?? undefined}>
        <Menu>
          <MenuTrigger className="flex h-9 cursor-pointer items-center gap-1.5 rounded-control px-3 text-sm leading-[18px] text-text-2 outline-none hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-accent data-[popup-open]:bg-hover">
            {SORT_LABEL[sort]}
            <ChevronDownIcon size={12} />
          </MenuTrigger>
          <MenuPopup align="end" className="min-w-[180px]">
            {(Object.keys(SORT_LABEL) as Sort[]).map((key) => (
              <MenuItem key={key} onClick={() => setSort(key)} shortcut={key === sort ? "✓" : undefined}>
                {SORT_LABEL[key]}
              </MenuItem>
            ))}
            <MenuSeparator />
            {(["desc", "asc"] as const).map((key) => (
              <MenuItem key={key} onClick={() => setOrder(key)} shortcut={key === order ? "✓" : undefined}>
                {sort === "name" || sort === "createdBy"
                  ? key === "desc"
                    ? "A to Z"
                    : "Z to A"
                  : key === "desc"
                    ? "Newest first"
                    : "Oldest first"}
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
        <ViewToggle view={view} onChange={setView} />
        {current && (
          <Button variant="secondary" onClick={() => setSharing(true)}>
            Share
          </Button>
        )}
        {editable && (
          <>
            {current?.isProject && (
              <Button variant="secondary" onClick={() => actions.editProject(current)}>
                Edit project
              </Button>
            )}
            <Button variant="secondary" onClick={() => actions.newProject(folderId)}>
              Add project
            </Button>
            <Button variant="secondary" onClick={() => actions.newFolder(folderId)}>
              New folder
            </Button>
            <NewFileButton onClick={() => actions.create(folderId)} />
          </>
        )}
      </PageHeader>

      {editable && (
        <div className="flex gap-2 md:hidden">
          <Button variant="secondary" onClick={() => actions.newProject(folderId)}>
            Add project
          </Button>
          {current?.isProject && (
            <Button variant="secondary" onClick={() => actions.editProject(current)}>
              Edit project
            </Button>
          )}
        </div>
      )}

      {editable && (
        <div
          {...dropProps}
          className={
            over
              ? "rounded-control bg-selected p-3 text-sm outline-2 outline-accent"
              : "rounded-control border border-dashed border-border px-3 py-2 text-sm text-text-3"
          }
        >
          {over
            ? `Drop into ${current?.name ?? "Files"}`
            : current
              ? "Drag files or projects here to organize them."
              : "Drag files onto a project to organize them. Drop here to move back to Files."}
        </div>
      )}

      {children.length > 0 && (
        <FolderTiles>
          {children.map((folder) => (
            <FolderTile
              key={folder._id}
              folder={folder}
              menu={
                editable ? (
                  <>
                    <MenuItem
                      onClick={() => (folder.isProject ? actions.editProject(folder) : actions.renameFolder(folder))}
                    >
                      {folder.isProject ? "Edit project" : "Rename"}
                    </MenuItem>
                    <Submenu>
                      <SubmenuTrigger>Move to…</SubmenuTrigger>
                      <SubmenuPopup>
                        <FolderMoveItems folder={folder} />
                      </SubmenuPopup>
                    </Submenu>
                    <MenuSeparator />
                    <MenuItem danger onClick={() => actions.removeFolder(folder)}>
                      Delete
                    </MenuItem>
                  </>
                ) : undefined
              }
            />
          ))}
        </FolderTiles>
      )}

      {loading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-[52px] w-full" />
          <Skeleton className="h-[52px] w-full" />
        </div>
      ) : empty ? (
        <EmptyState
          title={current ? `${current.name} is empty` : "No files yet"}
          body={
            editable
              ? "Create a file here, or organize existing files with the Move to menu or by dragging them onto a project."
              : "Files your team creates show up here."
          }
          action={editable ? <NewFileButton onClick={() => actions.create(folderId)} /> : undefined}
        />
      ) : sorted.length === 0 ? null : view === "list" ? (
        <FileMenuArea>
          <div className="flex flex-col">
            <ListHeader columns={columns} selectable={editable} />
            {sorted.map((file) => (
              <FileRow
                key={file._id}
                file={file}
                columns={columns}
                selected={selected.has(file._id)}
                onPick={pick}
                onOpen={actions.open}
                onToggle={editable ? toggle : undefined}
                selection={picked}
              />
            ))}
          </div>
        </FileMenuArea>
      ) : (
        <FileMenuArea>
          <FileGrid>
            {sorted.map((file) => (
              <FileCard
                key={file._id}
                file={file}
                selected={selected.has(file._id)}
                onPick={pick}
                onOpen={actions.open}
                selection={picked}
              />
            ))}
          </FileGrid>
        </FileMenuArea>
      )}

      <BatchBar
        files={picked}
        canEdit={editable}
        onClear={clear}
        onDuplicate={() => {
          actions.duplicate(picked);
          clear();
        }}
        onArchive={() => {
          actions.archive(picked);
          clear();
        }}
        onDelete={() => {
          actions.remove(picked);
          clear();
        }}
      />
      {current && (
        <Modal
          open={sharing}
          onOpenChange={setSharing}
          title={`Share ${current.name}`}
          description={`Guests see this ${current.isProject ? "project" : "folder"} and every file in it, now and later, and can comment there. Nothing else in ${me.team.name}.`}
          width={520}
          cancelLabel="Done"
          actions={null}
        >
          <GuestSharing target={{ folderId: current._id }} canShare={editable} />
        </Modal>
      )}
    </Page>
  );
}
