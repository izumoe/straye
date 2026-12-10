import type { Hocuspocus } from "@hocuspocus/server";
import { CanvasDoc, catchUpRenames, type NodeData, type NodeSpec, ShellDoc } from "@straye/doc";
import { installDocEngines } from "@straye/doc/engines";
import * as Y from "yjs";
import { type DocIO, hostDocOp } from "../../src/lib/server/mcp/doc-host.ts";
import type { McpBackend } from "../../src/lib/server/mcp/handler.ts";
import { type FileRef, type Identity, KeyRefused } from "../../src/lib/server/mcp/identity.ts";
import { ToolError, type ToolResult } from "../../src/lib/server/mcp/results.ts";
import { type RenderFont, renderRoomHtml } from "../../src/lib/server/mcp/room-rpc.ts";
import { callTool, type McpOp, type ToolHost } from "../../src/lib/server/mcp/tools.ts";
import { agentUserId, WORKING_MS } from "../../src/lib/server/mcp/working.ts";
import {
  copyForDuplicate,
  type DuplicateCopy,
  type MoveTarget,
  receiveDuplicate,
  receiveMove,
  releaseMove,
  takeForMove,
} from "../../src/lib/server/page-ops.ts";
import { publicFetch } from "../../src/lib/server/render/network.ts";
import { thumbnailPage } from "../../src/lib/server/room-thumbnail.ts";
import type { MemberRecord, Role, TeamRecord } from "../auth/session.ts";
import type { BlobStore } from "../blobs/types.ts";
import { newId } from "../db/ids.ts";
import type { Db } from "../db/types.ts";
import {
  assetKeyFromUrl,
  assetUrl,
  bareType,
  CONTENT_TYPES,
  IMAGE_TYPES,
  MAX_ASSET_BYTES,
  newAssetKey,
} from "../lib/assets.ts";
import { cleanFileName, type FileRow, featureOn, isPaused } from "../rpc/context.ts";
import type { EventBus } from "../rpc/events.ts";
import { buildSeedShellState, recordOpen, touchedAt } from "../rpc/modules/files.ts";
import { listTeamFonts } from "../rpc/modules/fonts.ts";
import { createPersonResolver } from "../rpc/people.ts";
import { applyUpdateToDoc, publishPage, readDocState } from "../sync/docStore.ts";

installDocEngines();

export interface McpBackendDeps {
  db: Db;
  blobs: BlobStore;
  events: EventBus;
  hocuspocus?: Hocuspocus;
  siteUrl: string;
}

interface AccessKeyRow {
  id: string;
  team_id: string;
  name: string;
  hash: string;
  prefix: string;
  last4: string;
  last_used_at: number | null;
  created_by: string;
  revoked_at: number | null;
  role: Role | null;
  call_count: number;
  client_name: string | null;
  created_at: number;
}

interface FocusRow {
  user_id: string;
  team_id: string;
  file_id: string;
  page_id: string | null;
  selection_json: string;
  at: number;
}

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

const ROLE_RANK: Record<Role, number> = { guest: 0, viewer: 1, editor: 2, admin: 3 };
const ROOM_ID = /^[\w-]{1,64}$/;
const PREVIEW_SUFFIX = "... [truncated]";
const LOAD = Symbol("mcp-load");

type ResolvedAccess = {
  key: AccessKeyRow;
  team: TeamRecord;
  member: MemberRecord;
  role: Identity["role"];
  identity: Identity;
};

function capRole(memberRole: Role, keyRole: Role | null): Identity["role"] {
  const targetRank = Math.min(ROLE_RANK[memberRole] ?? 0, keyRole ? (ROLE_RANK[keyRole] ?? 1) : 3);
  if (targetRank >= ROLE_RANK.admin) return "admin";
  if (targetRank >= ROLE_RANK.editor) return "editor";
  return "viewer";
}

