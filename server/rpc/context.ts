import type { Hocuspocus } from "@hocuspocus/server";
import { getSession, type MemberRecord, type Role, type TeamRecord, type UserRecord } from "../auth/session.ts";
import type { BlobStore } from "../blobs/types.ts";
import type { Db } from "../db/types.ts";
import { hasGuestGrant } from "../sync/access.ts";
import { forbidden, notAllowed, paused, refuse } from "./errors.ts";
import type { EventBus } from "./events.ts";

export interface RpcContext {
  db: Db;
  blobs: BlobStore;
  events: EventBus;
  hocuspocus?: Hocuspocus;
  sessionToken: string | null;
  siteUrl: string;
  roomSecret: string;
}

export interface Access {
  userId: string;
  user: UserRecord;
  member: MemberRecord;
  team: TeamRecord;
}

export interface FileRow {
  id: string;
  team_id: string;
  name: string;
  folder_id: string | null;
  created_by: string;
  last_edited_at: number;
  last_edited_by: string | null;
  last_opened_at: number | null;
  archived_at: number | null;
  archived_by: string | null;
  is_scratchpad: number;
  owner_id: string | null;
  thumbnail_key: string | null;
  thumbnail_at: number | null;
  thumbnail_format: number | null;
  access: "link" | "team" | null;
  share_slug: string | null;
  created_at: number;
}

export interface FolderRow {
  id: string;
  team_id: string;
  name: string;
  is_project: number;
  domain: string | null;
  image_key: string | null;
  search_text: string | null;
  parent_id: string | null;
  created_by: string;
  created_at: number;
}

const RANK: Record<Role, number> = { guest: 0, viewer: 1, editor: 2, admin: 3 };

const ROLE_MESSAGE: Record<Role, string> = {
  guest: "Sign in to Nollie to continue.",
  viewer: "Guests only see the files shared with them.",
  editor: "Viewers can open files but not change them.",
  admin: "Only admins can do that.",
};

export function hasRole(role: Role, min: Role): boolean {
  return RANK[role] >= RANK[min];
}

export function isPaused(team: Pick<TeamRecord, "suspended_at" | "delete_at">): boolean {
  return team.suspended_at !== null || team.delete_at !== null;
}

export function pausedFor(
  member: Pick<MemberRecord, "pinned">,
  team: Pick<TeamRecord, "suspended_at" | "delete_at">,
): boolean {
  return isPaused(team) && member.pinned !== 1;
}

export function parseFeatures(featuresJson: string | null): { agents?: boolean; fontUploads?: boolean } {
  if (!featuresJson) return {};
  try {
    return JSON.parse(featuresJson) as { agents?: boolean; fontUploads?: boolean };
  } catch {
    return {};
  }
}

export function featureOn(
  team: Pick<TeamRecord, "kind" | "features_json">,
  feature: "agents" | "fontUploads",
): boolean {
  if (team.kind === "controller") return true;
  const parsed = parseFeatures(team.features_json);
  return parsed[feature] ?? true;
}

export function abilities(team: TeamRecord, member: MemberRecord) {
  const editor = hasRole(member.role, "editor");
  const fontUploads = featureOn(team, "fontUploads") || member.pinned === 1;
  return {
    agents: member.role !== "guest" && featureOn(team, "agents"),
    fontUploads: editor && fontUploads,
    clientWorkspaces: team.kind === "controller",
  };
}

export function getAccess(ctx: RpcContext): Access | null {
  if (!ctx.sessionToken) return null;
  const session = getSession(ctx.db, ctx.sessionToken);
  if (!session) return null;
  return { userId: session.user.id, user: session.user, member: session.member, team: session.team };
}

export function requireRole(ctx: RpcContext, min: Role): Access {
  const access = getAccess(ctx);
  if (!access) forbidden();
  if (pausedFor(access.member, access.team)) paused(access.team.name);
  if (!hasRole(access.member.role, min)) notAllowed(ROLE_MESSAGE[min]);
  return access;
}

export function isController(db: Db, userId: string): boolean {
  const row = db.get<{ id: string }>(
    "SELECT m.id FROM members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = ? AND t.kind = 'controller' AND m.role = 'admin' LIMIT 1",
    [userId],
  );
  return Boolean(row);
}

export function visibleFile(ctx: RpcContext, access: Access, fileId: string): FileRow | null {
  const file = ctx.db.get<FileRow>("SELECT * FROM files WHERE id = ?", [fileId]);
  if (!file || file.team_id !== access.team.id) return null;
  if (file.is_scratchpad === 1 && file.owner_id !== access.userId) return null;
  if (access.member.role === "guest" && !hasGuestGrant(ctx.db, access.team.id, access.userId, file)) return null;
  return file;
}

export function requireFile(ctx: RpcContext, access: Access, fileId: string): FileRow {
  const file = visibleFile(ctx, access, fileId);
  if (!file) refuse("That file no longer exists.");
  return file;
}

export function requireFolder(ctx: RpcContext, access: Access, folderId: string): FolderRow {
  const folder = ctx.db.get<FolderRow>("SELECT * FROM folders WHERE id = ?", [folderId]);
  if (!folder || folder.team_id !== access.team.id) refuse("That folder no longer exists.");
  return folder;
}

export function cleanName(raw: string, maxLen: number): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function cleanFileName(raw: string): string {
  return cleanName(raw, 120) || "Untitled";
}

export function assetUrl(key: string): string {
  return `/assets/${key.split("/").map(encodeURIComponent).join("/")}`;
}
