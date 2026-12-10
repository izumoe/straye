import { Button, ConfirmDialog, Field, Input, Modal, useToast } from "@straye/ui";
import { useNavigate } from "@tanstack/react-router";
import { createContext, type FormEvent, type ReactNode, useContext, useMemo, useState } from "react";
import { api, type FileView, type Id } from "~/lib/api";
import { errorMessage } from "~/lib/format";
import { useMutation } from "~/lib/live";
import * as optimistic from "./optimistic";
import { ProjectDialog } from "./project-dialog";
import { TransferDialog, type TransferMode } from "./transfer-dialog";

export type { FileView };
export type FolderView = {
  _id: Id<"folders">;
  name: string;
  parentId: Id<"folders"> | null;
  fileCount?: number;
  isProject?: boolean;
  domain?: string | null;
  imageUrl?: string | null;
};

type Actions = {
  open: (file: Pick<FileView, "_id">) => void;
  openInNewTab: (file: Pick<FileView, "_id">) => void;
  copyLink: (file: Pick<FileView, "_id">) => void;
  create: (folderId?: Id<"folders">) => void;
  rename: (file: FileView) => void;
  duplicate: (files: FileView[]) => void;
  toggleFavorite: (file: FileView) => void;
  move: (files: FileView[], folderId: Id<"folders"> | undefined, folderName: string) => void;
  archive: (files: FileView[]) => void;
  unarchive: (files: FileView[]) => void;
  remove: (files: FileView[]) => void;
  /** A new folder; with iles, they move into it once it exists (Move to, New folder). */
  newFolder: (parentId?: Id<"folders">, files?: FileView[]) => void;
  newProject: (parentId?: Id<"folders">) => void;
  editProject: (project: FolderView) => void;
  moveFolder: (folder: FolderView, parentId: Id<"folders"> | undefined, parentName: string) => void;
  renameFolder: (folder: FolderView) => void;
  removeFolder: (folder: FolderView) => void;
  /** controller admins: move or copy files to another organisation (transfer-dialog.tsx). */
  transfer: (files: FileView[], mode: TransferMode) => void;
};

const ActionsContext = createContext<Actions | null>(null);

export function useFileActions(): Actions {
  const actions = useContext(ActionsContext);
  if (!actions) throw new Error("useFileActions() needs <FileActionsProvider> above it.");
  return actions;
}

export const fileUrl = (fileId: string) => `${window.location.origin}/file/${fileId}`;

const names = (files: FileView[]) => {
  const list = files.map((file) => file.name);
  if (list.length <= 2) return list.join(" and ");
  return `${list.slice(0, 2).join(", ")} and ${list.length - 2} more`;
};

/**
 * Every file and folder action on the dashboard, with its toasts and dialogs, in one place, so the grid, the list,
 * the context menu and the batch bar all behave the same.
 */
