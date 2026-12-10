import { createHash, randomBytes } from "node:crypto";
import { newId } from "../db/ids.ts";
import type { Db } from "../db/types.ts";
import { refuse } from "../rpc/errors.ts";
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

export class AccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccessDeniedError";
  }
}

export interface InviteRow {
  id: string;
  team_id: string;
  email: string;
  role: Role;
  token_hash: string;
  expires_at: number;
  reusable: number;
  no_expiry: number;
  invited_by: string | null;
  inviter_name: string | null;
  grant_folder_id: string | null;
  grant_file_id: string | null;
  grant_expires_at: number | null;
  sent_at: number;
  revoked_at: number | null;
  accepted_at: number | null;
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isInviteExpired(invite: Pick<InviteRow, "expires_at" | "no_expiry">, now = Date.now()): boolean {
  return invite.no_expiry === 0 && invite.expires_at <= now;
}

export function isInviteLive(
  invite: Pick<InviteRow, "revoked_at" | "accepted_at" | "expires_at" | "no_expiry">,
  now = Date.now(),
): boolean {
  return invite.revoked_at === null && invite.accepted_at === null && !isInviteExpired(invite, now);
}

export function acceptInviteRow(db: Db, invite: InviteRow, userId: string, email: string, name: string): void {
  const now = Date.now();
  if (!isInviteLive(invite, now)) refuse("That invite has expired or was revoked.");
  const team = db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [invite.team_id]);
  if (!team) refuse("That workspace no longer exists.");

  db.transaction(() => {
    const existing = db.get<MemberRecord>("SELECT * FROM members WHERE team_id = ? AND user_id = ?", [team.id, userId]);
    if (!existing) {
      if (invite.role !== "guest" && team.seat_limit !== null) {
        const seated = db.get<{ count: number }>(
          "SELECT COUNT(*) AS count FROM members WHERE team_id = ? AND role != 'guest' AND pinned = 0",
          [team.id],
        );
        if ((seated?.count ?? 0) >= team.seat_limit) {
          refuse(`${team.name} has used all ${team.seat_limit} of its seats.`);
        }
      }
      db.run(
        "INSERT INTO members (id, team_id, user_id, email, name, role, pinned, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
        [newId("mem"), team.id, userId, email.toLowerCase(), name, invite.role, now, now],
      );
      if (invite.role !== "guest") {
        const hasScratch = db.get<{ id: string }>(
          "SELECT id FROM files WHERE owner_id = ? AND team_id = ? AND is_scratchpad = 1 LIMIT 1",
          [userId, team.id],
        );
        if (!hasScratch) {
          db.run(
            "INSERT INTO files (id, team_id, name, created_by, last_edited_at, is_scratchpad, owner_id, access, created_at) VALUES (?, ?, 'Scratchpad', ?, ?, 1, ?, 'team', ?)",
            [newId("file"), team.id, userId, now, userId, now],
          );
        }
      }
      db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, detail, at) VALUES (?, ?, 'member.joined', ?, ?, ?, ?, ?)",
        [newId("evt"), team.id, userId, name, email.toLowerCase(), invite.role, now],
      );
    }

    if (invite.grant_file_id || invite.grant_folder_id) {
      db.run(
        "INSERT INTO grants (id, team_id, user_id, folder_id, file_id, granted_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [
          newId("grt"),
          team.id,
          userId,
          invite.grant_folder_id,
          invite.grant_file_id,
          invite.invited_by ?? userId,
          invite.grant_expires_at,
          now,
        ],
      );
    }

    db.run("UPDATE invites SET accepted_at = ? WHERE id = ?", [now, invite.id]);
    db.run(
      "INSERT INTO workspace_choices (user_id, team_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET team_id = excluded.team_id",
      [userId, team.id],
    );
  });
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Provisions an OIDC-authenticated user:
 * - Preserves existing workspace memberships and accepts pending email invites (e.g. guest grants) without promoting to editor.
 * - Otherwise auto-joins the shared default workspace when permitted by `AUTO_JOIN_DOMAINS` / `allowAutoJoin` / bootstrap / `adminEmails`.
 */
