import { api, type FileView, type Id } from "~/lib/api";
import type { RpcRef } from "~/lib/rpc";

export interface OptimisticLocalStore {
  getQuery<Args, Result>(query: RpcRef<Args, Result>, args?: Args): Result | undefined;
  getAllQueries<Args, Result>(query: RpcRef<Args, Result>): Array<{ args: Args; value: Result | undefined }>;
  setQuery<Args, Result>(query: RpcRef<Args, Result>, args: Args, value: Result | undefined): void;
}

// What the dashboard shows the moment a file action is taken, before the server answers. Convex applies these to the
// queries already loaded in the tab and drops them when the mutation's own result arrives (or it fails, which puts
// everything back as it was), so they only need to be a good guess of what the server will send.

/** Every loaded query that lists files the way the dashboard shows them. */
const LISTS = [api.files.recents, api.files.inFolder, api.files.search, api.files.archived] as const;

/** Rewrites every loaded file list (and the editor's file lookup) with `change`; null drops the file from lists. */
function eachFile(store: OptimisticLocalStore, change: (file: FileView) => FileView | null) {
  for (const query of LISTS) {
    for (const { args, value } of store.getAllQueries(query)) {
      if (!value) continue;
      store.setQuery(
        query,
        args,
        value.flatMap((file) => {
          const next = change(file);
          return next ? [next] : [];
        }),
      );
    }
  }
  for (const { args, value } of store.getAllQueries(api.files.get)) {
    if (!value) continue;
    const next = change(value);
    // A file gone from the lists still opens in the editor (archived ones say so), so the lookup keeps it.
    if (next) store.setQuery(api.files.get, args, next);
  }
}

/** The file as some loaded query already shows it. */
function findFile(store: OptimisticLocalStore, fileId: Id<"files">): FileView | undefined {
  for (const query of LISTS) {
    for (const { value } of store.getAllQueries(query)) {
      const file = value?.find((row) => row._id === fileId);
      if (file) return file;
    }
  }
  for (const { value } of store.getAllQueries(api.files.get)) if (value?._id === fileId) return value;
  return undefined;
}

export function renameFile(store: OptimisticLocalStore, { fileId, name }: { fileId: Id<"files">; name: string }) {
  const trimmed = name.trim();
  if (!trimmed) return;
  eachFile(store, (file) => (file._id === fileId ? { ...file, name: trimmed } : file));
  for (const { args, value } of store.getAllQueries(api.favorites.list)) {
    if (!value) continue;
    store.setQuery(
      api.favorites.list,
      args,
      value.map((row) => (row.fileId === fileId ? { ...row, name: trimmed } : row)),
    );
  }
}

export function toggleFavorite(store: OptimisticLocalStore, { fileId }: { fileId: Id<"files"> }) {
  const file = findFile(store, fileId);
  // Nothing loaded says whether it is a favorite now, so there is nothing safe to flip.
  if (!file) return;
  const on = !file.isFavorite;
  eachFile(store, (row) => (row._id === fileId ? { ...row, isFavorite: on } : row));
  for (const { args, value } of store.getAllQueries(api.favorites.list)) {
    if (!value) continue;
    const rest = value.filter((row) => row.fileId !== fileId);
    // The sidebar lists favorites oldest first, so a new one goes at the end.
    store.setQuery(api.favorites.list, args, on ? [...rest, { fileId, name: file.name }] : rest);
  }
}

/** Archived and deleted files leave Recents, Files and the sidebar's favorites at once. */
function leaveLists(store: OptimisticLocalStore, fileIds: Id<"files">[], archivedAt: number | null) {
  const gone = new Set<string>(fileIds);
  for (const query of [api.files.recents, api.files.inFolder] as const) {
    for (const { args, value } of store.getAllQueries(query)) {
      if (!value) continue;
      store.setQuery(
        query,
        args,
        value.filter((file) => !gone.has(file._id)),
      );
    }
  }
  for (const { args, value } of store.getAllQueries(api.favorites.list)) {
    if (!value) continue;
    store.setQuery(
      api.favorites.list,
      args,
      value.filter((row) => !gone.has(row.fileId)),
    );
  }
  // Search shows archived files too (it says so), so an archived one stays there marked; a deleted one goes.
  for (const { args, value } of store.getAllQueries(api.files.search)) {
    if (!value) continue;
    store.setQuery(
      api.files.search,
      args,
      value.flatMap((file) => {
        if (!gone.has(file._id)) return [file];
        return archivedAt === null ? [] : [{ ...file, archivedAt }];
      }),
    );
  }
}

