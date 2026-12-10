import type { MemberRecord, TeamRecord } from "../../auth/session.ts";
import { newId } from "../../db/ids.ts";
import type { Db } from "../../db/types.ts";
import { type Access, cleanFileName, type FileRow, type RpcContext, requireRole } from "../context.ts";
import { notAllowed, refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

const MAX_BATCH = 50;

function requireController(ctx: RpcContext): Access {
  const access = requireRole(ctx, "admin");
  if (access.team.kind !== "controller") notAllowed("Only managing team admins can do that.");
  return access;
}

function workspaceFor(db: Db, controllerTeamId: string, teamId: string): TeamRecord {
  const team = db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [teamId]);
  const ours =
    team && (team.id === controllerTeamId || (team.kind === "client" && team.managed_by === controllerTeamId));
  if (!team || !ours) refuse("That workspace isn't one your team manages.");
  if (team.delete_at !== null) refuse(`${team.name} is being deleted, so nothing can move into or out of it.`);
  return team;
}

function filesToTransfer(db: Db, controller: Access, rawIds: unknown, target: TeamRecord) {
  const unique = Array.isArray(rawIds) ? Array.from(new Set(rawIds.map(String))) : [];
  if (unique.length === 0) refuse("Pick at least one file.");
  if (unique.length > MAX_BATCH) refuse(`Move or copy up to ${MAX_BATCH} files at a time.`);
  const out: { file: FileRow; from: TeamRecord }[] = [];
  for (const id of unique) {
    const file = db.get<FileRow>("SELECT * FROM files WHERE id = ?", [id]);
    if (!file) refuse("One of those files no longer exists.");
    const from = workspaceFor(db, controller.team.id, file.team_id);
    if (from.id === target.id) refuse(`${file.name} is already in ${target.name}.`);
    if (file.is_scratchpad === 1 && file.owner_id !== controller.userId) refuse("That file no longer exists.");
    out.push({ file, from });
  }
  return out;
}

export const transfersModule: Record<string, RpcHandler> = {
  destinations(ctx) {
    const controller = requireController(ctx);
    const clients = ctx.db.all<TeamRecord>(
      "SELECT * FROM teams WHERE managed_by = ? AND kind = 'client' AND delete_at IS NULL ORDER BY name ASC",
      [controller.team.id],
    );
    return [controller.team, ...clients].map((team) => {
      const member = ctx.db.get<{ id: string }>("SELECT id FROM members WHERE user_id = ? AND team_id = ?", [
        controller.userId,
        team.id,
      ]);
      return {
        teamId: team.id,
        name: team.name,
        kind: team.kind,
        member: Boolean(member),
      };
    });
  },

  move(ctx, args) {
    const controller = requireController(ctx);
    const target = workspaceFor(ctx.db, controller.team.id, String(args.teamId ?? ""));
    const items = filesToTransfer(ctx.db, controller, args.fileIds, target);
    for (const { file } of items) {
      if (file.is_scratchpad === 1) refuse("A Scratchpad stays where it is. Copy it instead.");
    }

    const now = Date.now();
    const touchedTeams = new Set<string>([target.id]);

    ctx.db.transaction(() => {
      const targetMembers = new Set(
        ctx.db.all<MemberRecord>("SELECT user_id FROM members WHERE team_id = ?", [target.id]).map((m) => m.user_id),
      );
      for (const { file, from } of items) {
        touchedTeams.add(from.id);
        ctx.db.run("UPDATE files SET team_id = ?, folder_id = NULL WHERE id = ?", [target.id, file.id]);
        ctx.db.run("UPDATE versions SET team_id = ? WHERE file_id = ?", [target.id, file.id]);
        ctx.db.run("UPDATE comment_threads SET team_id = ? WHERE file_id = ?", [target.id, file.id]);
        ctx.db.run("UPDATE libraries SET team_id = ? WHERE file_id = ?", [target.id, file.id]);
        ctx.db.run("UPDATE library_versions SET team_id = ? WHERE file_id = ?", [target.id, file.id]);
        ctx.db.run("DELETE FROM team_shares WHERE library_file_id = ?", [file.id]);
        ctx.db.run("DELETE FROM grants WHERE file_id = ?", [file.id]);
        ctx.db.run("DELETE FROM editor_focus WHERE file_id = ?", [file.id]);

        const opens = ctx.db.all<{ user_id: string }>("SELECT user_id FROM opens WHERE file_id = ?", [file.id]);
        for (const o of opens) {
          if (targetMembers.has(o.user_id)) {
            ctx.db.run("UPDATE opens SET team_id = ? WHERE user_id = ? AND file_id = ?", [
              target.id,
              o.user_id,
              file.id,
            ]);
          } else {
            ctx.db.run("DELETE FROM opens WHERE user_id = ? AND file_id = ?", [o.user_id, file.id]);
          }
        }
        const favs = ctx.db.all<{ user_id: string }>("SELECT user_id FROM favorites WHERE file_id = ?", [file.id]);
        for (const f of favs) {
          if (!targetMembers.has(f.user_id)) {
            ctx.db.run("DELETE FROM favorites WHERE user_id = ? AND file_id = ?", [f.user_id, file.id]);
          }
        }

        ctx.db.run(
          "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, detail, at) VALUES (?, ?, 'file.moved', ?, ?, ?, ?, ?)",
          [newId("evt"), target.id, controller.userId, controller.member.name, file.name, from.name, now],
        );
      }
    });

    for (const teamId of touchedTeams) ctx.events.emit(teamId, "files", "folders", "favorites", "libraries");
    const isMember = Boolean(
      ctx.db.get<{ id: string }>("SELECT id FROM members WHERE user_id = ? AND team_id = ?", [
        controller.userId,
        target.id,
      ]),
    );
    return { moved: items.length, teamName: target.name, member: isMember };
  },

  copy(ctx, args) {
    const controller = requireController(ctx);
    const target = workspaceFor(ctx.db, controller.team.id, String(args.teamId ?? ""));
    const items = filesToTransfer(ctx.db, controller, args.fileIds, target);
    const now = Date.now();
    const copies: { id: string; from: string }[] = [];

    ctx.db.transaction(() => {
      for (const { file, from } of items) {
        const id = newId("file");
        const name = cleanFileName(file.is_scratchpad === 1 ? `${file.name} from ${from.name}` : file.name);
        ctx.db.run(
          "INSERT INTO files (id, team_id, name, created_by, last_edited_at, is_scratchpad, thumbnail_key, thumbnail_at, thumbnail_format, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)",
          [
            id,
            target.id,
            name,
            controller.userId,
            now,
            file.thumbnail_key,
            file.thumbnail_at,
            file.thumbnail_format,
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
        ctx.db.run(
          "INSERT INTO events (id, team_id, kind, actor_id, actor_name, subject, detail, at) VALUES (?, ?, 'file.copied', ?, ?, ?, ?, ?)",
          [newId("evt"), target.id, controller.userId, controller.member.name, file.name, from.name, now],
        );
        copies.push({ id, from: file.id });
      }
    });

    ctx.events.emit(target.id, "files");
    return { copies, teamName: target.name };
  },
};
