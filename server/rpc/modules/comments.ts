import { newId } from "../../db/ids.ts";
import type { Db } from "../../db/types.ts";
import { hasRole, requireFile, requireRole } from "../context.ts";
import { refuse } from "../errors.ts";
import { createPersonResolver } from "../people.ts";
import type { RpcHandler } from "../router.ts";

const MAX_BODY = 4000;
const MAX_THREADS = 500;

interface ThreadRow {
  id: string;
  file_id: string;
  team_id: string;
  page_id: string;
  node_id: string | null;
  offset_x: number;
  offset_y: number;
  x: number;
  y: number;
  created_by: string;
  last_activity_at: number;
  last_activity_by: string;
  reply_count: number;
  resolved_at: number | null;
  resolved_by: string | null;
}

interface CommentRow {
  id: string;
  thread_id: string;
  file_id: string;
  author_id: string;
  body: string;
  mentions_json: string;
  edited_at: number | null;
  created_at: number;
}

function cleanBody(body: string): string {
  const clean = body
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!clean) refuse("Write something first.");
  if (clean.length > MAX_BODY) refuse(`Comments can be up to ${MAX_BODY} characters.`);
  return clean;
}

function cleanMentions(db: Db, teamId: string, raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw.map(String) : [];
  const unique = Array.from(new Set(list)).slice(0, 20);
  if (!unique.length) return [];
  const members = db.all<{ user_id: string }>("SELECT user_id FROM members WHERE team_id = ?", [teamId]);
  const team = new Set(members.map((m) => m.user_id));
  return unique.filter((id) => team.has(id));
}

function markRead(db: Db, userId: string, threadId: string, fileId: string, at = Date.now()): void {
  db.run(
    "INSERT INTO comment_reads (user_id, thread_id, file_id, read_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, thread_id) DO UPDATE SET read_at = excluded.read_at",
    [userId, threadId, fileId, at],
  );
}

function touchThread(db: Db, threadId: string, fileId: string, userId: string): void {
  const now = Date.now();
  db.run("UPDATE comment_threads SET last_activity_at = ?, last_activity_by = ? WHERE id = ?", [now, userId, threadId]);
  markRead(db, userId, threadId, fileId, now);
}

function parseMentions(json: string): string[] {
  try {
    return JSON.parse(json) as string[];
  } catch {
    return [];
  }
}

