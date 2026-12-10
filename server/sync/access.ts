import { createHmac, timingSafeEqual } from "node:crypto";
import { getSession, type Role } from "../auth/session.ts";
import type { Db } from "../db/types.ts";

export interface DocTarget {
  fileId: string;
  docName: string;
}

export interface DocAccess {
  userId: string;
  userName: string;
  teamId: string;
  fileId: string;
  role: Role;
  readOnly: boolean;
}

type FileRow = {
  id: string;
  team_id: string;
  folder_id: string | null;
  is_scratchpad: number;
  owner_id: string | null;
  archived_at: number | null;
  access: "link" | "team" | null;
};

type MemberRow = {
  id: string;
  role: Role;
  pinned: number;
};

type TeamRow = {
  default_file_access: "link" | "team";
  suspended_at: number | null;
  delete_at: number | null;
};

export const PUBLIC_TOKEN_TTL_MS = 15 * 60 * 1000;

export function signPublicShareToken(
  fileId: string,
  secret: string,
  ttlMs = PUBLIC_TOKEN_TTL_MS,
): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + ttlMs;
  const payloadB64 = Buffer.from(JSON.stringify({ fileId, exp: expiresAt }), "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", secret).update(payloadB64).digest("base64url");
  return { token: `pub.${payloadB64}.${sigB64}`, expiresAt };
}

export function verifyPublicShareToken(token: string, secret: string): { fileId: string; exp: number } | null {
  if (!token.startsWith("pub.") || !secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const payloadB64 = parts[1] ?? "";
  const sigB64 = parts[2] ?? "";
  if (!payloadB64 || !sigB64) return null;
  const expected = createHmac("sha256", secret).update(payloadB64).digest();
  const actual = Buffer.from(sigB64, "base64url");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      fileId?: string;
      exp?: number;
    };
    if (!parsed.fileId || typeof parsed.exp !== "number" || parsed.exp <= Date.now()) return null;
    return { fileId: parsed.fileId, exp: parsed.exp };
  } catch {
    return null;
  }
}

export function parseDocName(name: string): DocTarget | null {
  if (!name.startsWith("file:")) return null;
  const rest = name.slice("file:".length);
  const sep = rest.indexOf(":");
  if (sep <= 0) return null;
  const fileId = rest.slice(0, sep);
  const tail = rest.slice(sep + 1);
  if (tail === "shell") return { fileId, docName: "shell" };
  if (tail.startsWith("page:")) {
    const pageId = tail.slice("page:".length);
    if (!pageId) return null;
    return { fileId, docName: pageId };
  }
  return null;
}

export function hasGuestGrant(
  db: Db,
  teamId: string,
  userId: string,
  file: Pick<FileRow, "id" | "folder_id">,
): boolean {
  const now = Date.now();
  const fileGrant = db.get<{ id: string }>(
    "SELECT id FROM grants WHERE team_id = ? AND user_id = ? AND file_id = ? AND (expires_at IS NULL OR expires_at > ?) LIMIT 1",
    [teamId, userId, file.id, now],
  );
  if (fileGrant) return true;

  let folderId = file.folder_id;
  const visited = new Set<string>();
  while (folderId && !visited.has(folderId)) {
    visited.add(folderId);
    const folderGrant = db.get<{ id: string }>(
      "SELECT id FROM grants WHERE team_id = ? AND user_id = ? AND folder_id = ? AND (expires_at IS NULL OR expires_at > ?) LIMIT 1",
      [teamId, userId, folderId, now],
    );
    if (folderGrant) return true;
    const parent = db.get<{ parent_id: string | null }>("SELECT parent_id FROM folders WHERE id = ?", [folderId]);
    folderId = parent?.parent_id ?? null;
  }
  return false;
}

export function authenticateDocAccess(
  db: Db,
  params: { sessionToken: string | null | undefined; fileId: string; roomSecret?: string },
): DocAccess {
  const token = params.sessionToken?.trim();
  if (!token) throw new Error("Unauthorized");

  if (token.startsWith("pub.")) {
    const verified = params.roomSecret ? verifyPublicShareToken(token, params.roomSecret) : null;
    if (!verified || verified.fileId !== params.fileId) throw new Error("Unauthorized");
    const file = db.get<FileRow>(
      "SELECT id, team_id, folder_id, is_scratchpad, owner_id, archived_at, access FROM files WHERE id = ?",
      [params.fileId],
    );
    const team = file
      ? db.get<TeamRow>("SELECT default_file_access, suspended_at, delete_at FROM teams WHERE id = ?", [file.team_id])
      : undefined;
    if (!file || file.archived_at !== null || !team || team.suspended_at !== null || team.delete_at !== null) {
      throw new Error("Forbidden");
    }
    const effective = file.access ?? (file.is_scratchpad === 1 ? "team" : team.default_file_access);
    if (effective !== "link") throw new Error("Forbidden");
    return {
      userId: "public",
      userName: "Visitor",
      teamId: file.team_id,
      fileId: file.id,
      role: "viewer",
      readOnly: true,
    };
  }

  const session = getSession(db, token);
  if (!session) throw new Error("Unauthorized");

  const file = db.get<FileRow>(
    "SELECT id, team_id, folder_id, is_scratchpad, owner_id, archived_at, access FROM files WHERE id = ?",
    [params.fileId],
  );
  if (!file) throw new Error("File not found");

  const member = db.get<MemberRow>("SELECT id, role, pinned FROM members WHERE team_id = ? AND user_id = ?", [
    file.team_id,
    session.user.id,
  ]);
  if (!member) throw new Error("Forbidden");

  const team = db.get<TeamRow>("SELECT default_file_access, suspended_at, delete_at FROM teams WHERE id = ?", [
    file.team_id,
  ]);
  if (team && (team.suspended_at !== null || team.delete_at !== null) && member.pinned !== 1) {
    throw new Error("Workspace is paused");
  }

  if (file.is_scratchpad === 1 && file.owner_id !== session.user.id) {
    throw new Error("Forbidden");
  }

  if (member.role === "guest" && !hasGuestGrant(db, file.team_id, session.user.id, file)) {
    throw new Error("Forbidden");
  }

  return {
    userId: session.user.id,
    userName: session.user.name,
    teamId: file.team_id,
    fileId: file.id,
    role: member.role,
    readOnly: member.role === "viewer" || member.role === "guest",
  };
}
