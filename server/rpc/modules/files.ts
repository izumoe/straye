import { CanvasDoc, ShellDoc } from "@straye/doc";
import { installDocEngines } from "@straye/doc/engines";
import * as Y from "yjs";
import type { MemberRecord } from "../../auth/session.ts";
import { newId } from "../../db/ids.ts";
import type { Db } from "../../db/types.ts";
import {
  type Access,
  assetUrl,
  cleanFileName,
  type FileRow,
  requireFile,
  requireFolder,
  requireRole,
  visibleFile,
} from "../context.ts";
import { refuse } from "../errors.ts";
import { createPersonResolver } from "../people.ts";
import type { RpcHandler } from "../router.ts";

installDocEngines();

const MAX_BATCH = 100;
const RECENTS = 47;

function assertNotScratchpad(file: FileRow, action: string): void {
  if (file.is_scratchpad === 1) refuse(`Scratchpads can't be ${action}.`);
}

export function touchedAt(file: FileRow): number {
  return Math.max(file.last_opened_at ?? 0, file.last_edited_at);
}

export function buildSeedShellState(): Uint8Array {
  const ydoc = new Y.Doc();
  const writer = new CanvasDoc(new Y.Doc(), { shell: new ShellDoc(ydoc), origin: "init" });
  writer.ensurePage();
  writer.dispose();
  const state = Y.encodeStateAsUpdate(ydoc);
  ydoc.destroy();
  return state;
}

export function recordOpen(db: Db, access: Pick<Access, "userId" | "team">, fileId: string, at: number): void {
  db.run(
    "INSERT INTO opens (user_id, team_id, file_id, opened_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, file_id) DO UPDATE SET opened_at = excluded.opened_at",
    [access.userId, access.team.id, fileId, at],
  );
}

function toFileViews(db: Db, access: Access, files: FileRow[]) {
  if (files.length === 0) return [];
  const members = db.all<MemberRecord>("SELECT * FROM members WHERE team_id = ?", [access.team.id]);
  const names = new Map(members.map((m) => [m.user_id, m.name.split(" ")[0] ?? m.name]));
  const nameOf = (userId: string) => names.get(userId) ?? "Former member";
  const favRows = db.all<{ file_id: string }>("SELECT file_id FROM favorites WHERE user_id = ?", [access.userId]);
  const favorites = new Set(favRows.map((r) => r.file_id));
  const resolvePerson = createPersonResolver(db, access.team.id);

  return files.map((file) => {
    let lastEditor: { name: string; email: string | null; kind: "person" | "agent" } | null = null;
    if (file.last_edited_by) {
      const person = resolvePerson(file.last_edited_by);
      lastEditor = { name: person.name, email: person.email, kind: person.kind };
    }
    return {
      _id: file.id,
      name: file.name,
      folderId: file.folder_id ?? null,
      createdAt: file.created_at,
      lastEditedAt: file.last_edited_at,
      lastOpenedAt: file.last_opened_at ?? null,
      createdByName: nameOf(file.created_by),
      archivedAt: file.archived_at ?? null,
      archivedByName: file.archived_by ? nameOf(file.archived_by) : null,
      isScratchpad: file.is_scratchpad === 1,
      isFavorite: favorites.has(file.id),
      thumbnailUrl: file.thumbnail_key ? assetUrl(file.thumbnail_key) : null,
      thumbnailAt: file.thumbnail_at ?? null,
      thumbnailFormat: file.thumbnail_format ?? 1,
      lastEditor,
    };
  });
}

function batchFiles(ctx: { db: Db }, access: Access, fileIds: unknown): FileRow[] {
  if (!Array.isArray(fileIds) || fileIds.length === 0) refuse("Pick at least one file.");
  if (fileIds.length > MAX_BATCH) refuse(`Pick up to ${MAX_BATCH} files at a time.`);
  const out: FileRow[] = [];
  for (const id of new Set(fileIds.map(String))) {
    out.push(requireFile(ctx as never, access, id));
  }
  return out;
}

