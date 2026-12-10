import { describe, expect, it } from "vitest";
import { api, type FileView, type Id } from "~/lib/api";
import type { RpcRef } from "~/lib/rpc";
import {
  archiveFiles,
  createFile,
  createFolder,
  duplicateFiles,
  isPending,
  moveFiles,
  moveFolder,
  type OptimisticLocalStore,
  removeFiles,
  removeFolder,
  renameFile,
  renameFolder,
  toggleFavorite,
  unarchiveFiles,
} from "./optimistic";

/** The loaded queries of a tab, as an optimistic update store sees them. */
function fakeStore() {
  // biome-ignore lint/suspicious/noExplicitAny: test fake for heterogeneous RPC queries
  const rows = new Map<string, { name: string; args: Record<string, any>; value: any }>();
  const refName = (query: RpcRef<unknown, unknown>) => `${query.module}:${query.fn}`;
  // biome-ignore lint/suspicious/noExplicitAny: test fake
  const key = (query: RpcRef<any, any>, args: Record<string, any>) => `${refName(query)}|${JSON.stringify(args)}`;
  const store = {
    // biome-ignore lint/suspicious/noExplicitAny: test fake
    getQuery: (query: RpcRef<any, any>, args: Record<string, any> = {}) => rows.get(key(query, args))?.value,
    // biome-ignore lint/suspicious/noExplicitAny: test fake
    getAllQueries: (query: RpcRef<any, any>) => [...rows.values()].filter((row) => row.name === refName(query)),
    // biome-ignore lint/suspicious/noExplicitAny: test fake
    setQuery: (query: RpcRef<any, any>, args: Record<string, any>, value: any) =>
      rows.set(key(query, args), { name: refName(query), args, value }),
  };
  return {
    store: store as unknown as OptimisticLocalStore,
    // biome-ignore lint/suspicious/noExplicitAny: test fake
    load: (query: RpcRef<any, any>, args: Record<string, any>, value: any) => store.setQuery(query, args, value),
    // biome-ignore lint/suspicious/noExplicitAny: test fake
    read: <T>(query: RpcRef<any, any>, args: Record<string, any> = {}) => store.getQuery(query, args) as T,
  };
}

const fileId = (n: number) => `file${n}` as Id<"files">;
const folderId = (n: number) => `folder${n}` as Id<"folders">;

function file(n: number, extra: Partial<FileView> = {}): FileView {
  return {
    _id: fileId(n),
    name: `File ${n}`,
    folderId: null,
    createdAt: n,
    lastEditedAt: n,
    lastOpenedAt: null,
    createdByName: "Tamsin",
    archivedAt: null,
    archivedByName: null,
    isScratchpad: false,
    isFavorite: false,
    thumbnailUrl: null,
    thumbnailAt: null,
    thumbnailFormat: 1,
    lastEditor: null,
    ...extra,
  };
}

