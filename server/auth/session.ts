import { createHash, randomBytes } from "node:crypto";
import { newId } from "../db/ids.ts";
import type { Db } from "../db/types.ts";
import type { OidcClaims } from "./oidc.ts";

export const SESSION_COOKIE = "straye_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type Role = "admin" | "editor" | "viewer" | "guest";

export interface UserRecord {
  id: string;
  issuer: string;
  subject: string;
  email: string;
  name: string;
  avatar_url: string | null;
  created_at: number;
  updated_at: number;
}

export interface TeamRecord {
  id: string;
  name: string;
  default_file_access: "link" | "team";
  kind: "controller" | "client";
  managed_by: string | null;
  suspended_at: number | null;
  delete_at: number | null;
  features_json: string | null;
  seat_limit: number | null;
  is_default: number;
}

export interface MemberRecord {
  id: string;
  team_id: string;
  user_id: string;
  email: string;
  name: string;
  role: Role;
  pinned: number;
  last_seen_at: number;
}

export interface AuthSession {
  sessionId: string;
  user: UserRecord;
  team: TeamRecord;
  member: MemberRecord;
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Provisions an OIDC-authenticated user into the shared default workspace:
 * - First member (or email in `adminEmails`) receives `admin`.
 * - Subsequent OIDC users auto-join as `editor` and receive a personal Scratchpad.
 */
export function provisionOidcUser(
  db: Db,
  claims: OidcClaims,
  options: { adminEmails?: Set<string>; defaultWorkspaceName?: string } = {},
): { user: UserRecord; team: TeamRecord; member: MemberRecord } {
  const email = claims.email.trim().toLowerCase();
  const now = Date.now();

  return db.transaction(() => {
    let user = db.get<UserRecord>("SELECT * FROM users WHERE issuer = ? AND subject = ?", [
      claims.issuer,
      claims.subject,
    ]);
    if (!user) {
      user = db.get<UserRecord>("SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1", [email]);
    }

    if (user) {
      db.run(
        "UPDATE users SET issuer = ?, subject = ?, email = ?, name = ?, avatar_url = ?, updated_at = ? WHERE id = ?",
        [claims.issuer, claims.subject, email, claims.name, claims.avatarUrl, now, user.id],
      );
      user = {
        ...user,
        issuer: claims.issuer,
        subject: claims.subject,
        email,
        name: claims.name,
        avatar_url: claims.avatarUrl,
        updated_at: now,
      };
    } else {
      const userId = newId("usr");
      db.run(
        "INSERT INTO users (id, issuer, subject, email, name, avatar_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [userId, claims.issuer, claims.subject, email, claims.name, claims.avatarUrl, now, now],
      );
      user = {
        id: userId,
        issuer: claims.issuer,
        subject: claims.subject,
        email,
        name: claims.name,
        avatar_url: claims.avatarUrl,
        created_at: now,
        updated_at: now,
      };
    }

    let defaultTeam = db.get<TeamRecord>("SELECT * FROM teams WHERE is_default = 1 LIMIT 1");
    if (!defaultTeam) {
      const teamId = newId("team");
      const workspaceName = options.defaultWorkspaceName?.trim() || "Nollie";
      db.run(
        "INSERT INTO teams (id, name, default_file_access, kind, created_by, is_default, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
        [teamId, workspaceName, "team", "controller", user.id, now],
      );
      defaultTeam = db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [teamId]) as TeamRecord;
    }

    let member = db.get<MemberRecord>("SELECT * FROM members WHERE team_id = ? AND user_id = ?", [
      defaultTeam.id,
      user.id,
    ]);
    if (!member) {
      const countRow = db.get<{ count: number }>("SELECT COUNT(*) AS count FROM members WHERE team_id = ?", [
        defaultTeam.id,
      ]);
      const isAdmin = (countRow?.count ?? 0) === 0 || Boolean(options.adminEmails?.has(email));
      const role: Role = isAdmin ? "admin" : "editor";
      const memberId = newId("mem");
      db.run(
        "INSERT INTO members (id, team_id, user_id, email, name, role, pinned, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
        [memberId, defaultTeam.id, user.id, email, claims.name, role, now, now],
      );
      db.run(
        "INSERT INTO files (id, team_id, name, created_by, last_edited_at, is_scratchpad, owner_id, access, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, 'team', ?)",
        [newId("file"), defaultTeam.id, "Scratchpad", user.id, now, user.id, now],
      );
      db.run("INSERT OR IGNORE INTO workspace_choices (user_id, team_id) VALUES (?, ?)", [user.id, defaultTeam.id]);
      member = db.get<MemberRecord>("SELECT * FROM members WHERE id = ?", [memberId]) as MemberRecord;
    }

    const active = resolveActiveWorkspace(db, user.id) ?? { team: defaultTeam, member };
    return { user, team: active.team, member: active.member };
  });
}

function resolveActiveWorkspace(db: Db, userId: string): { team: TeamRecord; member: MemberRecord } | null {
  const choice = db.get<{ team_id: string }>("SELECT team_id FROM workspace_choices WHERE user_id = ?", [userId]);
  if (choice) {
    const member = db.get<MemberRecord>("SELECT * FROM members WHERE user_id = ? AND team_id = ?", [
      userId,
      choice.team_id,
    ]);
    const team = member ? db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [choice.team_id]) : undefined;
    if (member && team) return { team, member };
  }
  const firstMember = db.get<MemberRecord>("SELECT * FROM members WHERE user_id = ? ORDER BY created_at ASC LIMIT 1", [
    userId,
  ]);
  if (!firstMember) return null;
  const team = db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [firstMember.team_id]);
  if (!team) return null;
  return { team, member: firstMember };
}

export function createSession(db: Db, userId: string): string {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  db.run("INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)", [
    newId("ses"),
    userId,
    hashSessionToken(token),
    now + SESSION_TTL_MS,
    now,
  ]);
  return token;
}

export function getSession(db: Db, token: string): AuthSession | null {
  if (!token) return null;
  const now = Date.now();
  const row = db.get<{ id: string; user_id: string; expires_at: number }>(
    "SELECT id, user_id, expires_at FROM sessions WHERE token_hash = ?",
    [hashSessionToken(token)],
  );
  if (!row || row.expires_at < now) return null;
  const user = db.get<UserRecord>("SELECT * FROM users WHERE id = ?", [row.user_id]);
  if (!user) return null;
  const active = resolveActiveWorkspace(db, user.id);
  if (!active) return null;
  return { sessionId: row.id, user, team: active.team, member: active.member };
}

export function deleteSession(db: Db, token: string): void {
  if (!token) return;
  db.run("DELETE FROM sessions WHERE token_hash = ?", [hashSessionToken(token)]);
}