/** Live files leaving (or joining, with `by` 1) their folders: the folder tiles' counts follow. */
function recount(store: OptimisticLocalStore, files: FileView[], by: 1 | -1) {
  const counts = new Map<string, number>();
  for (const file of files)
    if (file.folderId && !file.isScratchpad) counts.set(file.folderId, (counts.get(file.folderId) ?? 0) + by);
  if (counts.size === 0) return;
  for (const { args, value } of store.getAllQueries(api.folders.all)) {
    if (!value) continue;
    store.setQuery(
      api.folders.all,
      args,
      value.map((folder) => {
        const change = counts.get(folder._id);
        return change ? { ...folder, fileCount: Math.max(0, folder.fileCount + change) } : folder;
      }),
    );
  }
}

/** The loaded files among `fileIds`, as some query shows them. */
function findFiles(store: OptimisticLocalStore, fileIds: Id<"files">[]): FileView[] {
  return fileIds.flatMap((fileId) => {
    const file = findFile(store, fileId);
    return file ? [file] : [];
  });
}

/** The signed-in person's first name, as the server writes it on files they make or archive. */
function myName(store: OptimisticLocalStore): string {
  const me = store.getQuery(api.auth.me, {});
  return me?.name.split(" ")[0] ?? me?.name ?? "You";
}

export function archiveFiles(store: OptimisticLocalStore, { fileIds }: { fileIds: Id<"files">[] }) {
  const now = Date.now();
  const files = findFiles(store, fileIds).filter((file) => file.archivedAt === null && !file.isScratchpad);
  leaveLists(store, fileIds, now);
  recount(store, files, -1);
  // The Archive lists the newest first.
  const archivedByName = myName(store);
  const arriving = files.map((file) => ({ ...file, archivedAt: now, archivedByName }));
  for (const { args, value } of store.getAllQueries(api.files.archived)) {
    if (!value) continue;
    const gone = new Set<string>(fileIds);
    store.setQuery(api.files.archived, args, [...arriving, ...value.filter((file) => !gone.has(file._id))]);
  }
}

/** Unarchived files leave the Archive and are back in their folder (and marked live in search) at once. */
export function unarchiveFiles(store: OptimisticLocalStore, { fileIds }: { fileIds: Id<"files">[] }) {
  const back = new Set<string>(fileIds);
  const files: FileView[] = [];
  for (const { args, value } of store.getAllQueries(api.files.archived)) {
    if (!value) continue;
    for (const file of value) if (back.has(file._id) && !files.some((row) => row._id === file._id)) files.push(file);
    store.setQuery(
      api.files.archived,
      args,
      value.filter((file) => !back.has(file._id)),
    );
  }
  for (const file of findFiles(store, fileIds)) if (!files.some((row) => row._id === file._id)) files.push(file);
  const live = files.map((file) => ({ ...file, archivedAt: null, archivedByName: null }));
  for (const { args, value } of store.getAllQueries(api.files.inFolder)) {
    if (!value) continue;
    const here = args.folderId ?? null;
    const arrivals = live.filter((file) => file.folderId === here && !value.some((row) => row._id === file._id));
    if (arrivals.length)
      store.setQuery(
        api.files.inFolder,
        args,
        [...value, ...arrivals].sort((a, b) => a.createdAt - b.createdAt),
      );
  }
  for (const { args, value } of store.getAllQueries(api.files.search)) {
    if (!value) continue;
    store.setQuery(
      api.files.search,
      args,
      value.map((file) => (back.has(file._id) ? { ...file, archivedAt: null, archivedByName: null } : file)),
    );
  }
  recount(store, live, 1);
}

export function removeFiles(store: OptimisticLocalStore, { fileIds }: { fileIds: Id<"files">[] }) {
  recount(
    store,
    findFiles(store, fileIds).filter((file) => file.archivedAt === null),
    -1,
  );
  leaveLists(store, fileIds, null);
  const gone = new Set<string>(fileIds);
  for (const { args, value } of store.getAllQueries(api.files.archived)) {
    if (!value) continue;
    store.setQuery(
      api.files.archived,
      args,
      value.filter((file) => !gone.has(file._id)),
    );
  }
}