describe("optimistic file actions", () => {
  it("rename the file everywhere it is shown, favorites included", () => {
    const { store, load, read } = fakeStore();
    load(api.files.recents, {}, [file(1), file(2)]);
    load(api.files.get, { fileId: fileId(1) }, file(1));
    load(api.favorites.list, {}, [{ fileId: fileId(1), name: "File 1" }]);
    renameFile(store, { fileId: fileId(1), name: "  Brief " });
    expect(read<FileView[]>(api.files.recents).map((row) => row.name)).toEqual(["Brief", "File 2"]);
    expect(read<FileView>(api.files.get, { fileId: fileId(1) }).name).toBe("Brief");
    expect(read<{ name: string }[]>(api.favorites.list)).toEqual([{ fileId: fileId(1), name: "Brief" }]);
  });

  it("flip a favorite and add it at the end of the sidebar's list, or take it off", () => {
    const { store, load, read } = fakeStore();
    load(api.files.inFolder, {}, [file(1), file(2, { isFavorite: true })]);
    load(api.favorites.list, {}, [{ fileId: fileId(2), name: "File 2" }]);
    toggleFavorite(store, { fileId: fileId(1) });
    expect(read<FileView[]>(api.files.inFolder).map((row) => row.isFavorite)).toEqual([true, true]);
    expect(read<{ fileId: string }[]>(api.favorites.list).map((row) => row.fileId)).toEqual([fileId(2), fileId(1)]);
    toggleFavorite(store, { fileId: fileId(2) });
    expect(read<{ fileId: string }[]>(api.favorites.list).map((row) => row.fileId)).toEqual([fileId(1)]);
  });

  it("take archived files out of Recents and Files but keep them in search, marked", () => {
    const { store, load, read } = fakeStore();
    load(api.files.recents, {}, [file(1), file(2)]);
    load(api.files.search, { q: "file" }, [file(1), file(2)]);
    archiveFiles(store, { fileIds: [fileId(1)] });
    expect(read<FileView[]>(api.files.recents).map((row) => row._id)).toEqual([fileId(2)]);
    const search = read<FileView[]>(api.files.search, { q: "file" });
    expect(search.map((row) => row.archivedAt !== null)).toEqual([true, false]);
  });

  it("move files between loaded folders, in creation order, and follow the counts", () => {
    const { store, load, read } = fakeStore();
    load(api.files.inFolder, {}, [file(3)]);
    load(api.files.inFolder, { folderId: folderId(1) }, [
      file(1, { folderId: folderId(1) }),
      file(5, { folderId: folderId(1) }),
    ]);
    load(api.folders.all, {}, [
      { _id: folderId(1), name: "Clients", fileCount: 2 },
      { _id: folderId(2), name: "Empty", fileCount: 0 },
    ]);
    moveFiles(store, { fileIds: [fileId(3)], folderId: folderId(1) });
    expect(read<FileView[]>(api.files.inFolder).map((row) => row._id)).toEqual([]);
    const clients = read<FileView[]>(api.files.inFolder, { folderId: folderId(1) });
    expect(clients.map((row) => row._id)).toEqual([fileId(1), fileId(3), fileId(5)]);
    expect(clients[1]?.folderId).toBe(folderId(1));
    expect(read<{ fileCount: number }[]>(api.folders.all).map((row) => row.fileCount)).toEqual([3, 0]);

    moveFiles(store, { fileIds: [fileId(1)], folderId: folderId(2) });
    expect(read<{ fileCount: number }[]>(api.folders.all).map((row) => row.fileCount)).toEqual([2, 1]);
  });
});

