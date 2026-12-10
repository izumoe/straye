import type { Hocuspocus } from "@hocuspocus/server";
import { applyPublication, CanvasDoc, catchUpRenames, pagePublication, ShellDoc } from "@straye/doc";
import { installDocEngines } from "@straye/doc/engines";
import * as Y from "yjs";
import type { Db } from "../db/types.ts";

installDocEngines();

export function docKey(fileId: string, docName: string): string {
  return docName === "shell" ? `file:${fileId}:shell` : `file:${fileId}:page:${docName}`;
}

export function loadSqliteDoc(db: Db, fileId: string, docName: string): Y.Doc {
  const ydoc = new Y.Doc();
  const row = db.get<{ state: Uint8Array }>("SELECT state FROM yjs_docs WHERE file_id = ? AND doc_name = ?", [
    fileId,
    docName,
  ]);
  if (row) {
    Y.applyUpdate(ydoc, new Uint8Array(row.state));
  } else if (docName === "shell") {
    const writer = new CanvasDoc(new Y.Doc(), { shell: new ShellDoc(ydoc), origin: "init" });
    writer.ensurePage();
    writer.dispose();
  }
  return ydoc;
}

export function saveSqliteDoc(db: Db, fileId: string, docName: string, ydoc: Y.Doc, by?: string): void {
  const now = Date.now();
  const state = Y.encodeStateAsUpdate(ydoc);
  db.transaction(() => {
    db.run(
      "INSERT INTO yjs_docs (file_id, doc_name, state, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(file_id, doc_name) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at",
      [fileId, docName, state, now],
    );
    if (by) {
      db.run("UPDATE files SET last_edited_at = ?, last_edited_by = ? WHERE id = ?", [now, by, fileId]);
    }
  });
}

export async function readDocState(
  deps: { db: Db; hocuspocus?: Hocuspocus },
  fileId: string,
  docName: string,
): Promise<Uint8Array> {
  if (deps.hocuspocus) {
    const conn = await deps.hocuspocus.openDirectConnection(docKey(fileId, docName), {});
    try {
      if (!conn.document) throw new Error("Document unavailable");
      return Y.encodeStateAsUpdate(conn.document);
    } finally {
      await conn.disconnect();
    }
  }
  const ydoc = loadSqliteDoc(deps.db, fileId, docName);
  try {
    return Y.encodeStateAsUpdate(ydoc);
  } finally {
    ydoc.destroy();
  }
}

export async function withLiveDoc<T>(
  deps: { db: Db; hocuspocus?: Hocuspocus },
  fileId: string,
  docName: string,
  by: string | undefined,
  fn: (ydoc: Y.Doc) => T | Promise<T>,
): Promise<T> {
  if (deps.hocuspocus) {
    const conn = await deps.hocuspocus.openDirectConnection(docKey(fileId, docName), by ? { userId: by } : {});
    try {
      let out!: T;
      await conn.transact((doc) => {
        const res = fn(doc);
        if (res instanceof Promise) {
          throw new Error("withLiveDoc callback inside transact must be synchronous");
        }
        out = res;
      });
      return out;
    } finally {
      await conn.disconnect();
    }
  }
  const ydoc = loadSqliteDoc(deps.db, fileId, docName);
  try {
    const out = await fn(ydoc);
    if (by !== undefined) saveSqliteDoc(deps.db, fileId, docName, ydoc, by);
    return out;
  } finally {
    ydoc.destroy();
  }
}

export async function applyUpdateToDoc(
  deps: { db: Db; hocuspocus?: Hocuspocus },
  fileId: string,
  docName: string,
  update: Uint8Array,
  by: string,
): Promise<void> {
  await withLiveDoc(deps, fileId, docName, by, (doc) => {
    Y.applyUpdate(doc, update, by);
  });
}

export async function publishPage(
  deps: { db: Db; hocuspocus?: Hocuspocus },
  fileId: string,
  pageId: string,
): Promise<boolean> {
  const shellState = await readDocState(deps, fileId, "shell");
  const shellYdoc = new Y.Doc();
  Y.applyUpdate(shellYdoc, shellState);
  const shellDoc = new ShellDoc(shellYdoc);
  if (!shellDoc.pages().some((p) => p.id === pageId)) {
    shellYdoc.destroy();
    return false;
  }

  const pageState = await readDocState(deps, fileId, pageId);
  const pageYdoc = new Y.Doc();
  Y.applyUpdate(pageYdoc, pageState);

  const page = new CanvasDoc(pageYdoc, { shell: shellDoc, pageId, origin: "renames" });
  try {
    const pageChanges: Uint8Array[] = [];
    const shellChanges: Uint8Array[] = [];
    const onPage = (u: Uint8Array) => pageChanges.push(u);
    const onShell = (u: Uint8Array) => shellChanges.push(u);
    pageYdoc.on("update", onPage);
    shellYdoc.on("update", onShell);
    catchUpRenames(page);
    applyPublication(shellDoc, pageId, pagePublication(shellDoc, page, pageId), "publish");
    pageYdoc.off("update", onPage);
    shellYdoc.off("update", onShell);

    if (pageChanges.length > 0) {
      await applyUpdateToDoc(deps, fileId, pageId, Y.mergeUpdates(pageChanges), "system");
    }
    if (shellChanges.length > 0) {
      await applyUpdateToDoc(deps, fileId, "shell", Y.mergeUpdates(shellChanges), "system");
    }
    return true;
  } finally {
    page.dispose();
    pageYdoc.destroy();
    shellYdoc.destroy();
  }
}