/**
 * Moved files leave the folder they were in and join the one they went to, if it is loaded; everywhere else they
 * show their new place, and the folder tiles' counts follow.
 */
export function moveFiles(
  store: OptimisticLocalStore,
  { fileIds, folderId }: { fileIds: Id<"files">[]; folderId?: Id<"folders"> },
) {
  const target = folderId ?? null;
  const moving = new Set<string>(fileIds);
  const moved: FileView[] = [];
  const from = new Map<Id<"folders">, number>();
  for (const fileId of moving) {
    const file = findFile(store, fileId as Id<"files">);
    if (!file || file.isScratchpad || file.folderId === target) continue;
    moved.push({ ...file, folderId: target });
    if (file.folderId) from.set(file.folderId, (from.get(file.folderId) ?? 0) + 1);
  }
  if (moved.length === 0) return;

  for (const { args, value } of store.getAllQueries(api.files.inFolder)) {
    if (!value) continue;
    const here = args.folderId ?? null;
    const stay = value.filter((file) => !moving.has(file._id));
    if (here !== target) {
      store.setQuery(api.files.inFolder, args, stay);
      continue;
    }
    // The server lists a folder in the order its files were made.
    const arrivals = moved.filter((file) => !stay.some((row) => row._id === file._id));
    store.setQuery(
      api.files.inFolder,
      args,
      [...stay, ...arrivals].sort((a, b) => a.createdAt - b.createdAt),
    );
  }
  const place = (file: FileView) => (moving.has(file._id) && !file.isScratchpad ? { ...file, folderId: target } : file);
  for (const query of [api.files.recents, api.files.search] as const) {
    for (const { args, value } of store.getAllQueries(query)) {
      if (value) store.setQuery(query, args, value.map(place));
    }
  }
  for (const { args, value } of store.getAllQueries(api.files.get)) {
    if (value) store.setQuery(api.files.get, args, place(value));
  }
  for (const { args, value } of store.getAllQueries(api.folders.all)) {
    if (!value) continue;
    store.setQuery(
      api.folders.all,
      args,
      value.map((folder) => {
        const out = from.get(folder._id) ?? 0;
        const into = folder._id === target ? moved.length : 0;
        return out || into ? { ...folder, fileCount: Math.max(0, folder.fileCount - out + into) } : folder;
      }),
    );
  }
}

// ---- New files: placeholders until the server's own rows arrive ----

/** An id for a row the server hasn't made yet. Never sent anywhere: the server's answer replaces the row. */
const pendingId = <Table extends "files" | "folders">() => `pending-${crypto.randomUUID()}` as Id<Table>;

/** Whether a row is a placeholder shown ahead of the server (pages don't link one anywhere). */
export const isPending = (id: string) => id.startsWith("pending-");

const cleanName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 120);

function placeholder(store: OptimisticLocalStore, fields: Partial<FileView> & { name: string }): FileView {
  const now = Date.now();
  return {
    _id: pendingId<"files">(),
    folderId: null,
    createdAt: now,
    lastEditedAt: now,
    lastOpenedAt: now,
    createdByName: myName(store),
    archivedAt: null,
    archivedByName: null,
    isScratchpad: false,
    isFavorite: false,
    thumbnailUrl: null,
    thumbnailAt: null,
    thumbnailFormat: 1,
    lastEditor: null,
    ...fields,
  };
}

/** New files go to the top of Recents (under the Scratchpad, which leads) and at the end of their folder. */
function addFiles(store: OptimisticLocalStore, files: FileView[]) {
  if (files.length === 0) return;
  for (const { args, value } of store.getAllQueries(api.files.recents)) {
    if (!value) continue;
    const scratchpads = value.filter((file) => file.isScratchpad);
    const rest = value.filter((file) => !file.isScratchpad);
    store.setQuery(api.files.recents, args, [...scratchpads, ...files, ...rest]);
  }
  for (const { args, value } of store.getAllQueries(api.files.inFolder)) {
    if (!value) continue;
    const here = args.folderId ?? null;
    const arrivals = files.filter((file) => file.folderId === here);
    if (arrivals.length) store.setQuery(api.files.inFolder, args, [...value, ...arrivals]);
  }
  recount(store, files, 1);
}

