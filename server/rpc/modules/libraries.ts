import { randomBytes } from "node:crypto";
import type { LibraryCopy } from "@straye/doc";
import { newId } from "../../db/ids.ts";
import { countComponents, isStoredLibrary, MAX_LIBRARY_BYTES, type StoredLibrary } from "../../lib/libraryData.ts";
import { type FileRow, requireFile, requireRole } from "../context.ts";
import { notAllowed, notFound, refuse } from "../errors.ts";
import { createPersonResolver } from "../people.ts";
import type { RpcHandler } from "../router.ts";

const NOTE_LIMIT = 500;

interface LibraryRow {
  file_id: string;
  team_id: string;
  version: number;
  blob_key: string;
  published_at: number;
  published_by: string;
  component_count: number;
  token_count: number;
  note: string | null;
}

export const librariesModule: Record<string, RpcHandler> = {
  list(ctx) {
    const access = requireRole(ctx, "guest");
    const rows = ctx.db.all<LibraryRow>("SELECT * FROM libraries WHERE team_id = ?", [access.team.id]);
    const who = createPersonResolver(ctx.db, access.team.id);
    const out: {
      fileId: string;
      name: string;
      version: number;
      publishedAt: number;
      publishedBy: string;
      componentCount: number;
      tokenCount: number;
      note: string | null;
      sharedFrom: string | null;
    }[] = [];

    for (const row of rows) {
      const file = ctx.db.get<FileRow>("SELECT * FROM files WHERE id = ?", [row.file_id]);
      if (!file || (file.is_scratchpad === 1 && file.owner_id !== access.userId)) continue;
      out.push({
        fileId: row.file_id,
        name: file.name,
        version: row.version,
        publishedAt: row.published_at,
        publishedBy: who(row.published_by).name,
        componentCount: row.component_count,
        tokenCount: row.token_count,
        note: row.note ?? null,
        sharedFrom: null,
      });
    }

    const shares = ctx.db.all<{ from_team_id: string; library_file_id: string; from_name: string }>(
      "SELECT s.from_team_id, s.library_file_id, t.name AS from_name FROM team_shares s JOIN teams t ON t.id = s.from_team_id WHERE s.to_team_id = ? AND s.library_file_id IS NOT NULL",
      [access.team.id],
    );
    for (const share of shares) {
      const row = ctx.db.get<LibraryRow>("SELECT * FROM libraries WHERE file_id = ? AND team_id = ?", [
        share.library_file_id,
        share.from_team_id,
      ]);
      const file = ctx.db.get<FileRow>("SELECT * FROM files WHERE id = ?", [share.library_file_id]);
      if (!row || !file || file.is_scratchpad === 1) continue;
      out.push({
        fileId: row.file_id,
        name: file.name,
        version: row.version,
        publishedAt: row.published_at,
        publishedBy: share.from_name,
        componentCount: row.component_count,
        tokenCount: row.token_count,
        note: row.note ?? null,
        sharedFrom: share.from_name,
      });
    }

    return out.sort(
      (a, b) => Number(a.sharedFrom !== null) - Number(b.sharedFrom !== null) || a.name.localeCompare(b.name),
    );
  },

  async publish(ctx, args) {
    const access = requireRole(ctx, "editor");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const rawLib = String(args.library ?? "");
    if (rawLib.length > MAX_LIBRARY_BYTES) refuse("This library is too big to publish (8 MB at most).");

    let parsed: unknown = null;
    try {
      parsed = JSON.parse(rawLib);
    } catch {
      parsed = null;
    }
    if (!isStoredLibrary(parsed)) refuse("That isn't a library.");

    const library: StoredLibrary = { nodes: parsed.nodes, tokens: parsed.tokens };
    const componentCount = countComponents(library.nodes);
    if (!componentCount) refuse("Make a component first: a library needs at least one.");

    const key = `libraries/${file.id}/${randomBytes(12).toString("hex")}.json`;
    await ctx.blobs.put(key, new TextEncoder().encode(JSON.stringify(library)), {
      contentType: "application/json",
      meta: { fileId: file.id, publishedBy: access.userId },
    });

    const current = ctx.db.get<{ version: number }>("SELECT version FROM libraries WHERE file_id = ?", [file.id]);
    const version = (current?.version ?? 0) + 1;
    const publishedAt = Date.now();
    const note = typeof args.note === "string" ? args.note.trim().slice(0, NOTE_LIMIT) || null : null;

    ctx.db.transaction(() => {
      ctx.db.run(
        "INSERT INTO library_versions (id, file_id, team_id, version, blob_key, published_at, published_by, component_count, token_count, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          newId("lver"),
          file.id,
          file.team_id,
          version,
          key,
          publishedAt,
          access.userId,
          componentCount,
          library.tokens.length,
          note,
        ],
      );
      ctx.db.run(
        "INSERT INTO libraries (file_id, team_id, version, blob_key, published_at, published_by, component_count, token_count, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(file_id) DO UPDATE SET version = excluded.version, blob_key = excluded.blob_key, published_at = excluded.published_at, published_by = excluded.published_by, component_count = excluded.component_count, token_count = excluded.token_count, note = excluded.note",
        [file.id, file.team_id, version, key, publishedAt, access.userId, componentCount, library.tokens.length, note],
      );
    });

    ctx.events.emit(access.team.id, "libraries");
    return { version, name: file.name, publishedAt };
  },

  async latest(ctx, args) {
    const access = requireRole(ctx, "guest");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const own = args.libraryFileId === undefined;
    if (own && access.member.role === "viewer") notAllowed("Viewers can open files but not change them.");
    const libraryFileId = own ? file.id : String(args.libraryFileId);
    if (!own && libraryFileId === file.id) refuse("A file can't use itself as a library.");

    const libraryFile = ctx.db.get<FileRow>("SELECT * FROM files WHERE id = ?", [libraryFileId]);
    if (!libraryFile) notFound("That library isn't published to your team anymore.");

    if (file.team_id !== libraryFile.team_id) {
      const shared = ctx.db.get<{ id: string }>(
        "SELECT id FROM team_shares WHERE from_team_id = ? AND to_team_id = ? AND library_file_id = ?",
        [libraryFile.team_id, file.team_id, libraryFile.id],
      );
      if (!shared || libraryFile.is_scratchpad === 1) {
        notFound("That library isn't published to your team anymore.");
      }
    }
    if (libraryFile.is_scratchpad === 1 && libraryFile.owner_id !== access.userId) {
      notFound("That library isn't published to your team anymore.");
    }

    const row = ctx.db.get<LibraryRow>("SELECT * FROM libraries WHERE file_id = ?", [libraryFile.id]);
    if (!row) notFound("That library isn't published to your team anymore.");

    const stored = await ctx.blobs.get(row.blob_key);
    if (!stored) notFound("That library version is gone.");

    const parsed = JSON.parse(new TextDecoder().decode(await stored.bytes())) as StoredLibrary;
    const copy: LibraryCopy = {
      fileId: libraryFile.id,
      name: libraryFile.name,
      version: row.version,
      publishedAt: row.published_at,
      nodes: parsed.nodes,
      tokens: parsed.tokens,
    };
    return JSON.stringify(copy);
  },
};
