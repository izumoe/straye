import { Hocuspocus } from "@hocuspocus/server";
import { CanvasDoc, ShellDoc } from "@straye/doc";
import { installDocEngines } from "@straye/doc/engines";
import * as Y from "yjs";
import { readSessionTokenFromHeaders } from "../auth/routes.ts";
import type { Db } from "../db/types.ts";
import { authenticateDocAccess, type DocAccess, parseDocName } from "./access.ts";

installDocEngines();

type YjsDocRow = {
  state: Uint8Array;
};

export interface SyncServerOptions {
  debounce?: number;
  maxDebounce?: number;
  roomSecret?: string;
}

export function createSyncServer(db: Db, options: SyncServerOptions = {}): Hocuspocus {
  return new Hocuspocus({
    quiet: true,
    debounce: options.debounce ?? 200,
    maxDebounce: options.maxDebounce ?? 1_000,

    async onAuthenticate(data) {
      const target = parseDocName(data.documentName);
      if (!target) throw new Error("Invalid document name");
      const sessionToken =
        data.token?.trim() ||
        readSessionTokenFromHeaders(data.requestHeaders.cookie, data.requestHeaders.authorization);
      const access = authenticateDocAccess(db, { sessionToken, fileId: target.fileId, roomSecret: options.roomSecret });
      data.connectionConfig.readOnly = access.readOnly;
      return access;
    },

    async onLoadDocument(data) {
      const target = parseDocName(data.documentName);
      if (!target) throw new Error("Invalid document name");
      const row = db.get<YjsDocRow>("SELECT state FROM yjs_docs WHERE file_id = ? AND doc_name = ?", [
        target.fileId,
        target.docName,
      ]);
      if (row) {
        Y.applyUpdate(data.document, new Uint8Array(row.state));
        return data.document;
      }
      if (target.docName === "shell") {
        const writer = new CanvasDoc(new Y.Doc(), { shell: new ShellDoc(data.document), origin: "init" });
        writer.ensurePage();
        writer.dispose();
      }
      return data.document;
    },

    async onStoreDocument(data) {
      const target = parseDocName(data.documentName);
      if (!target) return;
      const now = Date.now();
      const state = Y.encodeStateAsUpdate(data.document);
      db.transaction(() => {
        db.run(
          "INSERT INTO yjs_docs (file_id, doc_name, state, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(file_id, doc_name) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at",
          [target.fileId, target.docName, state, now],
        );
        const access = data.context as DocAccess | undefined;
        if (access?.userId) {
          db.run("UPDATE files SET last_edited_at = ?, last_edited_by = ? WHERE id = ?", [
            now,
            access.userId,
            target.fileId,
          ]);
        }
      });
    },
  });
}
