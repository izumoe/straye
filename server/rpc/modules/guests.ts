import { randomBytes } from "node:crypto";
import type { MemberRecord } from "../../auth/session.ts";
import { newId } from "../../db/ids.ts";
import type { Db } from "../../db/types.ts";
import {
  type Access,
  assetUrl,
  type FileRow,
  type FolderRow,
  requireFile,
  requireFolder,
  requireRole,
} from "../context.ts";
import { refuse } from "../errors.ts";
import { createPersonResolver } from "../people.ts";
import type { RpcHandler } from "../router.ts";
import { hashInviteToken, type InviteRow, resolveInviteExpiry } from "./invites.ts";

const GRANT_DURATIONS_DAYS = [30, 90] as const;

interface GrantRow {
  id: string;
  team_id: string;
  user_id: string;
  folder_id: string | null;
  file_id: string | null;
  granted_by: string;
  expires_at: number | null;
  created_at: number;
}

function resolveTarget(ctx: { db: Db }, access: Access, args: Record<string, unknown>) {
  const folderId = typeof args.folderId === "string" ? args.folderId : undefined;
  const fileId = typeof args.fileId === "string" ? args.fileId : undefined;
  if (folderId && fileId) refuse("Share a project or a file, not both at once.");
  if (folderId) {
    const folder = requireFolder(ctx as never, access, folderId);
    return { kind: "folder" as const, folder, name: folder.name, folderId: folder.id, fileId: null };
  }
  if (fileId) {
    const file = requireFile(ctx as never, access, fileId);
    if (file.is_scratchpad === 1) refuse("Your Scratchpad is yours alone.");
    return { kind: "file" as const, file, name: file.name, folderId: null, fileId: file.id };
  }
  refuse("Pick a project or a file to share.");
}

function liveGrantsFor(db: Db, userId: string, teamId: string, now = Date.now()): GrantRow[] {
  return db.all<GrantRow>(
    "SELECT * FROM grants WHERE user_id = ? AND team_id = ? AND (expires_at IS NULL OR expires_at > ?)",
    [userId, teamId, now],
  );
}

function folderChain(db: Db, folderId: string | null): string[] {
  const chain: string[] = [];
  let current = folderId;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    chain.push(current);
    const row = db.get<{ parent_id: string | null }>("SELECT parent_id FROM folders WHERE id = ?", [current]);
    current = row?.parent_id ?? null;
  }
  return chain;
}