export const filesModule: Record<string, RpcHandler> = {
  get(ctx, args) {
    const access = requireRole(ctx, "guest");
    const file = visibleFile(ctx, access, String(args.fileId ?? ""));
    if (!file) return null;
    return toFileViews(ctx.db, access, [file])[0] ?? null;
  },

  recents(ctx) {
    const access = requireRole(ctx, "viewer");
    const scratchpad = ctx.db.all<FileRow>(
      "SELECT * FROM files WHERE owner_id = ? AND team_id = ? AND is_scratchpad = 1",
      [access.userId, access.team.id],
    );
    const rest = ctx.db.all<FileRow>(
      "SELECT f.* FROM opens o JOIN files f ON f.id = o.file_id WHERE o.user_id = ? AND o.team_id = ? AND f.team_id = ? AND f.is_scratchpad = 0 AND f.archived_at IS NULL ORDER BY o.opened_at DESC LIMIT ?",
      [access.userId, access.team.id, access.team.id, RECENTS],
    );
    return toFileViews(ctx.db, access, [...scratchpad, ...rest]);
  },

  scratchpad(ctx) {
    const access = requireRole(ctx, "viewer");
    let row = ctx.db.get<{ id: string; name: string }>(
      "SELECT id, name FROM files WHERE owner_id = ? AND team_id = ? AND is_scratchpad = 1 LIMIT 1",
      [access.userId, access.team.id],
    );
    if (!row) {
      const id = newId("file");
      const now = Date.now();
      const shellState = buildSeedShellState();
      ctx.db.transaction(() => {
        ctx.db.run(
          "INSERT INTO files (id, team_id, name, created_by, last_edited_at, is_scratchpad, owner_id, access, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, 'team', ?)",
          [id, access.team.id, "Scratchpad", access.userId, now, access.userId, now],
        );
        ctx.db.run("INSERT INTO yjs_docs (file_id, doc_name, state, updated_at) VALUES (?, 'shell', ?, ?)", [
          id,
          shellState,
          now,
        ]);
      });
      row = { id, name: "Scratchpad" };
    }
    return { _id: row.id, name: row.name };
  },

  inFolder(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const folderId = typeof args.folderId === "string" ? args.folderId : null;
    if (folderId) requireFolder(ctx, access, folderId);

    const rows = folderId
      ? ctx.db.all<FileRow>(
          "SELECT * FROM files WHERE team_id = ? AND folder_id = ? AND archived_at IS NULL AND is_scratchpad = 0",
          [access.team.id, folderId],
        )
      : ctx.db.all<FileRow>(
          "SELECT * FROM files WHERE team_id = ? AND folder_id IS NULL AND archived_at IS NULL AND is_scratchpad = 0",
          [access.team.id],
        );
    return toFileViews(ctx.db, access, rows);
  },

  archived(ctx) {
    const access = requireRole(ctx, "viewer");
    const rows = ctx.db.all<FileRow>(
      "SELECT * FROM files WHERE team_id = ? AND archived_at IS NOT NULL AND (is_scratchpad = 0 OR owner_id = ?) ORDER BY archived_at DESC",
      [access.team.id, access.userId],
    );
    return toFileViews(ctx.db, access, rows);
  },

  search(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const words = String(args.q ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) return [];

    const teamFiles = ctx.db.all<FileRow>(
      "SELECT * FROM files WHERE team_id = ? AND (is_scratchpad = 0 OR owner_id = ?)",
      [access.team.id, access.userId],
    );
    const matched = teamFiles
      .filter((file) => {
        const name = file.name.toLowerCase();
        return words.every((w) => name.includes(w));
      })
      .sort((a, b) => Number(a.archived_at !== null) - Number(b.archived_at !== null) || touchedAt(b) - touchedAt(a))
      .slice(0, 50);

    return toFileViews(ctx.db, access, matched);
  },

  open(ctx, args) {
    const access = requireRole(ctx, "guest");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const now = Date.now();
    ctx.db.transaction(() => {
      ctx.db.run("UPDATE files SET last_opened_at = ? WHERE id = ?", [now, file.id]);
      recordOpen(ctx.db, access, file.id, now);
    });
    ctx.events.emit(access.team.id, "files");
    return null;
  },

  create(ctx, args) {
    const access = requireRole(ctx, "editor");
    const folderId = typeof args.folderId === "string" ? args.folderId : null;
    if (folderId) requireFolder(ctx, access, folderId);

    const now = Date.now();
    const id = newId("file");
    const name = args.name === undefined ? "Untitled" : cleanFileName(String(args.name));
    const shellState = buildSeedShellState();

    ctx.db.transaction(() => {
      ctx.db.run(
        "INSERT INTO files (id, team_id, name, folder_id, created_by, last_edited_at, last_opened_at, is_scratchpad, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)",
        [id, access.team.id, name, folderId, access.userId, now, now, now],
      );
      ctx.db.run("INSERT INTO yjs_docs (file_id, doc_name, state, updated_at) VALUES (?, 'shell', ?, ?)", [
        id,
        shellState,
        now,
      ]);
      recordOpen(ctx.db, access, id, now);
    });

    ctx.events.emit(access.team.id, "files", "folders");
    return id;
  },

  rename(ctx, args) {
    const access = requireRole(ctx, "editor");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    assertNotScratchpad(file, "renamed");
    ctx.db.run("UPDATE files SET name = ? WHERE id = ?", [cleanFileName(String(args.name ?? "")), file.id]);
    ctx.events.emit(access.team.id, "files", "favorites");
    return null;
  },

  duplicate(ctx, args) {
    const access = requireRole(ctx, "editor");
    const originals = batchFiles(ctx, access, args.fileIds);
    const now = Date.now();
    const copies: { id: string; from: string }[] = [];

    ctx.db.transaction(() => {
      for (const file of originals) {
        const id = newId("file");
        const folderId = file.is_scratchpad === 1 ? null : file.folder_id;
        ctx.db.run(
          "INSERT INTO files (id, team_id, name, folder_id, created_by, last_edited_at, last_opened_at, is_scratchpad, thumbnail_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
          [
            id,
            file.team_id,
            cleanFileName(`${file.name} copy`),
            folderId,
            access.userId,
            now,
            now,
            file.thumbnail_key,
            now,
          ],
        );
        const docs = ctx.db.all<{ doc_name: string; state: Uint8Array }>(
          "SELECT doc_name, state FROM yjs_docs WHERE file_id = ?",
          [file.id],
        );
        for (const doc of docs) {
          ctx.db.run("INSERT INTO yjs_docs (file_id, doc_name, state, updated_at) VALUES (?, ?, ?, ?)", [
            id,
            doc.doc_name,
            new Uint8Array(doc.state),
            now,
          ]);
        }
        recordOpen(ctx.db, access, id, now);
        copies.push({ id, from: file.id });
      }
    });

    ctx.events.emit(access.team.id, "files", "folders");
    return copies;
  },

  move(ctx, args) {
    const access = requireRole(ctx, "editor");
    const folderId = typeof args.folderId === "string" ? args.folderId : null;
    if (folderId) requireFolder(ctx, access, folderId);

    const files = batchFiles(ctx, access, args.fileIds);
    for (const file of files) assertNotScratchpad(file, "moved");

    ctx.db.transaction(() => {
      for (const file of files) {
        ctx.db.run("UPDATE files SET folder_id = ? WHERE id = ?", [folderId, file.id]);
      }
    });

    ctx.events.emit(access.team.id, "files", "folders");
    return null;
  },

  archive(ctx, args) {
    const access = requireRole(ctx, "editor");
    const files = batchFiles(ctx, access, args.fileIds);
    for (const file of files) assertNotScratchpad(file, "archived");
    const now = Date.now();

    ctx.db.transaction(() => {
      for (const file of files) {
        ctx.db.run("UPDATE files SET archived_at = ?, archived_by = ? WHERE id = ?", [now, access.userId, file.id]);
      }
    });

    ctx.events.emit(access.team.id, "files", "folders", "favorites");
    return null;
  },

  unarchive(ctx, args) {
    const access = requireRole(ctx, "editor");
    const files = batchFiles(ctx, access, args.fileIds);

    ctx.db.transaction(() => {
      for (const file of files) {
        const folderExists = file.folder_id
          ? Boolean(ctx.db.get<{ id: string }>("SELECT id FROM folders WHERE id = ?", [file.folder_id]))
          : false;
        ctx.db.run("UPDATE files SET archived_at = NULL, archived_by = NULL, folder_id = ? WHERE id = ?", [
          folderExists ? file.folder_id : null,
          file.id,
        ]);
      }
    });

    ctx.events.emit(access.team.id, "files", "folders", "favorites");
    return null;
  },

  async remove(ctx, args) {
    const access = requireRole(ctx, "editor");
    const files = batchFiles(ctx, access, args.fileIds);
    for (const file of files) assertNotScratchpad(file, "deleted");

    for (const file of files) {
      await ctx.blobs.deletePrefix(`assets/${file.id}`);
      await ctx.blobs.deletePrefix(`thumbnails/${file.id}`);
      await ctx.blobs.deletePrefix(`snapshots/${file.id}`);
      await ctx.blobs.deletePrefix(`exports/${file.id}`);
      await ctx.blobs.deletePrefix(`libraries/${file.id}`);
    }

    ctx.db.transaction(() => {
      for (const file of files) {
        ctx.db.run("DELETE FROM files WHERE id = ?", [file.id]);
      }
    });

    ctx.events.emit(access.team.id, "files", "folders", "favorites");
    return null;
  },
};