export function provisionOidcUser(
  db: Db,
  claims: OidcClaims,
  options: {
    adminEmails?: Set<string>;
    defaultWorkspaceName?: string;
    autoJoinDomains?: Set<string>;
    allowAutoJoin?: boolean;
  } = {},
): { user: UserRecord; team: TeamRecord; member: MemberRecord } {
  const email = claims.email.trim().toLowerCase();
  const now = Date.now();
  const allowAutoJoin = options.allowAutoJoin !== false;

  return db.transaction(() => {
    let user = db.get<UserRecord>("SELECT * FROM users WHERE issuer = ? AND subject = ?", [
      claims.issuer,
      claims.subject,
    ]);
    if (!user) {
      user = db.get<UserRecord>("SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1", [email]);
      if (user && !allowAutoJoin && user.issuer !== "magic") {
        throw new AccessDeniedError("An account with this email already uses a different sign-in provider.");
      }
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

    const existingWorkspace = resolveActiveWorkspace(db, user.id);
    if (existingWorkspace) {
      return { user, team: existingWorkspace.team, member: existingWorkspace.member };
    }

    const pendingInvites = db.all<InviteRow>(
      "SELECT * FROM invites WHERE LOWER(email) = ? AND revoked_at IS NULL AND accepted_at IS NULL AND (no_expiry = 1 OR expires_at > ?) ORDER BY sent_at ASC",
      [email, now],
    );
    if (pendingInvites.length > 0) {
      for (const inv of pendingInvites) {
        acceptInviteRow(db, inv, user.id, user.email, user.name);
      }
      const invitedWorkspace = resolveActiveWorkspace(db, user.id);
      if (invitedWorkspace) {
        return { user, team: invitedWorkspace.team, member: invitedWorkspace.member };
      }
    }

    const anyMembers = db.get<{ count: number }>("SELECT COUNT(*) AS count FROM members");
    const isBootstrap = (anyMembers?.count ?? 0) === 0;
    const isListedAdmin = Boolean(options.adminEmails?.has(email));
    const domain = email.split("@")[1] ?? "";
    const domainAllowed =
      !options.autoJoinDomains || options.autoJoinDomains.size === 0 || options.autoJoinDomains.has(domain);
    const canAutoJoin = allowAutoJoin && (isBootstrap || isListedAdmin || domainAllowed);
    if (!canAutoJoin) {
      throw new AccessDeniedError("You need an invite to access this workspace.");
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
      const isAdmin = (countRow?.count ?? 0) === 0 || isListedAdmin;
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

export function redeemMagicLink(
  db: Db,
  rawToken: string,
  providedName?: string,
): { user: UserRecord; team: TeamRecord; member: MemberRecord; acceptedNow: boolean } {
  const token = rawToken.trim();
  if (token.length < 20 || token.length > 100) {
    throw new Error("Invalid or expired invite link.");
  }
  const invite = db.get<InviteRow>("SELECT * FROM invites WHERE token_hash = ?", [hashInviteToken(token)]);
  const now = Date.now();
  if (!invite || invite.revoked_at !== null || isInviteExpired(invite, now)) {
    throw new Error("Invalid or expired invite link.");
  }
  const team = db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [invite.team_id]);
  if (!team || team.suspended_at !== null) {
    throw new AccessDeniedError("This workspace is unavailable.");
  }

  const email = invite.email.toLowerCase();

  if (invite.accepted_at !== null) {
    if (invite.reusable !== 1) {
      throw new Error("This invite link has already been used.");
    }
    const user = db.get<UserRecord>("SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1", [email]);
    const member = user
      ? db.get<MemberRecord>("SELECT * FROM members WHERE team_id = ? AND user_id = ?", [team.id, user.id])
      : undefined;
    if (!user || !member) {
      throw new AccessDeniedError("Your access to this workspace has been removed.");
    }
    db.transaction(() => {
      db.run("UPDATE members SET last_seen_at = ? WHERE id = ?", [now, member.id]);
      db.run(
        "INSERT INTO workspace_choices (user_id, team_id) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET team_id = excluded.team_id",
        [user.id, team.id],
      );
    });
    return { user, team, member: { ...member, last_seen_at: now }, acceptedNow: false };
  }

  return db.transaction(() => {
    let user = db.get<UserRecord>("SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1", [email]);
    if (!user) {
      const userId = newId("usr");
      const name = providedName?.trim() || email.split("@")[0] || "Guest";
      db.run(
        "INSERT INTO users (id, issuer, subject, email, name, avatar_url, created_at, updated_at) VALUES (?, 'magic', ?, ?, ?, NULL, ?, ?)",
        [userId, email, email, name, now, now],
      );
      user = db.get<UserRecord>("SELECT * FROM users WHERE id = ?", [userId]) as UserRecord;
    }

    acceptInviteRow(db, invite, user.id, user.email, user.name);
    const member = db.get<MemberRecord>("SELECT * FROM members WHERE team_id = ? AND user_id = ?", [team.id, user.id]);
    if (!member) {
      throw new AccessDeniedError("Could not join workspace.");
    }
    return { user, team, member, acceptedNow: true };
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