function resolveKeyAccess(db: Db, hash: string): ResolvedAccess {
  const key = db.get<AccessKeyRow>("SELECT * FROM access_keys WHERE hash = ? AND revoked_at IS NULL", [hash]);
  if (!key) {
    throw new KeyRefused("That access key isn't valid anymore. Make a new one on the Agents page.");
  }
  const team = db.get<TeamRecord>("SELECT * FROM teams WHERE id = ?", [key.team_id]);
  if (!team || isPaused(team)) {
    throw new KeyRefused("This workspace isn't accepting agent requests right now.");
  }
  if (!featureOn(team, "agents")) {
    throw new KeyRefused(
      "Agents are off for this workspace. Ask the team that manages this workspace to turn them on.",
    );
  }
  const member = db.get<MemberRecord>("SELECT * FROM members WHERE team_id = ? AND user_id = ?", [
    team.id,
    key.created_by,
  ]);
  if (!member || member.role === "guest") {
    throw new KeyRefused("The owner of this access key is no longer a member of the workspace.");
  }
  const role = capRole(member.role, key.role);
  return {
    key,
    team,
    member,
    role,
    identity: {
      kind: "key",
      keyId: key.id,
      keyName: key.name,
      clientName: key.client_name ?? null,
      userId: member.user_id,
      userName: member.name,
      teamId: team.id,
      teamName: team.name,
      role,
    },
  };
}

function visibleFileForKey(db: Db, access: ResolvedAccess, fileId: string): FileRow | null {
  const row = db.get<FileRow>("SELECT * FROM files WHERE id = ?", [fileId]);
  if (!row || row.team_id !== access.team.id || row.archived_at !== null) return null;
  if (row.is_scratchpad === 1 && row.owner_id !== access.member.user_id) return null;
  return row;
}

function requireFileForKey(db: Db, access: ResolvedAccess, fileId: string): FileRow {
  const row = visibleFileForKey(db, access, fileId);
  if (!row) throw new ToolError(`File not found: "${fileId}". It may have been deleted, or it is not yours to see.`);
  return row;
}

function requireEditorKey(access: ResolvedAccess): void {
  if (access.role === "viewer") {
    throw new ToolError("This access key belongs to a viewer, so it can read files but not change them.");
  }
}

function focusForUser(db: Db, userId: string): FocusRow | null {
  return db.get<FocusRow>("SELECT * FROM editor_focus WHERE user_id = ?", [userId]) ?? null;
}