export const guestsModule: Record<string, RpcHandler> = {
  list(ctx) {
    const access = requireRole(ctx, "admin");
    const guests = ctx.db.all<MemberRecord>(
      "SELECT * FROM members WHERE team_id = ? AND role = 'guest' ORDER BY name ASC",
      [access.team.id],
    );
    return guests.map((guest) => {
      const grants = liveGrantsFor(ctx.db, guest.user_id, access.team.id);
      const accessList = grants
        .map((grant) => {
          const what = grant.folder_id
            ? ctx.db.get<{ name: string }>("SELECT name FROM folders WHERE id = ?", [grant.folder_id])
            : grant.file_id
              ? ctx.db.get<{ name: string }>("SELECT name FROM files WHERE id = ?", [grant.file_id])
              : undefined;
          if (!what) return null;
          return {
            grantId: grant.id,
            kind: grant.folder_id ? ("folder" as const) : ("file" as const),
            name: what.name,
            expiresAt: grant.expires_at ?? null,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);

      return {
        memberId: guest.id,
        userId: guest.user_id,
        name: guest.name,
        email: guest.email,
        lastSeenAt: guest.last_seen_at,
        access: accessList,
      };
    });
  },

  withAccess(ctx, args) {
    const access = requireRole(ctx, "viewer");
    const target = resolveTarget(ctx, access, args);
    const now = Date.now();
    const guestMembers = ctx.db.all<MemberRecord>(
      "SELECT * FROM members WHERE team_id = ? AND role = 'guest' ORDER BY name ASC",
      [access.team.id],
    );

    const guests: {
      grantId: string | null;
      userId: string;
      name: string;
      email: string;
      expiresAt: number | null;
      via: string | null;
    }[] = [];

    for (const guest of guestMembers) {
      const grants = liveGrantsFor(ctx.db, guest.user_id, access.team.id, now);
      const direct = grants.find((g) =>
        target.kind === "folder" ? g.folder_id === target.folderId : g.file_id === target.fileId,
      );
      if (direct) {
        guests.push({
          grantId: direct.id,
          userId: guest.user_id,
          name: guest.name,
          email: guest.email,
          expiresAt: direct.expires_at ?? null,
          via: null,
        });
        continue;
      }
      const startFolder = target.kind === "folder" ? target.folder.parent_id : target.file.folder_id;
      const chain = folderChain(ctx.db, startFolder);
      const viaId = chain.find((id) => grants.some((g) => g.folder_id === id));
      if (!viaId) continue;
      const via = ctx.db.get<{ name: string }>("SELECT name FROM folders WHERE id = ?", [viaId]);
      guests.push({
        grantId: null,
        userId: guest.user_id,
        name: guest.name,
        email: guest.email,
        expiresAt: null,
        via: via?.name ?? "a project",
      });
    }

    const invites = ctx.db.all<InviteRow>(
      "SELECT * FROM invites WHERE team_id = ? AND role = 'guest' AND revoked_at IS NULL AND accepted_at IS NULL AND (no_expiry = 1 OR expires_at > ?)",
      [access.team.id, now],
    );
    const invited = invites
      .filter((inv) =>
        target.kind === "folder" ? inv.grant_folder_id === target.folderId : inv.grant_file_id === target.fileId,
      )
      .map((inv) => ({
        inviteId: inv.id,
        email: inv.email,
        expiresAt: inv.no_expiry ? null : inv.expires_at,
      }));

    return { guests, invited };
  },

  share(ctx, args) {
    const access = requireRole(ctx, "editor");
    const target = resolveTarget(ctx, access, args);
    const emails = Array.isArray(args.emails)
      ? args.emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean)
      : [];
    if (emails.length === 0) refuse("Enter at least one email address.");

    const days =
      args.expiresInDays === undefined || args.expiresInDays === null ? undefined : Number(args.expiresInDays);
    if (days !== undefined && !GRANT_DURATIONS_DAYS.includes(days as 30 | 90)) {
      refuse("Access can last 30 or 90 days, or until it is removed.");
    }
    const now = Date.now();
    const expiresAt = days === undefined ? null : now + days * 24 * 60 * 60 * 1000;

    const outcomes: { email: string; kind: string; link?: string; inviteId?: string }[] = [];

    ctx.db.transaction(() => {
      for (const email of new Set(emails)) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) refuse(`Invalid email: ${email}`);
        const member = ctx.db.get<MemberRecord>("SELECT * FROM members WHERE team_id = ? AND LOWER(email) = ?", [
          access.team.id,
          email,
        ]);
        if (member && member.role !== "guest") {
          outcomes.push({ email, kind: "already_member" });
          continue;
        }
        if (member && member.role === "guest") {
          const existingGrant = ctx.db.get<GrantRow>(
            "SELECT * FROM grants WHERE team_id = ? AND user_id = ? AND COALESCE(folder_id, '') = ? AND COALESCE(file_id, '') = ?",
            [access.team.id, member.user_id, target.folderId ?? "", target.fileId ?? ""],
          );
          if (existingGrant) {
            ctx.db.run("UPDATE grants SET expires_at = ?, granted_by = ? WHERE id = ?", [
              expiresAt,
              access.userId,
              existingGrant.id,
            ]);
          } else {
            ctx.db.run(
              "INSERT INTO grants (id, team_id, user_id, folder_id, file_id, granted_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
              [
                newId("grt"),
                access.team.id,
                member.user_id,
                target.folderId,
                target.fileId,
                access.userId,
                expiresAt,
                now,
              ],
            );
          }
          ctx.db.run(
            "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, detail, at) VALUES (?, ?, 'guest.shared', ?, ?, ?, ?, ?)",
            [newId("evt"), access.team.id, access.userId, access.member.name, member.name, target.name, now],
          );
          outcomes.push({ email, kind: "shared" });
          continue;
        }

        const rawToken = randomBytes(24).toString("base64url");
        const inviteId = newId("inv");
        const inviteNoExpiry = expiresAt === null ? 1 : 0;
        const inviteExpiresAt = expiresAt ?? 0;
        ctx.db.run(
          "INSERT INTO invites (id, team_id, email, role, token_hash, expires_at, reusable, no_expiry, invited_by, inviter_name, grant_folder_id, grant_file_id, grant_expires_at, sent_at) VALUES (?, ?, ?, 'guest', ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)",
          [
            inviteId,
            access.team.id,
            email,
            hashInviteToken(rawToken),
            inviteExpiresAt,
            inviteNoExpiry,
            access.userId,
            access.member.name,
            target.folderId,
            target.fileId,
            expiresAt,
            now,
          ],
        );
        outcomes.push({
          email,
          kind: "invited",
          inviteId,
          link: `${ctx.siteUrl.replace(/\/+$/, "")}/join/${rawToken}`,
        });
      }
    });

    ctx.events.emit(access.team.id, "guests", "invites");
    return outcomes;
  },

  magicLink(ctx, args) {
    const access = requireRole(ctx, "editor");
    const memberId = String(args.memberId ?? "");
    const guest = ctx.db.get<MemberRecord>("SELECT * FROM members WHERE id = ? AND team_id = ? AND role = 'guest'", [
      memberId,
      access.team.id,
    ]);
    if (!guest) refuse("That guest is no longer on the team.");

    const now = Date.now();
    const { noExpiry, expiresAt } = resolveInviteExpiry(args.expiresInDays, 30, now);
    const rawToken = randomBytes(24).toString("base64url");
    const email = guest.email.toLowerCase();

    ctx.db.transaction(() => {
      ctx.db.run(
        "UPDATE invites SET revoked_at = ? WHERE team_id = ? AND LOWER(email) = ? AND reusable = 1 AND revoked_at IS NULL",
        [now, access.team.id, email],
      );
      ctx.db.run(
        "INSERT INTO invites (id, team_id, email, role, token_hash, expires_at, reusable, no_expiry, invited_by, inviter_name, sent_at, accepted_at) VALUES (?, ?, ?, 'guest', ?, ?, 1, ?, ?, ?, ?, ?)",
        [
          newId("inv"),
          access.team.id,
          email,
          hashInviteToken(rawToken),
          expiresAt,
          noExpiry,
          access.userId,
          access.member.name,
          now,
          now,
        ],
      );
    });

    ctx.events.emit(access.team.id, "guests");
    return {
      link: `${ctx.siteUrl.replace(/\/+$/, "")}/join/${rawToken}`,
      expiresAt: noExpiry ? null : expiresAt,
    };
  },

  unshare(ctx, args) {
    const access = requireRole(ctx, "editor");
    const grant = ctx.db.get<GrantRow>("SELECT * FROM grants WHERE id = ?", [String(args.grantId ?? "")]);
    if (!grant || grant.team_id !== access.team.id) return null;

    const guest = ctx.db.get<MemberRecord>("SELECT * FROM members WHERE team_id = ? AND user_id = ?", [
      grant.team_id,
      grant.user_id,
    ]);
    const what = grant.folder_id
      ? ctx.db.get<{ name: string }>("SELECT name FROM folders WHERE id = ?", [grant.folder_id])
      : grant.file_id
        ? ctx.db.get<{ name: string }>("SELECT name FROM files WHERE id = ?", [grant.file_id])
        : undefined;

    ctx.db.transaction(() => {
      ctx.db.run("DELETE FROM grants WHERE id = ?", [grant.id]);
      ctx.db.run(
        "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, detail, at) VALUES (?, ?, 'guest.unshared', ?, ?, ?, ?, ?)",
        [
          newId("evt"),
          grant.team_id,
          access.userId,
          access.member.name,
          guest?.name ?? "a guest",
          what?.name ?? null,
          Date.now(),
        ],
      );
    });
    ctx.events.emit(access.team.id, "guests");
    return null;
  },

  setExpiry(ctx, args) {
    const access = requireRole(ctx, "admin");
    const grant = ctx.db.get<GrantRow>("SELECT * FROM grants WHERE id = ?", [String(args.grantId ?? "")]);
    if (!grant || grant.team_id !== access.team.id) refuse("That share no longer exists.");
    const days = args.expiresInDays === null ? null : Number(args.expiresInDays);
    if (days !== null && !GRANT_DURATIONS_DAYS.includes(days as 30 | 90)) {
      refuse("Access can last 30 or 90 days, or until it is removed.");
    }
    const expiresAt = days === null ? null : Date.now() + days * 24 * 60 * 60 * 1000;
    ctx.db.run("UPDATE grants SET expires_at = ? WHERE id = ?", [expiresAt, grant.id]);
    ctx.events.emit(access.team.id, "guests");
    return null;
  },

  shared(ctx) {
    const access = requireRole(ctx, "guest");
    const grants = liveGrantsFor(ctx.db, access.userId, access.team.id);
    const liveFiles = ctx.db.all<FileRow>(
      "SELECT * FROM files WHERE team_id = ? AND is_scratchpad = 0 AND archived_at IS NULL",
      [access.team.id],
    );
    const who = createPersonResolver(ctx.db, access.team.id, { hideEmails: true });
    const toView = (file: FileRow) => {
      const editor = file.last_edited_by ? who(file.last_edited_by) : null;
      return {
        _id: file.id,
        name: file.name,
        folderId: file.folder_id,
        createdAt: file.created_at,
        lastEditedAt: file.last_edited_at,
        lastOpenedAt: file.last_opened_at,
        createdByName: who(file.created_by).name,
        archivedAt: null,
        archivedByName: null,
        isScratchpad: false,
        isFavorite: false,
        thumbnailUrl: file.thumbnail_key ? assetUrl(file.thumbnail_key) : null,
        thumbnailAt: file.thumbnail_at,
        thumbnailFormat: file.thumbnail_format ?? 1,
        lastEditor: editor ? { name: editor.name, email: editor.email, kind: editor.kind } : null,
      };
    };

    const inProjects = new Set<string>();
    const projects: {
      _id: string;
      name: string;
      isProject: boolean;
      domain: string | null;
      imageUrl: string | null;
      expiresAt: number | null;
      files: ReturnType<typeof toView>[];
    }[] = [];

    for (const grant of grants) {
      if (!grant.folder_id) continue;
      const folder = ctx.db.get<FolderRow>("SELECT * FROM folders WHERE id = ?", [grant.folder_id]);
      if (!folder) continue;
      const inside = liveFiles.filter((file) => folderChain(ctx.db, file.folder_id).includes(folder.id));
      for (const f of inside) inProjects.add(f.id);
      inside.sort((a, b) => b.last_edited_at - a.last_edited_at);
      projects.push({
        _id: folder.id,
        name: folder.name,
        isProject: folder.is_project === 1,
        domain: folder.domain,
        imageUrl: folder.image_key ? assetUrl(folder.image_key) : null,
        expiresAt: grant.expires_at,
        files: inside.map(toView),
      });
    }

    const files = grants
      .filter((g) => g.file_id && !inProjects.has(g.file_id))
      .map((g) => {
        const file = liveFiles.find((f) => f.id === g.file_id);
        return file ? { file: toView(file), expiresAt: g.expires_at } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    projects.sort((a, b) => a.name.localeCompare(b.name));
    return { projects, files };
  },
};