export const commentsModule: Record<string, RpcHandler> = {
  threads(ctx, args) {
    const access = requireRole(ctx, "guest");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const rows = ctx.db.all<ThreadRow>(
      "SELECT * FROM comment_threads WHERE file_id = ? ORDER BY last_activity_at DESC LIMIT ?",
      [file.id, MAX_THREADS],
    );
    const reads = ctx.db.all<{ thread_id: string; read_at: number }>(
      "SELECT thread_id, read_at FROM comment_reads WHERE user_id = ? AND file_id = ?",
      [access.userId, file.id],
    );
    const readAt = new Map(reads.map((r) => [r.thread_id, r.read_at]));
    const who = createPersonResolver(ctx.db, file.team_id, { hideEmails: access.member.role === "guest" });

    return rows.map((thread) => {
      const comments = ctx.db.all<CommentRow>("SELECT * FROM comments WHERE thread_id = ? ORDER BY created_at ASC", [
        thread.id,
      ]);
      const first = comments[0];
      const unread =
        thread.last_activity_by !== access.userId && (readAt.get(thread.id) ?? 0) < thread.last_activity_at;
      return {
        _id: thread.id,
        pageId: thread.page_id,
        nodeId: thread.node_id ?? null,
        offset: { x: thread.offset_x, y: thread.offset_y },
        x: thread.x,
        y: thread.y,
        createdAt: first?.created_at ?? thread.last_activity_at,
        author: who(thread.created_by),
        body: first?.body ?? "",
        replyCount: Math.max(0, comments.length - 1),
        lastActivityAt: thread.last_activity_at,
        resolved: thread.resolved_at !== null,
        unread,
        participants: Array.from(new Set(comments.map((c) => c.author_id))),
      };
    });
  },

  thread(ctx, args) {
    const access = requireRole(ctx, "guest");
    const thread = ctx.db.get<ThreadRow>("SELECT * FROM comment_threads WHERE id = ?", [String(args.threadId ?? "")]);
    if (!thread) return null;
    const file = requireFile(ctx, access, thread.file_id);
    const comments = ctx.db.all<CommentRow>("SELECT * FROM comments WHERE thread_id = ? ORDER BY created_at ASC", [
      thread.id,
    ]);
    const who = createPersonResolver(ctx.db, file.team_id, { hideEmails: access.member.role === "guest" });
    const admin = hasRole(access.member.role, "admin");

    return comments.map((comment) => ({
      _id: comment.id,
      author: who(comment.author_id),
      body: comment.body,
      mentions: parseMentions(comment.mentions_json),
      createdAt: comment.created_at,
      editedAt: comment.edited_at ?? null,
      mine: comment.author_id === access.userId,
      canDelete: comment.author_id === access.userId || admin,
    }));
  },

  create(ctx, args) {
    const access = requireRole(ctx, "guest");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const body = cleanBody(String(args.body ?? ""));
    const offset = (args.offset ?? {}) as { x?: number; y?: number };
    const x = Number(args.x);
    const y = Number(args.y);
    const ox = Number(offset.x);
    const oy = Number(offset.y);
    const pageId = String(args.pageId ?? "");
    const nodeId = typeof args.nodeId === "string" ? args.nodeId : null;

    if (![ox, oy, x, y].every(Number.isFinite) || pageId.length > 64 || (nodeId?.length ?? 0) > 64) {
      refuse("That spot can't hold a comment.");
    }

    const now = Date.now();
    const threadId = newId("thr");
    const commentId = newId("cmt");
    const mentions = cleanMentions(ctx.db, file.team_id, args.mentions);

    ctx.db.transaction(() => {
      ctx.db.run(
        "INSERT INTO comment_threads (id, file_id, team_id, page_id, node_id, offset_x, offset_y, x, y, created_by, last_activity_at, last_activity_by, reply_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
        [threadId, file.id, file.team_id, pageId, nodeId, ox, oy, x, y, access.userId, now, access.userId],
      );
      ctx.db.run(
        "INSERT INTO comments (id, thread_id, file_id, author_id, body, mentions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [commentId, threadId, file.id, access.userId, body, JSON.stringify(mentions), now],
      );
      markRead(ctx.db, access.userId, threadId, file.id, now);
    });

    ctx.events.emit(access.team.id, `comments:${file.id}`);
    return threadId;
  },

  reply(ctx, args) {
    const access = requireRole(ctx, "guest");
    const thread = ctx.db.get<ThreadRow>("SELECT * FROM comment_threads WHERE id = ?", [String(args.threadId ?? "")]);
    if (!thread) refuse("That comment was deleted.");
    const file = requireFile(ctx, access, thread.file_id);
    const body = cleanBody(String(args.body ?? ""));
    const mentions = cleanMentions(ctx.db, file.team_id, args.mentions);
    const commentId = newId("cmt");
    const now = Date.now();

    ctx.db.transaction(() => {
      ctx.db.run(
        "INSERT INTO comments (id, thread_id, file_id, author_id, body, mentions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [commentId, thread.id, thread.file_id, access.userId, body, JSON.stringify(mentions), now],
      );
      ctx.db.run("UPDATE comment_threads SET reply_count = reply_count + 1 WHERE id = ?", [thread.id]);
      touchThread(ctx.db, thread.id, thread.file_id, access.userId);
    });

    ctx.events.emit(access.team.id, `comments:${thread.file_id}`);
    return commentId;
  },

  edit(ctx, args) {
    const access = requireRole(ctx, "guest");
    const comment = ctx.db.get<CommentRow>("SELECT * FROM comments WHERE id = ?", [String(args.commentId ?? "")]);
    if (!comment) refuse("That comment was deleted.");
    const thread = ctx.db.get<ThreadRow>("SELECT * FROM comment_threads WHERE id = ?", [comment.thread_id]);
    if (!thread) refuse("That comment was deleted.");
    const file = requireFile(ctx, access, thread.file_id);
    if (comment.author_id !== access.userId) refuse("You can only edit your own comments.");

    const mentions = cleanMentions(ctx.db, file.team_id, args.mentions);
    ctx.db.run("UPDATE comments SET body = ?, mentions_json = ?, edited_at = ? WHERE id = ?", [
      cleanBody(String(args.body ?? "")),
      JSON.stringify(mentions),
      Date.now(),
      comment.id,
    ]);
    ctx.events.emit(access.team.id, `comments:${thread.file_id}`);
    return null;
  },

  remove(ctx, args) {
    const access = requireRole(ctx, "guest");
    const comment = ctx.db.get<CommentRow>("SELECT * FROM comments WHERE id = ?", [String(args.commentId ?? "")]);
    if (!comment) return { threadDeleted: false };
    const thread = ctx.db.get<ThreadRow>("SELECT * FROM comment_threads WHERE id = ?", [comment.thread_id]);
    if (!thread) return { threadDeleted: false };
    requireFile(ctx, access, thread.file_id);

    if (comment.author_id !== access.userId && !hasRole(access.member.role, "admin")) {
      refuse("You can only delete your own comments.");
    }

    const comments = ctx.db.all<{ id: string }>("SELECT id FROM comments WHERE thread_id = ? ORDER BY created_at ASC", [
      thread.id,
    ]);
    if (comments[0]?.id === comment.id) {
      ctx.db.run("DELETE FROM comment_threads WHERE id = ?", [thread.id]);
      ctx.events.emit(access.team.id, `comments:${thread.file_id}`);
      return { threadDeleted: true };
    }

    ctx.db.transaction(() => {
      ctx.db.run("DELETE FROM comments WHERE id = ?", [comment.id]);
      ctx.db.run("UPDATE comment_threads SET reply_count = MAX(0, reply_count - 1) WHERE id = ?", [thread.id]);
    });
    ctx.events.emit(access.team.id, `comments:${thread.file_id}`);
    return { threadDeleted: false };
  },

  setResolved(ctx, args) {
    const access = requireRole(ctx, "guest");
    const thread = ctx.db.get<ThreadRow>("SELECT * FROM comment_threads WHERE id = ?", [String(args.threadId ?? "")]);
    if (!thread) refuse("That comment was deleted.");
    requireFile(ctx, access, thread.file_id);

    const resolved = Boolean(args.resolved);
    if (resolved === (thread.resolved_at !== null)) return null;

    ctx.db.transaction(() => {
      if (resolved) {
        ctx.db.run("UPDATE comment_threads SET resolved_at = ?, resolved_by = ? WHERE id = ?", [
          Date.now(),
          access.userId,
          thread.id,
        ]);
      } else {
        ctx.db.run("UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL WHERE id = ?", [thread.id]);
      }
      touchThread(ctx.db, thread.id, thread.file_id, access.userId);
    });

    ctx.events.emit(access.team.id, `comments:${thread.file_id}`);
    return null;
  },

  move(ctx, args) {
    const access = requireRole(ctx, "guest");
    const thread = ctx.db.get<ThreadRow>("SELECT * FROM comment_threads WHERE id = ?", [String(args.threadId ?? "")]);
    if (!thread) refuse("That comment was deleted.");
    requireFile(ctx, access, thread.file_id);

    if (thread.created_by !== access.userId && !hasRole(access.member.role, "admin")) {
      refuse("Only the person who started a thread can move it.");
    }
    const offset = (args.offset ?? {}) as { x?: number; y?: number };
    const x = Number(args.x);
    const y = Number(args.y);
    const ox = Number(offset.x);
    const oy = Number(offset.y);
    const nodeId = typeof args.nodeId === "string" ? args.nodeId : null;
    if (![ox, oy, x, y].every(Number.isFinite) || (nodeId?.length ?? 0) > 64) {
      refuse("That spot can't hold a comment.");
    }

    ctx.db.run("UPDATE comment_threads SET node_id = ?, offset_x = ?, offset_y = ?, x = ?, y = ? WHERE id = ?", [
      nodeId,
      ox,
      oy,
      x,
      y,
      thread.id,
    ]);
    ctx.events.emit(access.team.id, `comments:${thread.file_id}`);
    return null;
  },

  setRead(ctx, args) {
    const access = requireRole(ctx, "guest");
    const thread = ctx.db.get<ThreadRow>("SELECT * FROM comment_threads WHERE id = ?", [String(args.threadId ?? "")]);
    if (!thread) refuse("That comment was deleted.");
    requireFile(ctx, access, thread.file_id);

    if (args.read) {
      markRead(ctx.db, access.userId, thread.id, thread.file_id);
    } else {
      ctx.db.transaction(() => {
        markRead(ctx.db, access.userId, thread.id, thread.file_id, thread.last_activity_at - 1);
        if (thread.last_activity_by === access.userId) {
          ctx.db.run("UPDATE comment_threads SET last_activity_by = '' WHERE id = ?", [thread.id]);
        }
      });
    }
    ctx.events.emit(access.team.id, `comments:${thread.file_id}`);
    return null;
  },
};