function parseSelection(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

function parseMentions(json: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

function previewText(body: string, length: number): { text: string; truncated: boolean } {
  if (body.length <= length) return { text: body, truncated: false };
  let cut = body.slice(0, Math.max(0, length - PREVIEW_SUFFIX.length));
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return { text: `${cut}${PREVIEW_SUFFIX}`, truncated: true };
}

const asInt = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(Math.floor(value), min), max) : fallback;
const asStr = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

export function createMcpBackend(deps: McpBackendDeps): McpBackend {
  const siteOrigin = deps.siteUrl.replace(/\/+$/, "");
  const assetUrlFull = (key: string) => `${siteOrigin}${assetUrl(key)}`;
  const onceStore = new Map<string, string>();
  const pendingMovesStore = new Map<string, { nodeId: string; from: string; to: string }>();
  const workingStore = new Map<string, { pageId: string | null; nodes: Map<string, number> }>();

  function toRenderFonts(teamId: string): RenderFont[] {
    return listTeamFonts(deps.db, teamId).map((f) => ({
      family: f.family,
      weight: f.weight,
      style: f.style,
      url: f.url.startsWith("/") ? `${siteOrigin}${f.url}` : f.url,
    }));
  }

  async function runOnPage<T>(
    fileId: string,
    pageId: string,
    by: string | null,
    work: (page: CanvasDoc) => T | Promise<T>,
  ): Promise<T> {
    if (!ROOM_ID.test(pageId)) throw new ToolError(`That isn't a page of this file: ${pageId}`);
    const [shellState, pageState] = await Promise.all([
      readDocState(deps, fileId, "shell"),
      readDocState(deps, fileId, pageId),
    ]);
    const shellYdoc = new Y.Doc();
    const pageYdoc = new Y.Doc();
    Y.applyUpdate(shellYdoc, shellState, LOAD);
    Y.applyUpdate(pageYdoc, pageState, LOAD);
    const shellMade: Uint8Array[] = [];
    const pageMade: Uint8Array[] = [];
    const onShell = (u: Uint8Array, origin: unknown) => {
      if (origin !== LOAD) shellMade.push(u);
    };
    const onPage = (u: Uint8Array, origin: unknown) => {
      if (origin !== LOAD) pageMade.push(u);
    };
    shellYdoc.on("update", onShell);
    pageYdoc.on("update", onPage);
    const shellDoc = new ShellDoc(shellYdoc);
    const page = new CanvasDoc(pageYdoc, { shell: shellDoc, pageId, origin: "renames" });
    try {
      catchUpRenames(page);
      const result = await work(page);
      if (by) {
        if (shellMade.length > 0) {
          await applyUpdateToDoc(deps, fileId, "shell", Y.mergeUpdates(shellMade), by);
        }
        if (pageMade.length > 0) {
          await applyUpdateToDoc(deps, fileId, pageId, Y.mergeUpdates(pageMade), by);
          await publishPage(deps, fileId, pageId);
        }
      }
      return result;
    } finally {
      shellYdoc.off("update", onShell);
      pageYdoc.off("update", onPage);
      page.dispose();
      pageYdoc.destroy();
      shellYdoc.destroy();
    }
  }

  async function scanPages(fileId: string) {
    const shellState = await readDocState(deps, fileId, "shell");
    const shellYdoc = new Y.Doc();
    Y.applyUpdate(shellYdoc, shellState, LOAD);
    const shellDoc = new ShellDoc(shellYdoc);
    const shellPages = shellDoc.pages();
    const findNodePage = new Map<string, string>();
    const pageTexts = new Map<string, string[]>();

    try {
      for (const pageMeta of shellPages) {
        const pageState = await readDocState(deps, fileId, pageMeta.id);
        const pageYdoc = new Y.Doc();
        Y.applyUpdate(pageYdoc, pageState, LOAD);
        const page = new CanvasDoc(pageYdoc, { shell: shellDoc, pageId: pageMeta.id });
        const texts: string[] = [];
        try {
          for (const nodeId of page.nodesMap.keys()) {
            findNodePage.set(nodeId, pageMeta.id);
            const raw = page.rawNode(nodeId);
            if (raw?.text) texts.push(raw.text.toLowerCase());
          }
          pageTexts.set(pageMeta.id, texts);
        } finally {
          page.dispose();
          pageYdoc.destroy();
        }
      }
    } finally {
      shellYdoc.destroy();
    }

    return {
      shellPages,
      findNodePage,
      textMatchPages: (prefix: string) => {
        const clean = prefix.toLowerCase();
        if (!clean) return [];
        const matched: string[] = [];
        for (const pageMeta of shellPages) {
          const texts = pageTexts.get(pageMeta.id) ?? [];
          if (texts.some((t) => t.startsWith(clean))) matched.push(pageMeta.id);
        }
        return matched;
      },
    };
  }

  function runCommentOp<T>(op: McpOp, args: Record<string, unknown>): T {
    const hash = String(args.hash ?? "");
    const access = resolveKeyAccess(deps.db, hash);
    const file = requireFileForKey(deps.db, access, String(args.fileId ?? ""));
    const who = createPersonResolver(deps.db, file.team_id);

    const threadsWithMessages = () => {
      const threads = deps.db.all<ThreadRow>("SELECT * FROM comment_threads WHERE file_id = ?", [file.id]);
      const out: { thread: ThreadRow; messages: CommentRow[] }[] = [];
      for (const thread of threads) {
        const messages = deps.db.all<CommentRow>("SELECT * FROM comments WHERE thread_id = ? ORDER BY created_at ASC", [
          thread.id,
        ]);
        if (messages.length > 0) out.push({ thread, messages });
      }
      return out;
    };

    const statusOf = (thread: ThreadRow) => (thread.resolved_at === null ? "open" : "resolved");
    const pinOf = (thread: ThreadRow) => thread.node_id ?? `root_node_${thread.page_id}`;
    const createdOf = (messages: CommentRow[], thread: ThreadRow) =>
      Math.round(messages[0]?.created_at ?? thread.last_activity_at);
    const threadUpdatedOf = (messages: CommentRow[], thread: ThreadRow) =>
      Math.round(Math.max(thread.last_activity_at, createdOf(messages, thread)));

    if (op === "listCommentThreads") {
      const query = (args.query && typeof args.query === "object" ? args.query : {}) as Record<string, unknown>;
      const pageOrder = asStrings(args.pageOrder);
      const me = (id: string | undefined) => (id === "current-user" ? access.member.user_id : id);
      const status = query.status === "resolved" || query.status === "all" ? query.status : "open";
      const limit = asInt(query.limit, 50, 1, 200);
      const offset = asInt(query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
      const previewLength = asInt(query.previewLength, 240, 20, 1000);
      let pageId = asStr(query.pageId);
      if (!pageId && query.currentPageOnly === true) {
        const focus = focusForUser(deps.db, access.member.user_id);
        pageId = focus?.file_id === file.id && focus.page_id ? focus.page_id : pageOrder[0];
      }
      const nodeId = asStr(query.nodeId);
      const participant = me(asStr(query.participantUserId));
      const starter = me(asStr(query.threadAuthorUserId));
      const search = asStr(query.search)?.trim().toLocaleLowerCase();
      const firstOnly = query.searchScope === "first-message";

      const matches = threadsWithMessages().filter(({ thread, messages }) => {
        if (pageId && thread.page_id !== pageId) return false;
        if (nodeId && pinOf(thread) !== nodeId) return false;
        if (starter && thread.created_by !== starter) return false;
        if (participant && !messages.some((m) => m.author_id === participant)) return false;
        if (status !== "all" && statusOf(thread) !== status) return false;
        if (search) {
          const first = messages[0];
          if (!first) return false;
          const parts = firstOnly
            ? [who(first.author_id).name, first.body]
            : [
                who(thread.created_by).name,
                ...messages.map((m) => who(m.author_id).name),
                ...messages.map((m) => m.body),
              ];
          if (!parts.filter(Boolean).join("\n").toLocaleLowerCase().includes(search)) return false;
        }
        return true;
      });

      const direction = query.sortDirection === "desc" ? -1 : 1;
      const sortField = query.sortField === "createdAt" || query.sortField === "updatedAt" ? query.sortField : "page";
      const pageIndex = (id: string) => {
        const idx = pageOrder.indexOf(id);
        return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
      };
      matches.sort((a, b) =>
        sortField === "page"
          ? (pageIndex(a.thread.page_id) - pageIndex(b.thread.page_id)) * direction ||
            createdOf(a.messages, a.thread) - createdOf(b.messages, b.thread)
          : sortField === "createdAt"
            ? (createdOf(a.messages, a.thread) - createdOf(b.messages, b.thread)) * direction
            : (threadUpdatedOf(a.messages, a.thread) - threadUpdatedOf(b.messages, b.thread)) * direction,
      );

      const page = matches.slice(offset, offset + limit);
      const commentThreads = page.map(({ thread, messages }) => {
        const first = messages[0] as CommentRow;
        const cut = previewText(first.body, previewLength);
        return {
          commentThreadId: thread.id,
          pageId: thread.page_id,
          pageName: null,
          nodeId: pinOf(thread),
          node: null,
          status: statusOf(thread),
          createdAt: createdOf(messages, thread),
          updatedAt: threadUpdatedOf(messages, thread),
          messageCount: messages.length,
          replyCount: Math.max(0, messages.length - 1),
          authorUserId: thread.created_by,
          authorDisplayName: who(thread.created_by).name,
          firstMessagePreview: {
            messageId: first.id,
            authorUserId: first.author_id,
            authorDisplayName: who(first.author_id).name,
            text: cut.text,
            truncated: cut.truncated,
            createdAt: Math.round(first.created_at),
            updatedAt: Math.round(first.edited_at ?? first.created_at),
          },
        };
      });
      const truncated = offset + page.length < matches.length;
      return {
        commentThreads,
        count: matches.length,
        offset,
        ...(truncated
          ? {
              truncated: true,
              truncatedMessage: `Showing ${page.length} of ${matches.length} matching comment threads. Increase offset to see more.`,
            }
          : {}),
      } as T;
    }

    if (op === "getCommentThread") {
      const threadId = String(args.commentThreadId ?? "");
      const thread = deps.db.get<ThreadRow>("SELECT * FROM comment_threads WHERE id = ? AND file_id = ?", [
        threadId,
        file.id,
      ]);
      const messages = thread
        ? deps.db.all<CommentRow>("SELECT * FROM comments WHERE thread_id = ? ORDER BY created_at ASC", [thread.id])
        : [];
      if (!thread || messages.length === 0) {
        throw new ToolError(`Comment thread not found: ${threadId}`);
      }
      return {
        commentThreadId: thread.id,
        pageId: thread.page_id,
        pageName: null,
        nodeId: pinOf(thread),
        node: null,
        status: statusOf(thread),
        xOffset: thread.offset_x,
        yOffset: thread.offset_y,
        createdAt: createdOf(messages, thread),
        updatedAt: threadUpdatedOf(messages, thread),
        authorUserId: thread.created_by,
        authorDisplayName: who(thread.created_by).name,
        messageCount: messages.length,
        replyCount: Math.max(0, messages.length - 1),
        messages: messages.map((m) => ({
          messageId: m.id,
          authorUserId: m.author_id,
          authorDisplayName: who(m.author_id).name,
          text: m.body,
          mentions: parseMentions(m.mentions_json),
          reactions: [],
          attachments: [],
          createdAt: Math.round(m.created_at),
          updatedAt: Math.round(m.edited_at ?? m.created_at),
        })),
      } as T;
    }

    if (op === "listCommentThreadAuthors") {
      const pageId = asStr(args.pageId);
      const tally = new Map<
        string,
        { userId: string; threadsStarted: number; messageCount: number; lastActivityAt: number }
      >();
      const entry = (userId: string) => {
        const existing = tally.get(userId) ?? { userId, threadsStarted: 0, messageCount: 0, lastActivityAt: 0 };
        tally.set(userId, existing);
        return existing;
      };
      for (const { thread, messages } of threadsWithMessages()) {
        if (pageId && thread.page_id !== pageId) continue;
        const starter = entry(thread.created_by);
        starter.threadsStarted++;
        starter.lastActivityAt = Math.max(starter.lastActivityAt, createdOf(messages, thread));
        for (const m of messages) {
          const author = entry(m.author_id);
          author.messageCount++;
          author.lastActivityAt = Math.max(author.lastActivityAt, Math.round(m.edited_at ?? m.created_at));
        }
      }
      const authors = [...tally.values()]
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
        .map((row) => ({
          userId: row.userId,
          displayName: who(row.userId).name,
          threadsStarted: row.threadsStarted,
          messageCount: row.messageCount,
          lastActivityAt: row.lastActivityAt,
        }));
      return { authors, count: authors.length } as T;
    }

    // setCommentThreadStatus
    requireEditorKey(access);
    const threadId = String(args.commentThreadId ?? "");
    const status = String(args.status ?? "");
    if (status !== "open" && status !== "resolved") {
      throw new ToolError(`Invalid status "${status}". Use "open" or "resolved".`);
    }
    const thread = deps.db.get<ThreadRow>("SELECT * FROM comment_threads WHERE id = ? AND file_id = ?", [
      threadId,
      file.id,
    ]);
    const messages = thread ? deps.db.all<CommentRow>("SELECT id FROM comments WHERE thread_id = ?", [thread.id]) : [];
    if (!thread || messages.length === 0) {
      throw new ToolError(`Comment thread not found: ${threadId}`);
    }
    if (statusOf(thread) !== status) {
      const agent = agentUserId(access.key.id);
      const now = Date.now();
      deps.db.run(
        status === "resolved"
          ? "UPDATE comment_threads SET resolved_at = ?, resolved_by = ?, last_activity_at = ?, last_activity_by = ? WHERE id = ?"
          : "UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL, last_activity_at = ?, last_activity_by = ? WHERE id = ?",
        status === "resolved" ? [now, agent, now, agent, thread.id] : [now, agent, thread.id],
      );
      deps.events.emit(file.team_id, "comments");
    }
    return { commentThreadId: thread.id, status } as T;
  }

  async function identify(hash: string, clientName?: string): Promise<Identity> {
    const access = resolveKeyAccess(deps.db, hash);
    if (clientName?.trim() && !access.key.client_name) {
      const cleanClient = clientName.trim().slice(0, 80);
      deps.db.run("UPDATE access_keys SET client_name = COALESCE(client_name, ?) WHERE id = ?", [
        cleanClient,
        access.key.id,
      ]);
      access.identity.clientName = cleanClient;
    }
    return access.identity;
  }

  async function begin(hash: string, _tool: string): Promise<Identity> {
    const access = resolveKeyAccess(deps.db, hash);
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    deps.db.transaction(() => {
      deps.db.run("UPDATE access_keys SET call_count = call_count + 1, last_used_at = ? WHERE id = ?", [
        now,
        access.key.id,
      ]);
      deps.db.run(
        "INSERT INTO mcp_usage (team_id, key_id, day, count) VALUES (?, ?, ?, 1) ON CONFLICT(key_id, day) DO UPDATE SET count = count + 1",
        [access.team.id, access.key.id, day],
      );
    });
    return access.identity;
  }

  function makeToolHost(keyId: string): ToolHost {
    const io: DocIO = {
      read: (fileId, doc) => readDocState(deps, fileId, doc),
      push: (fileId, doc, update) => applyUpdateToDoc(deps, fileId, doc, update, agentUserId(keyId)),
      publish: (fileId, pageId) => publishPage(deps, fileId, pageId),
      fonts: async (fileId) => {
        const file = deps.db.get<{ team_id: string }>("SELECT team_id FROM files WHERE id = ?", [fileId]);
        return file ? toRenderFonts(file.team_id) : [];
      },
      async remote(fileId, op, args) {
        if (op === "locate") {
          const nodeIds = asStrings(args.nodeIds);
          if (!nodeIds.length) return {};
          const scanned = await scanPages(fileId);
          const out: Record<string, string> = {};
          for (const nodeId of nodeIds) {
            const found = scanned.findNodePage.get(nodeId);
            if (found) out[nodeId] = found;
          }
          return out;
        }
        if (op === "textPages") {
          const prefix = typeof args.prefix === "string" ? args.prefix : "";
          const scanned = await scanPages(fileId);
          return scanned.textMatchPages(prefix);
        }
        if (op === "takeForMove") {
          return runOnPage(fileId, String(args.pageId), null, (page) => takeForMove(page, String(args.nodeId)));
        }
        if (op === "receiveMove") {
          const by = agentUserId(keyId);
          return runOnPage(fileId, String(args.pageId), by, (page) =>
            receiveMove(page, args.nodes as NodeData[], args.target as MoveTarget, { userId: by, agent: true }),
          );
        }
        if (op === "releaseMove") {
          const by = agentUserId(keyId);
          return runOnPage(fileId, String(args.pageId), by, (page) =>
            releaseMove(page, asStrings(args.ids), { userId: by, agent: true }),
          );
        }
        if (op === "copyForDuplicate") {
          return runOnPage(fileId, String(args.pageId), null, (page) => copyForDuplicate(page, String(args.nodeId)));
        }
        if (op === "receiveDuplicate") {
          const by = agentUserId(keyId);
          const pageId = String(args.pageId);
          const opId = String(args.opId);
          const dupKey = `${fileId}:${pageId}:dup:${opId}`;
          const stored = onceStore.get(dupKey);
          let made: DuplicateCopy | null = null;
          const result = await runOnPage(fileId, pageId, by, (page) =>
            receiveDuplicate(
              page,
              opId,
              args.copy as { spec: NodeSpec; sourceId: string },
              typeof args.parentId === "string" ? args.parentId : null,
              { userId: by, agent: true },
              {
                get: () => (stored ? (JSON.parse(stored) as DuplicateCopy) : null),
                set: (_id, copy) => {
                  made = copy;
                },
              },
            ),
          );
          if (made) onceStore.set(dupKey, JSON.stringify(made));
          return result;
        }
        if (op === "renderHtml") {
          const fonts = Array.isArray(args.fonts) ? (args.fonts as RenderFont[]) : [];
          return runOnPage(fileId, String(args.pageId), null, (page) =>
            renderRoomHtml(page, asStrings(args.nodeIds), String(args.origin ?? siteOrigin), fonts),
          );
        }
        if (op === "thumbnailTarget") {
          const shellState = await readDocState(deps, fileId, "shell");
          const shellYdoc = new Y.Doc();
          Y.applyUpdate(shellYdoc, shellState, LOAD);
          const shellDoc = new ShellDoc(shellYdoc);
          const pages = shellDoc.pages();
          const first = pages[0];
          if (!first) {
            shellYdoc.destroy();
            return null;
          }
          const covered = pages.find((c) => c.cover && c.id !== first.id);
          try {
            for (const candidate of covered ? [covered, first] : [first]) {
              const found = await runOnPage(fileId, candidate.id, null, (page) => thumbnailPage(page, candidate.id));
              if (found) return { pageId: candidate.id, ...found };
            }
            return null;
          } finally {
            shellYdoc.destroy();
          }
        }
        if (op === "working") {
          const workKey = `${fileId}:${keyId}`;
          const now = Date.now();
          const current = workingStore.get(workKey) ?? { pageId: null, nodes: new Map<string, number>() };
          for (const [id, at] of current.nodes) {
            if (now - at > WORKING_MS) current.nodes.delete(id);
          }
          if (args.release === "all") {
            current.nodes.clear();
          } else if (Array.isArray(args.release)) {
            for (const id of asStrings(args.release)) current.nodes.delete(id);
          }
          for (const id of asStrings(args.touched)) current.nodes.set(id, now);
          if (typeof args.pageId === "string") current.pageId = args.pageId;
          workingStore.set(workKey, current);
          return null;
        }
        if (op === "pendingMoves") {
          const rows: { nodeId: string; from: string; to: string }[] = [];
          for (const nodeId of asStrings(args.nodeIds)) {
            const move = pendingMovesStore.get(`${fileId}:${nodeId}`);
            if (move) rows.push(move);
          }
          return rows;
        }
        if (op === "noteMoves") {
          for (const nodeId of asStrings(args.nodeIds)) {
            pendingMovesStore.set(`${fileId}:${nodeId}`, {
              nodeId,
              from: String(args.from),
              to: String(args.to),
            });
          }
          return null;
        }
        if (op === "clearMoves") {
          for (const nodeId of asStrings(args.nodeIds)) {
            pendingMovesStore.delete(`${fileId}:${nodeId}`);
          }
          return null;
        }
        throw new Error(`Unknown doc op: ${op}`);
      },
    };

    return {
      async op<T>(opName: McpOp, args: Record<string, unknown>): Promise<T> {
        const hash = String(args.hash ?? "");
        if (opName === "identify") {
          return (await identify(hash, typeof args.clientName === "string" ? args.clientName : undefined)) as T;
        }
        if (opName === "begin") {
          return (await begin(hash, String(args.tool ?? ""))) as T;
        }
        if (opName === "teamFonts") {
          const access = resolveKeyAccess(deps.db, hash);
          return toRenderFonts(access.team.id) as T;
        }
        if (opName === "fileFonts") {
          const file = deps.db.get<{ team_id: string }>("SELECT team_id FROM files WHERE id = ?", [
            String(args.fileId ?? ""),
          ]);
          return (file ? toRenderFonts(file.team_id) : []) as T;
        }
        if (opName === "listFiles") {
          const access = resolveKeyAccess(deps.db, hash);
          const all = deps.db.all<FileRow>(
            "SELECT * FROM files WHERE team_id = ? AND archived_at IS NULL AND (is_scratchpad = 0 OR owner_id = ?)",
            [access.team.id, access.member.user_id],
          );
          const focus = focusForUser(deps.db, access.member.user_id);
          all.sort((a, b) => {
            const aOpen = focus?.file_id === a.id ? 1 : 0;
            const bOpen = focus?.file_id === b.id ? 1 : 0;
            return bOpen - aOpen || touchedAt(b) - touchedAt(a);
          });
          const limit = typeof args.limit === "number" ? args.limit : 50;
          const take = Math.min(Math.max(Math.floor(limit), 1), 200);
          return {
            teamId: access.team.id,
            teamName: access.team.name,
            files: all.slice(0, take).map((file): FileRef & { open?: boolean; active?: boolean } => ({
              id: file.id,
              name: file.name,
              updatedAt: touchedAt(file),
              createdAt: file.created_at,
              focus: null,
              ...(focus?.file_id === file.id ? { open: true, active: true } : {}),
            })),
            count: all.length,
          } as T;
        }
        if (opName === "file") {
          const access = resolveKeyAccess(deps.db, hash);
          const focus = focusForUser(deps.db, access.member.user_id);
          const rawId = typeof args.fileId === "string" && args.fileId ? args.fileId : undefined;
          let row: FileRow | null = null;
          if (rawId) {
            row = visibleFileForKey(deps.db, access, rawId);
          } else {
            if (!focus) {
              throw new ToolError(
                "No file is open in Nollie right now. Pass a fileId, or call list_files to find one.",
              );
            }
            row = visibleFileForKey(deps.db, access, focus.file_id);
          }
          if (!row) {
            throw new ToolError(
              `File not found: "${rawId ?? focus?.file_id}". It may have been deleted, or it is not yours to see.`,
            );
          }
          const here = focus && focus.file_id === row.id;
          return {
            id: row.id,
            name: row.name,
            updatedAt: touchedAt(row),
            createdAt: row.created_at,
            focus: here
              ? { fileId: row.id, pageId: focus.page_id ?? null, selection: parseSelection(focus.selection_json) }
              : null,
          } satisfies FileRef as T;
        }
        if (opName === "openFile") {
          const access = resolveKeyAccess(deps.db, hash);
          const file = requireFileForKey(deps.db, access, String(args.fileId ?? ""));
          const now = Date.now();
          deps.db.transaction(() => {
            deps.db.run("UPDATE files SET last_opened_at = ? WHERE id = ?", [now, file.id]);
            recordOpen(deps.db, { userId: access.member.user_id, team: access.team }, file.id, now);
          });
          deps.events.emit(access.team.id, "files");
          return null as T;
        }
        if (opName === "createFile") {
          const access = resolveKeyAccess(deps.db, hash);
          requireEditorKey(access);
          const cloneFileId = typeof args.cloneFileId === "string" && args.cloneFileId ? args.cloneFileId : undefined;
          const source = cloneFileId ? requireFileForKey(deps.db, access, cloneFileId) : null;
          const now = Date.now();
          const finalName =
            typeof args.name === "string" && args.name.trim()
              ? cleanFileName(args.name)
              : source
                ? cleanFileName(`${source.name} copy`)
                : "Untitled";
          const id = newId("file");
          const folderId = source && source.is_scratchpad === 0 ? source.folder_id : null;

          deps.db.transaction(() => {
            deps.db.run(
              "INSERT INTO files (id, team_id, name, folder_id, created_by, last_edited_at, last_opened_at, is_scratchpad, thumbnail_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
              [
                id,
                access.team.id,
                finalName,
                folderId,
                access.member.user_id,
                now,
                now,
                source?.thumbnail_key ?? null,
                now,
              ],
            );
            if (source) {
              const sourceDocs = deps.db.all<{ doc_name: string; state: Uint8Array }>(
                "SELECT doc_name, state FROM yjs_docs WHERE file_id = ?",
                [source.id],
              );
              for (const doc of sourceDocs) {
                deps.db.run("INSERT INTO yjs_docs (file_id, doc_name, state, updated_at) VALUES (?, ?, ?, ?)", [
                  id,
                  doc.doc_name,
                  doc.state,
                  now,
                ]);
              }
            } else {
              deps.db.run("INSERT INTO yjs_docs (file_id, doc_name, state, updated_at) VALUES (?, 'shell', ?, ?)", [
                id,
                buildSeedShellState(),
                now,
              ]);
            }
            recordOpen(deps.db, { userId: access.member.user_id, team: access.team }, id, now);
          });
          deps.events.emit(access.team.id, "files", "folders");
          return { id, name: finalName, clonedFrom: source?.id ?? null } as T;
        }
        return runCommentOp<T>(opName, args);
      },

      docOp: hostDocOp(io),

      async storeImage(fileId, _keyId, dataUrl) {
        const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl.replace(/\s+/g, ""));
        if (!match?.[1] || !match[2]) throw new ToolError("That image data URL isn't valid base64.");
        const contentType = bareType(match[1]);
        const extension = IMAGE_TYPES[contentType];
        if (!extension) throw new ToolError("That isn't a supported image format.");
        const bytes = new Uint8Array(Buffer.from(match[2], "base64"));
        if (bytes.byteLength > MAX_ASSET_BYTES) throw new ToolError("Images can be up to 25 MB.");
        const key = newAssetKey("assets", fileId, extension);
        await deps.blobs.put(key, bytes, { contentType, meta: { fileId, uploadedBy: agentUserId(keyId) } });
        return assetUrlFull(key);
      },

      async storeAsset(fileId, _keyId, bytes, contentType) {
        const mime = bareType(contentType);
        const extension = IMAGE_TYPES[mime] ?? "bin";
        const key = newAssetKey("assets", fileId, extension);
        await deps.blobs.put(key, bytes, { contentType: mime, meta: { fileId, uploadedBy: agentUserId(keyId) } });
        return assetUrlFull(key);
      },

      async deleteAsset(url) {
        const key = assetKeyFromUrl(url, [`${siteOrigin}/assets`]);
        if (key) await deps.blobs.delete(key);
      },

      async storeExport(fileId, _keyId, name, extension, contentType, bytes) {
        const cleanExt = extension.replace(/[^a-z0-9]/gi, "").toLowerCase() || "bin";
        const fileName = `${name.replace(/["\\\r\n]/g, "") || "export"}.${cleanExt}`;
        const key = newAssetKey("exports", fileId, cleanExt);
        await deps.blobs.put(key, bytes, { contentType, meta: { fileId, fileName } });
        return { url: assetUrlFull(key), fileName };
      },

      async readAsset(url) {
        const key = assetKeyFromUrl(url, [`${siteOrigin}/assets`]);
        if (!key) return null;
        const stored = await deps.blobs.get(key);
        if (!stored) return "missing";
        const extension = key.slice(key.lastIndexOf(".") + 1);
        return {
          bytes: await stored.bytes(),
          contentType: stored.contentType ?? CONTENT_TYPES[extension] ?? "application/octet-stream",
        };
      },

      renderer: null,
      fetcher: publicFetch,
      appOrigin: siteOrigin,
      siteOrigin,
    };
  }

  return {
    identify,
    begin,
    async call(input): Promise<ToolResult> {
      const host = makeToolHost(input.identity.keyId);
      return callTool(
        {
          host,
          identity: input.identity,
          hash: input.hash,
          origin: siteOrigin,
          deadline: input.deadline,
        },
        input.name,
        input.args,
      );
    },
  };
}