export function FileActionsProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const notify = useToast();
  // Every action shows its result in the tab at once (optimistic.ts) and the server's answer replaces it; a refusal
  // puts things back as they were and says why.
  const createFileNow = useMutation(api.files.create);
  const duplicateFilesNow = useMutation(api.files.duplicate);
  const unarchiveFilesNow = useMutation(api.files.unarchive);
  const createFile = useMemo(() => createFileNow.withOptimisticUpdate(optimistic.createFile), [createFileNow]);
  const duplicateFiles = useMemo(
    () => duplicateFilesNow.withOptimisticUpdate(optimistic.duplicateFiles),
    [duplicateFilesNow],
  );
  const unarchiveFiles = useMemo(
    () => unarchiveFilesNow.withOptimisticUpdate(optimistic.unarchiveFiles),
    [unarchiveFilesNow],
  );
  const renameFileNow = useMutation(api.files.rename);
  const toggleFavoriteNow = useMutation(api.favorites.toggle);
  const moveFilesNow = useMutation(api.files.move);
  const archiveFilesNow = useMutation(api.files.archive);
  const removeFilesNow = useMutation(api.files.remove);
  const renameFile = useMemo(() => renameFileNow.withOptimisticUpdate(optimistic.renameFile), [renameFileNow]);
  const toggleFavorite = useMemo(
    () => toggleFavoriteNow.withOptimisticUpdate(optimistic.toggleFavorite),
    [toggleFavoriteNow],
  );
  const moveFiles = useMemo(() => moveFilesNow.withOptimisticUpdate(optimistic.moveFiles), [moveFilesNow]);
  const archiveFiles = useMemo(() => archiveFilesNow.withOptimisticUpdate(optimistic.archiveFiles), [archiveFilesNow]);
  const removeFiles = useMemo(() => removeFilesNow.withOptimisticUpdate(optimistic.removeFiles), [removeFilesNow]);
  const createFolderNow = useMutation(api.folders.create);
  const renameFolderNow = useMutation(api.folders.rename);
  const removeFolderNow = useMutation(api.folders.remove);
  const moveFolderNow = useMutation(api.folders.move);
  const createFolder = useMemo(() => createFolderNow.withOptimisticUpdate(optimistic.createFolder), [createFolderNow]);
  const renameFolder = useMemo(() => renameFolderNow.withOptimisticUpdate(optimistic.renameFolder), [renameFolderNow]);
  const removeFolder = useMemo(() => removeFolderNow.withOptimisticUpdate(optimistic.removeFolder), [removeFolderNow]);
  const moveFolder = useMemo(() => moveFolderNow.withOptimisticUpdate(optimistic.moveFolder), [moveFolderNow]);

  const [renaming, setRenaming] = useState<
    { kind: "file"; file: FileView } | { kind: "folder"; folder: FolderView } | null
  >(null);
  const [deleting, setDeleting] = useState<FileView[] | null>(null);
  const [folderParent, setFolderParent] = useState<{ parentId?: Id<"folders">; files?: FileView[] } | null>(null);
  const [transferring, setTransferring] = useState<{ files: FileView[]; mode: TransferMode } | null>(null);
  const [projectDialog, setProjectDialog] = useState<{ parentId?: Id<"folders">; project?: FolderView } | null>(null);

  const fail = (error: unknown) => notify(errorMessage(error), { tone: "error" });

  const actions = useMemo<Actions>(() => {
    const fail = (error: unknown) => notify(errorMessage(error), { tone: "error" });
    const ids = (files: FileView[]) => files.map((file) => file._id);
    const archive = (files: FileView[]) =>
      archiveFiles({ fileIds: ids(files) }).then(
        () =>
          notify(files.length === 1 ? "Archived" : `Archived ${files.length} files`, {
            action: { label: "Undo", onClick: () => void unarchiveFiles({ fileIds: ids(files) }).catch(fail) },
          }),
        fail,
      );
    return {
      // A file still being made (a placeholder, optimistic.ts) opens once the server has it.
      open: (file) => {
        if (!optimistic.isPending(file._id)) void navigate({ to: "/file/$fileId", params: { fileId: file._id } });
      },
      openInNewTab: (file) => {
        if (!optimistic.isPending(file._id)) window.open(`/file/${file._id}`, "_blank", "noopener");
      },
      copyLink: (file) =>
        void navigator.clipboard.writeText(fileUrl(file._id)).then(
          () =>
            notify("Link copied", {
              action: {
                label: "Open",
                onClick: () => void navigate({ to: "/file/$fileId", params: { fileId: file._id } }),
              },
            }),
          () => notify("Couldn't copy the link.", { tone: "error" }),
        ),
      create: (folderId) =>
        void createFile({ folderId }).then((fileId) => navigate({ to: "/file/$fileId", params: { fileId } }), fail),
      rename: (file) => setRenaming({ kind: "file", file }),
      duplicate: (files) =>
        // Each copy's design is copied from its original in Convex (convex/docClone.ts), scheduled by the mutation.
        void duplicateFiles({ fileIds: ids(files) }).then(
          () => notify(files.length === 1 ? "Duplicated" : `Duplicated ${files.length} files`),
          fail,
        ),
      toggleFavorite: (file) =>
        void toggleFavorite({ fileId: file._id }).then(
          (on) => notify(on ? "Added to favorites" : "Removed from favorites"),
          fail,
        ),
      move: (files, folderId, folderName) =>
        void moveFiles({ fileIds: ids(files), folderId }).then(
          () => notify(files.length === 1 ? `Moved to ${folderName}` : `Moved ${files.length} files to ${folderName}`),
          fail,
        ),
      archive: (files) => void archive(files),
      unarchive: (files) =>
        void unarchiveFiles({ fileIds: ids(files) }).then(
          () => notify(files.length === 1 ? "Unarchived" : `Unarchived ${files.length} files`),
          fail,
        ),
      remove: (files) => setDeleting(files),
      newFolder: (parentId, files) => setFolderParent({ parentId, files }),
      newProject: (parentId) => setProjectDialog({ parentId }),
      editProject: (project) => setProjectDialog({ project }),
      moveFolder: (folder, parentId, parentName) =>
        void moveFolder({ folderId: folder._id, parentId }).then(
          () => notify(`Moved ${folder.name} to ${parentName}`),
          fail,
        ),
      renameFolder: (folder) => setRenaming({ kind: "folder", folder }),
      removeFolder: (folder) =>
        void removeFolder({ folderId: folder._id }).then(() => notify(`Deleted ${folder.name}`), fail),
      transfer: (files, mode) => setTransferring({ files, mode }),
    };
  }, [
    navigate,
    notify,
    createFile,
    duplicateFiles,
    toggleFavorite,
    moveFiles,
    archiveFiles,
    unarchiveFiles,
    removeFolder,
    moveFolder,
  ]);

  // The files leave the page as the dialog closes; a refusal brings them back and says why.
  function confirmDelete() {
    if (!deleting) return;
    const files = deleting;
    setDeleting(null);
    void removeFiles({ fileIds: files.map((file) => file._id) }).then(
      () => notify(files.length === 1 ? "Deleted" : `Deleted ${files.length} files`),
      fail,
    );
  }

  const one = deleting?.length === 1;

  return (
    <ActionsContext.Provider value={actions}>
      {children}
      {transferring && <TransferDialog {...transferring} onClose={() => setTransferring(null)} />}
      {projectDialog && (
        <ProjectDialog
          {...projectDialog}
          onClose={() => setProjectDialog(null)}
          onCreated={(folderId) => void navigate({ to: "/files/$folderId", params: { folderId } })}
        />
      )}

      <NameDialog
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
        title={renaming?.kind === "folder" ? "Rename folder" : "Rename file"}
        label="Name"
        initial={renaming?.kind === "folder" ? renaming.folder.name : (renaming?.file.name ?? "")}
        submitLabel="Save"
        // The new name shows as the dialog closes (a file's at once, optimistic.ts); a refusal is a toast.
        onSubmit={async (name) => {
          if (!renaming) return;
          setRenaming(null);
          if (renaming.kind === "file") void renameFile({ fileId: renaming.file._id, name }).catch(fail);
          else void renameFolder({ folderId: renaming.folder._id, name }).catch(fail);
        }}
      />

      <NameDialog
        open={folderParent !== null}
        onOpenChange={(open) => !open && setFolderParent(null)}
        title="New folder"
        label="Folder name"
        initial=""
        placeholder="Clients"
        submitLabel="Create folder"
        onSubmit={async (name) => {
          const folderId = await createFolder({ name, parentId: folderParent?.parentId });
          const files = folderParent?.files;
          setFolderParent(null);
          // From Move to: the files go in, and the page stays where it was.
          if (files?.length) actions.move(files, folderId, name);
          else await navigate({ to: "/files/$folderId", params: { folderId } });
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={one ? `Delete ${deleting?.[0]?.name}?` : `Delete ${deleting?.length ?? 0} files?`}
        body={
          one
            ? `${deleting?.[0]?.name} will be gone for everyone. Archive it instead if you might need it.`
            : `${names(deleting ?? [])} will be gone for everyone. Archive them instead if you might need them.`
        }
        confirmLabel={one ? "Delete file" : "Delete files"}
        onConfirm={confirmDelete}
        secondary={{
          label: "Archive instead",
          onClick: () => {
            if (deleting) actions.archive(deleting);
            setDeleting(null);
          },
        }}
      />
    </ActionsContext.Provider>
  );
}

function NameDialog({
  open,
  onOpenChange,
  title,
  label,
  initial,
  placeholder,
  submitLabel,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  label: string;
  initial: string;
  placeholder?: string;
  submitLabel: string;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastInitial, setLastInitial] = useState<string | null>(null);

  // Reset the field each time the dialog opens for a new item.
  if (open && lastInitial !== initial) {
    setLastInitial(initial);
    setName(initial);
    setError(null);
  }
  if (!open && lastInitial !== null) setLastInitial(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit(name);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      width={380}
      onSubmit={submit}
      actions={
        <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
          {submitLabel}
        </Button>
      }
    >
      <Field label={label} htmlFor="name-field" error={error}>
        <Input
          id="name-field"
          autoFocus
          maxLength={120}
          value={name}
          placeholder={placeholder}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
    </Modal>
  );
}
