import { newId } from "../../db/ids.ts";
import { assetUrl, cleanFileName, type FolderRow, requireFolder, requireRole } from "../context.ts";
import { refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

function projectDomain(value: string): string | undefined {
  const input = value.trim();
  if (!input) return undefined;
  const url = new URL(input.includes("://") ? input : `https://${input}`);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    host.length > 253 ||
    !host.includes(".") ||
    /^\d+(\.\d+){3}$/.test(host) ||
    /\.(localhost|local|internal|test|invalid)$/.test(host) ||
    !host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  ) {
    throw new Error("Enter a public website domain, like example.com.");
  }
  return host;
}

function projectIdentity(value: string): { name: string; domain?: string } {
  const input = value.trim();
  if (!input) throw new Error("Enter a project name or domain.");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input) || (!/\s/.test(input) && input.includes("."))) {
    const domain = projectDomain(input);
    if (!domain) throw new Error("Enter a public website domain.");
    return { name: domain.replace(/^www\./, ""), domain };
  }
  return { name: input };
}

function summary(folder: FolderRow) {
  return {
    _id: folder.id,
    name: folder.name,
    isProject: folder.is_project === 1,
    domain: folder.domain ?? null,
    imageUrl: folder.image_key ? assetUrl(folder.image_key) : null,
    parentId: folder.parent_id ?? null,
    createdAt: folder.created_at,
  };
}