export function createFile(
  store: OptimisticLocalStore,
  { folderId, name }: { folderId?: Id<"folders">; name?: string },
) {
  addFiles(store, [
    placeholder(store, { name: name === undefined ? "Untitled" : cleanName(name), folderId: folderId ?? null }),
  ]);
}

/** Each copy shows as "<name> copy" next to its original, with the original's thumbnail, until it is made. */
export function duplicateFiles(store: OptimisticLocalStore, { fileIds }: { fileIds: Id<"files">[] }) {
  addFiles(
    store,
    findFiles(store, fileIds).map((file) =>
      placeholder(store, {
        name: cleanName(`${file.name} copy`),
        folderId: file.isScratchpad ? null : file.folderId,
        thumbnailUrl: file.thumbnailUrl,
        thumbnailAt: file.thumbnailAt,
        thumbnailFormat: file.thumbnailFormat,
      }),
    ),
  );
}

// ---- Folders ----

type FolderLists = {
  all: {
    _id: Id<"folders">;
    name: string;
    parentId: Id<"folders"> | null;
    fileCount?: number;
    isProject?: boolean;
    domain?: string | null;
    imageUrl?: string | null;
    createdAt?: number;
  };
  summary: {
    _id: Id<"folders">;
    name: string;
    parentId: Id<"folders"> | null;
    isProject?: boolean;
    domain?: string | null;
    imageUrl?: string | null;
    createdAt?: number;
  };
};

/** Rewrites every loaded folder list (Files' folders, the catalog, the sidebar's projects); null drops a folder. */
function eachFolder(
  store: OptimisticLocalStore,
  change: <Folder extends FolderLists["summary"]>(folder: Folder) => Folder | null,
) {
  const apply = <Folder extends FolderLists["summary"]>(folders: Folder[]) =>
    folders.flatMap((folder) => {
      const next = change(folder);
      return next ? [next] : [];
    });
  for (const { args, value } of store.getAllQueries(api.folders.all))
    if (value) store.setQuery(api.folders.all, args, apply(value));
  for (const { args, value } of store.getAllQueries(api.folders.catalog))
    if (value) store.setQuery(api.folders.catalog, args, apply(value));
  for (const { args, value } of store.getAllQueries(api.folders.projectShortlist))
    if (value) store.setQuery(api.folders.projectShortlist, args, { ...value, projects: apply(value.projects) });
}

export function createFolder(
  store: OptimisticLocalStore,
  { name, parentId }: { name: string; parentId?: Id<"folders"> },
) {
  const clean = cleanName(name);
  if (!clean) return;
  const folder: FolderLists["summary"] = {
    _id: pendingId<"folders">(),
    name: clean,
    isProject: false,
    domain: null,
    imageUrl: null,
    parentId: parentId ?? null,
    createdAt: Date.now(),
  };
  // Files lists folders by name.
  for (const { args, value } of store.getAllQueries(api.folders.all)) {
    if (!value) continue;
    store.setQuery(
      api.folders.all,
      args,
      [...value, { ...folder, fileCount: 0 }].sort((a, b) => a.name.localeCompare(b.name)),
    );
  }
  for (const { args, value } of store.getAllQueries(api.folders.catalog))
    if (value) store.setQuery(api.folders.catalog, args, [...value, folder]);
}

export function renameFolder(
  store: OptimisticLocalStore,
  { folderId, name }: { folderId: Id<"folders">; name: string },
) {
  const clean = cleanName(name);
  if (!clean) return;
  eachFolder(store, (folder) => (folder._id === folderId ? { ...folder, name: clean } : folder));
}

/** A project's details edited: its new name shows everywhere at once (the domain once the server has checked it). */
export function updateProject(
  store: OptimisticLocalStore,
  { folderId, name }: { folderId: Id<"folders">; name: string },
) {
  renameFolder(store, { folderId, name });
}

export function removeFolder(store: OptimisticLocalStore, { folderId }: { folderId: Id<"folders"> }) {
  eachFolder(store, (folder) => (folder._id === folderId ? null : folder));
}

export function moveFolder(
  store: OptimisticLocalStore,
  { folderId, parentId }: { folderId: Id<"folders">; parentId?: Id<"folders"> },
) {
  if (folderId === parentId) return;
  eachFolder(store, (folder) => (folder._id === folderId ? { ...folder, parentId: parentId ?? null } : folder));
}