describe("optimistic placeholders and folder actions", () => {
  const folder = (n: number, extra: Record<string, unknown> = {}) => ({
    _id: folderId(n),
    name: `Folder ${n}`,
    isProject: false,
    domain: null,
    imageUrl: null,
    parentId: null,
    createdAt: n,
    fileCount: 0,
    ...extra,
  });

  it("show a new file at the top of Recents, under the Scratchpad, and at the end of its folder", () => {
    const { store, load, read } = fakeStore();
    load(api.auth.me, {}, { name: "Tamsin Gray" });
    load(api.files.recents, {}, [file(9, { isScratchpad: true }), file(1)]);
    load(api.files.inFolder, { folderId: folderId(1) }, [file(2, { folderId: folderId(1) })]);
    load(api.files.inFolder, {}, [file(3)]);
    load(api.folders.all, {}, [folder(1, { fileCount: 1 })]);
    createFile(store, { folderId: folderId(1) });
    const recents = read<FileView[]>(api.files.recents);
    expect(recents.map((row) => row.name)).toEqual(["File 9", "Untitled", "File 1"]);
    expect(isPending(recents[1]?._id ?? "")).toBe(true);
    expect(recents[1]?.createdByName).toBe("Tamsin");
    expect(read<FileView[]>(api.files.inFolder, { folderId: folderId(1) }).map((row) => row.name)).toEqual([
      "File 2",
      "Untitled",
    ]);
    expect(read<FileView[]>(api.files.inFolder).map((row) => row.name)).toEqual(["File 3"]);
    expect(read<{ fileCount: number }[]>(api.folders.all)[0]?.fileCount).toBe(2);
  });

  it("show each duplicate as a placeholder copy beside its original, with its thumbnail", () => {
    const { store, load, read } = fakeStore();
    load(api.files.inFolder, {}, [file(1, { thumbnailUrl: "https://example.com/1.png" }), file(2)]);
    duplicateFiles(store, { fileIds: [fileId(1)] });
    const files = read<FileView[]>(api.files.inFolder);
    expect(files.map((row) => row.name)).toEqual(["File 1", "File 2", "File 1 copy"]);
    expect(files[2]?.thumbnailUrl).toBe("https://example.com/1.png");
    expect(isPending(files[2]?._id ?? "")).toBe(true);
  });

  it("move archived files to the Archive and bring unarchived ones back to their folder", () => {
    const { store, load, read } = fakeStore();
    load(api.files.inFolder, { folderId: folderId(1) }, [
      file(1, { folderId: folderId(1) }),
      file(2, { folderId: folderId(1) }),
    ]);
    load(api.files.archived, {}, [file(5, { archivedAt: 5 })]);
    load(api.folders.all, {}, [folder(1, { fileCount: 2 })]);
    archiveFiles(store, { fileIds: [fileId(1)] });
    expect(read<FileView[]>(api.files.archived).map((row) => row._id)).toEqual([fileId(1), fileId(5)]);
    expect(read<{ fileCount: number }[]>(api.folders.all)[0]?.fileCount).toBe(1);

    unarchiveFiles(store, { fileIds: [fileId(1)] });
    expect(read<FileView[]>(api.files.archived).map((row) => row._id)).toEqual([fileId(5)]);
    const back = read<FileView[]>(api.files.inFolder, { folderId: folderId(1) });
    expect(back.map((row) => row._id)).toEqual([fileId(1), fileId(2)]);
    expect(back[0]?.archivedAt).toBeNull();
    expect(read<{ fileCount: number }[]>(api.folders.all)[0]?.fileCount).toBe(2);
  });

  it("take deleted files out of every list and their folder's count", () => {
    const { store, load, read } = fakeStore();
    load(api.files.inFolder, { folderId: folderId(1) }, [file(1, { folderId: folderId(1) })]);
    load(api.folders.all, {}, [folder(1, { fileCount: 1 })]);
    removeFiles(store, { fileIds: [fileId(1)] });
    expect(read<FileView[]>(api.files.inFolder, { folderId: folderId(1) })).toEqual([]);
    expect(read<{ fileCount: number }[]>(api.folders.all)[0]?.fileCount).toBe(0);
  });

  it("add, rename, move and delete folders in Files, the catalog and the sidebar's projects", () => {
    const { store, load, read } = fakeStore();
    load(api.folders.all, {}, [folder(1, { name: "Clients" }), folder(2, { name: "Work", isProject: true })]);
    load(api.folders.catalog, {}, [folder(1, { name: "Clients" }), folder(2, { name: "Work", isProject: true })]);
    load(
      api.folders.projectShortlist,
      { search: "" },
      { projects: [folder(2, { name: "Work", isProject: true })], hasMore: false },
    );

    createFolder(store, { name: " Archive  2024 " });
    expect(read<{ name: string }[]>(api.folders.all).map((row) => row.name)).toEqual([
      "Archive 2024",
      "Clients",
      "Work",
    ]);
    expect(read<{ name: string }[]>(api.folders.catalog).map((row) => row.name)).toContain("Archive 2024");

    renameFolder(store, { folderId: folderId(2), name: "Studio" });
    expect(read<{ projects: { name: string }[] }>(api.folders.projectShortlist, { search: "" }).projects[0]?.name).toBe(
      "Studio",
    );

    moveFolder(store, { folderId: folderId(1), parentId: folderId(2) });
    expect(
      read<{ _id: string; parentId: string | null }[]>(api.folders.all).find((row) => row._id === folderId(1))
        ?.parentId,
    ).toBe(folderId(2));

    removeFolder(store, { folderId: folderId(2) });
    expect(read<{ _id: string }[]>(api.folders.catalog).map((row) => row._id)).not.toContain(folderId(2));
    expect(read<{ projects: unknown[] }>(api.folders.projectShortlist, { search: "" }).projects).toEqual([]);
  });
});