function matchesTerms(folder: FolderRow, terms: string[]): boolean {
  const hay = `${folder.name} ${folder.domain ?? ""} ${folder.search_text ?? ""}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

export const foldersModule: Record<string, RpcHandler> = {
  catalog(ctx) {
    const access = requireRole(ctx, "viewer");
    const rows = ctx.db.all<FolderRow>("SELECT * FROM folders WHERE team_id = ? LIMIT 2000", [access.team.id]);
    return rows.map(summary);
  },

  projectShortlist(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const search = String(args.search ?? "")
      .trim()
      .slice(0, 120);
    const activeId = typeof args.activeId === "string" ? args.activeId : undefined;
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean);

    const allProjects = ctx.db.all<FolderRow>(
      "SELECT * FROM folders WHERE team_id = ? AND is_project = 1 ORDER BY created_at DESC",
      [access.team.id],
    );
    const filtered = terms.length ? allProjects.filter((row) => matchesTerms(row, terms)) : allProjects;
    const shown = filtered.slice(0, 8);

    if (!terms.length && activeId && !shown.some((row) => row.id === activeId)) {
      const active = allProjects.find((row) => row.id === activeId);
      if (active) {
        if (shown.length === 8) shown.pop();
        shown.unshift(active);
      }
    }

    return {
      projects: shown.map(summary),
      hasMore: filtered.length > 8,
    };
  },

  projects(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const search = String(args.search ?? "")
      .trim()
      .slice(0, 120);
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
    const paginationOpts = (args.paginationOpts ?? {}) as { numItems?: number; cursor?: string | null };
    const limit = Math.min(Math.max(1, Number(paginationOpts.numItems ?? 24)), 60);
    const offset = paginationOpts.cursor ? Math.max(0, Number(paginationOpts.cursor) || 0) : 0;

    const allProjects = ctx.db.all<FolderRow>(
      "SELECT * FROM folders WHERE team_id = ? AND is_project = 1 ORDER BY name ASC",
      [access.team.id],
    );
    const filtered = terms.length ? allProjects.filter((row) => matchesTerms(row, terms)) : allProjects;
    const pageRows = filtered.slice(offset, offset + limit);
    const nextOffset = offset + pageRows.length;
    const isDone = nextOffset >= filtered.length;

    return {
      page: pageRows.map(summary),
      isDone,
      continueCursor: String(nextOffset),
    };
  },

  all(ctx) {
    const access = requireRole(ctx, "viewer");
    const folders = ctx.db.all<FolderRow>("SELECT * FROM folders WHERE team_id = ?", [access.team.id]);
    folders.sort((a, b) => a.name.localeCompare(b.name));

    const counts = ctx.db.all<{ folder_id: string; count: number }>(
      "SELECT folder_id, COUNT(*) AS count FROM files WHERE team_id = ? AND folder_id IS NOT NULL AND archived_at IS NULL AND is_scratchpad = 0 GROUP BY folder_id",
      [access.team.id],
    );
    const countByFolder = new Map(counts.map((c) => [c.folder_id, c.count]));

    return folders.map((folder) => ({
      ...summary(folder),
      fileCount: countByFolder.get(folder.id) ?? 0,
    }));
  },

  createProject(ctx, args) {
    const access = requireRole(ctx, "editor");
    const parentId = typeof args.parentId === "string" ? args.parentId : null;
    if (parentId) requireFolder(ctx, access, parentId);

    let details: { name: string; domain?: string };
    try {
      details = projectIdentity(String(args.identity ?? ""));
    } catch {
      refuse("Enter a project name or a public website domain.");
    }

    const id = newId("fld");
    const name = cleanFileName(details.name);
    const searchText = `${name} ${details.domain ?? ""}`;
    ctx.db.run(
      "INSERT INTO folders (id, team_id, name, is_project, domain, search_text, parent_id, created_by, created_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)",
      [id, access.team.id, name, details.domain ?? null, searchText, parentId, access.userId, Date.now()],
    );
    ctx.events.emit(access.team.id, "folders");
    return id;
  },

  updateProject(ctx, args) {
    const access = requireRole(ctx, "editor");
    const folderId = String(args.folderId ?? "");
    requireFolder(ctx, access, folderId);

    let normalized: string | undefined;
    try {
      normalized = projectDomain(String(args.domain ?? ""));
    } catch {
      refuse("Enter a public website domain, like example.com.");
    }

    const name = cleanFileName(String(args.name ?? ""));
    const searchText = `${name} ${normalized ?? ""}`;
    ctx.db.run("UPDATE folders SET name = ?, domain = ?, is_project = 1, search_text = ? WHERE id = ?", [
      name,
      normalized ?? null,
      searchText,
      folderId,
    ]);
    ctx.events.emit(access.team.id, "folders");
    return null;
  },

  create(ctx, args) {
    const access = requireRole(ctx, "editor");
    const parentId = typeof args.parentId === "string" ? args.parentId : null;
    if (parentId) requireFolder(ctx, access, parentId);

    const id = newId("fld");
    ctx.db.run(
      "INSERT INTO folders (id, team_id, name, is_project, parent_id, created_by, created_at) VALUES (?, ?, ?, 0, ?, ?, ?)",
      [id, access.team.id, cleanFileName(String(args.name ?? "")), parentId, access.userId, Date.now()],
    );
    ctx.events.emit(access.team.id, "folders");
    return id;
  },

  rename(ctx, args) {
    const access = requireRole(ctx, "editor");
    const folderId = String(args.folderId ?? "");
    const folder = requireFolder(ctx, access, folderId);
    const name = cleanFileName(String(args.name ?? ""));

    if (folder.is_project === 1) {
      ctx.db.run("UPDATE folders SET name = ?, search_text = ? WHERE id = ?", [
        name,
        `${name} ${folder.domain ?? ""}`,
        folderId,
      ]);
    } else {
      ctx.db.run("UPDATE folders SET name = ? WHERE id = ?", [name, folderId]);
    }
    ctx.events.emit(access.team.id, "folders");
    return null;
  },

  move(ctx, args) {
    const access = requireRole(ctx, "editor");
    const folderId = String(args.folderId ?? "");
    const parentId = typeof args.parentId === "string" ? args.parentId : null;
    const folder = requireFolder(ctx, access, folderId);

    if (parentId) {
      requireFolder(ctx, access, parentId);
      const folders = ctx.db.all<{ id: string; parent_id: string | null }>(
        "SELECT id, parent_id FROM folders WHERE team_id = ?",
        [access.team.id],
      );
      const parents = new Map(folders.map((row) => [row.id, row.parent_id]));
      for (let at: string | null | undefined = parentId; at; at = parents.get(at)) {
        if (at === folder.id) refuse("A folder can't move inside itself.");
      }
    }

    ctx.db.run("UPDATE folders SET parent_id = ? WHERE id = ?", [parentId, folder.id]);
    ctx.events.emit(access.team.id, "folders");
    return null;
  },

  async remove(ctx, args) {
    const access = requireRole(ctx, "editor");
    const folderId = String(args.folderId ?? "");
    const folder = requireFolder(ctx, access, folderId);

    const child = ctx.db.get<{ id: string }>("SELECT id FROM folders WHERE team_id = ? AND parent_id = ? LIMIT 1", [
      folder.team_id,
      folder.id,
    ]);
    const liveFile = ctx.db.get<{ id: string }>(
      "SELECT id FROM files WHERE team_id = ? AND folder_id = ? AND archived_at IS NULL LIMIT 1",
      [folder.team_id, folder.id],
    );
    if (child || liveFile) refuse("Move everything out of the folder first.");

    if (folder.image_key) await ctx.blobs.delete(folder.image_key);
    ctx.db.run("UPDATE files SET folder_id = NULL WHERE folder_id = ?", [folder.id]);
    ctx.db.run("DELETE FROM folders WHERE id = ?", [folder.id]);
    ctx.events.emit(access.team.id, "folders", "files");
    return null;
  },
};
