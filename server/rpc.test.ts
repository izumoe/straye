// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { ShellDoc } from "@straye/doc";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { createSession, provisionOidcUser } from "./auth/session.ts";
import { createDiskBlobStore } from "./blobs/disk.ts";
import { newId } from "./db/ids.ts";
import { openSqlite } from "./db/sqlite.ts";
import { startServer } from "./index.ts";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

async function rpc<T = unknown>(
  baseUrl: string,
  mod: string,
  fn: string,
  args: Record<string, unknown> = {},
  token?: string,
): Promise<{ status: number; body: { ok: boolean; data?: T; code?: string; message?: string } }> {
  const res = await fetch(`${baseUrl}/api/rpc/${mod}/${fn}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ args }),
  });
  return { status: res.status, body: (await res.json()) as { ok: boolean; data?: T; code?: string; message?: string } };
}

function connectDoc(wsUrl: string, documentName: string, token: string) {
  const ydoc = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({ url: wsUrl, WebSocketPolyfill: WebSocket });
  let syncedResolve!: () => void;
  let authFailResolve!: (reason: string) => void;
  const synced = new Promise<void>((r) => {
    syncedResolve = r;
  });
  const failed = new Promise<string>((r) => {
    authFailResolve = r;
  });
  const provider = new HocuspocusProvider({
    name: documentName,
    document: ydoc,
    token,
    websocketProvider: socket,
    onSynced: ({ state }) => {
      if (state) syncedResolve();
    },
    onAuthenticationFailed: ({ reason }) => authFailResolve(reason),
  });
  provider.attach();
  cleanups.push(() => {
    provider.destroy();
    socket.destroy();
    ydoc.destroy();
  });
  return { ydoc, provider, socket, synced, failed };
}

describe("Phase 2a RPC modules + SSE", () => {
  it("handles auth, teams, members, workspaces, folders, files, favorites, sharing, comments, versions, icons, and SSE", async () => {
    const dir = mkdtempSync(join(tmpdir(), "straye-rpc-"));
    const db = openSqlite(":memory:");
    const blobs = createDiskBlobStore(db, dir);
    const server = await startServer({
      port: 0,
      hostname: "127.0.0.1",
      db,
      blobs,
      config: { roomSecret: "test-room-secret" },
      sync: { debounce: 30, maxDebounce: 80 },
    });
    cleanups.push(async () => {
      await server.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const admin = provisionOidcUser(db, {
      issuer: "https://idp.test",
      subject: "u1",
      email: "tamsin@straye.dev",
      name: "Tamsin",
      avatarUrl: null,
    });
    const editor = provisionOidcUser(db, {
      issuer: "https://idp.test",
      subject: "u2",
      email: "soren@straye.dev",
      name: "Soren",
      avatarUrl: null,
    });
    const adminToken = createSession(db, admin.user.id);
    const editorToken = createSession(db, editor.user.id);

    // 1. auth.me, teams.get/update, members.list/changeRole
    const me = await rpc<{ userId: string; team: { id: string; role: string } }>(
      server.url,
      "auth",
      "me",
      {},
      adminToken,
    );
    expect(me.body.data?.userId).toBe(admin.user.id);
    expect(me.body.data?.team.role).toBe("admin");

    expect(
      (await rpc(server.url, "teams", "update", { name: "Studio X", defaultFileAccess: "team" }, adminToken)).status,
    ).toBe(200);
    const teamInfo = await rpc<{ name: string; defaultFileAccess: string }>(server.url, "teams", "get", {}, adminToken);
    expect(teamInfo.body.data).toMatchObject({ name: "Studio X", defaultFileAccess: "team" });

    // Last admin cannot demote self.
    const selfDemote = await rpc(
      server.url,
      "members",
      "changeRole",
      { memberId: admin.member.id, role: "editor" },
      adminToken,
    );
    expect(selfDemote.status).toBe(400);
    expect(selfDemote.body.message).toMatch(/demote yourself/);

    // 2. SSE stream receives invalidate events on mutation
    const sseAbort = new AbortController();
    cleanups.push(() => sseAbort.abort());
    const sseRes = await fetch(`${server.url}/api/events`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      signal: sseAbort.signal,
    });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body?.getReader();
    if (!reader) throw new Error("Missing SSE body");
    const decoder = new TextDecoder();
    const firstChunk = decoder.decode((await reader.read()).value);
    expect(firstChunk).toContain("event: ready");

    // 3. Folders & projects
    const projectId = (await rpc<string>(server.url, "folders", "createProject", { identity: "acme.com" }, adminToken))
      .body.data as string;
    const folderId = (
      await rpc<string>(server.url, "folders", "create", { name: "Concepts", parentId: projectId }, adminToken)
    ).body.data as string;

    const sseEvent = decoder.decode((await reader.read()).value);
    expect(sseEvent).toContain("event: invalidate");
    expect(sseEvent).toContain("folders");

    const shortlist = await rpc<{ projects: { _id: string; domain: string }[]; hasMore: boolean }>(
      server.url,
      "folders",
      "projectShortlist",
      { search: "acme" },
      adminToken,
    );
    expect(shortlist.body.data?.projects[0]).toMatchObject({ _id: projectId, domain: "acme.com" });

    const pagedProjects = await rpc<{ page: { _id: string }[]; isDone: boolean }>(
      server.url,
      "folders",
      "projects",
      { search: "", paginationOpts: { numItems: 10, cursor: null } },
      adminToken,
    );
    expect(pagedProjects.body.data?.page).toHaveLength(1);

    // 4. Files create, open, recents, duplicate (copying yjs_docs), archive, search, remove
    const fileId = (await rpc<string>(server.url, "files", "create", { name: "Landing", folderId }, adminToken)).body
      .data as string;

    // Seed an extra token inside the original file's shell doc via Hocuspocus
    const live = connectDoc(server.wsUrl, `file:${fileId}:shell`, adminToken);
    await live.synced;
    expect(new ShellDoc(live.ydoc).pages()).toHaveLength(1);
    live.ydoc.getMap("tokens").set("accent", { type: "color", light: "#2563eb" });
    await new Promise((r) => setTimeout(r, 150));

    const dupRes = await rpc<{ id: string; from: string }[]>(
      server.url,
      "files",
      "duplicate",
      { fileIds: [fileId] },
      adminToken,
    );
    const copyId = dupRes.body.data?.[0]?.id as string;
    expect(copyId).toBeTruthy();

    // Verify duplicate copied yjs_docs state
    const dupClient = connectDoc(server.wsUrl, `file:${copyId}:shell`, editorToken);
    await dupClient.synced;
    expect(dupClient.ydoc.getMap("tokens").get("accent")).toEqual({ type: "color", light: "#2563eb" });

    // Favorites
    expect((await rpc<boolean>(server.url, "favorites", "toggle", { fileId }, adminToken)).body.data).toBe(true);
    const favList = await rpc<{ fileId: string; name: string }[]>(server.url, "favorites", "list", {}, adminToken);
    expect(favList.body.data).toEqual([{ fileId, name: "Landing" }]);

    // Search & scratchpad
    const scratch = await rpc<{ _id: string; name: string }>(server.url, "files", "scratchpad", {}, adminToken);
    expect(scratch.body.data?.name).toBe("Scratchpad");
    const searched = await rpc<{ _id: string }[]>(server.url, "files", "search", { q: "Land" }, adminToken);
    expect(searched.body.data?.map((f) => f._id)).toContain(fileId);

    // 5. Sharing: link, setAccess("link"), resolve, publicToken + Hocuspocus read-only visitor
    const slug = (await rpc<string>(server.url, "sharing", "link", { fileId }, adminToken)).body.data as string;
    expect((await rpc<{ kind: string }>(server.url, "sharing", "resolve", { slug })).body.data?.kind).toBe("private");
    await rpc(server.url, "sharing", "setAccess", { fileId, access: "link" }, adminToken);
    expect((await rpc<{ kind: string }>(server.url, "sharing", "resolve", { slug })).body.data).toMatchObject({
      kind: "public",
      fileId,
    });
    const pub = (
      await rpc<{ token: string; role: string; fileId: string }>(server.url, "sharing", "publicToken", { slug })
    ).body.data;
    expect(pub?.role).toBe("viewer");

    const visitor = connectDoc(server.wsUrl, `file:${fileId}:shell`, pub?.token as string);
    await visitor.synced;
    expect(visitor.ydoc.getMap("tokens").get("accent")).toEqual({ type: "color", light: "#2563eb" });

    // Revoking link access rejects future public connections
    await rpc(server.url, "sharing", "setAccess", { fileId, access: "team" }, adminToken);
    const rejected = connectDoc(server.wsUrl, `file:${fileId}:shell`, pub?.token as string);
    expect(await rejected.failed).toBeTruthy();

    // 6. Comments lifecycle
    const threadId = (
      await rpc<string>(
        server.url,
        "comments",
        "create",
        {
          fileId,
          pageId: "p1",
          offset: { x: 10, y: 20 },
          x: 100,
          y: 200,
          body: "Looks good",
          mentions: [editor.user.id],
        },
        editorToken,
      )
    ).body.data as string;

    const replyId = (
      await rpc<string>(server.url, "comments", "reply", { threadId, body: "Thanks!", mentions: [] }, adminToken)
    ).body.data as string;

    const threads = (
      await rpc<{ _id: string; replyCount: number; unread: boolean }[]>(
        server.url,
        "comments",
        "threads",
        { fileId },
        editorToken,
      )
    ).body.data;
    expect(threads?.[0]).toMatchObject({ _id: threadId, replyCount: 1, unread: true });

    await rpc(server.url, "comments", "setRead", { threadId, read: true }, editorToken);
    await rpc(server.url, "comments", "setResolved", { threadId, resolved: true }, adminToken);
    const threadComments = (
      await rpc<{ _id: string; body: string }[]>(server.url, "comments", "thread", { threadId }, editorToken)
    ).body.data;
    expect(threadComments?.map((c) => c.body)).toEqual(["Looks good", "Thanks!"]);
    await rpc(server.url, "comments", "remove", { commentId: replyId }, adminToken);

    // 7. Icons & versions
    await rpc(server.url, "icons", "recordUse", { icons: ["lucide:arrow-right"] }, adminToken);
    expect(
      (await rpc<boolean>(server.url, "icons", "toggleFavorite", { icon: "lucide:star" }, adminToken)).body.data,
    ).toBe(true);
    const iconPrefs = (
      await rpc<{ recents: string[]; favorites: string[] }>(server.url, "icons", "preferences", {}, adminToken)
    ).body.data;
    expect(iconPrefs).toEqual({ recents: ["lucide:arrow-right"], favorites: ["lucide:star"] });

    const verId = newId("ver");
    db.run(
      "INSERT INTO versions (id, file_id, team_id, blob_key, created_at, created_by_json, edits) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [
        verId,
        fileId,
        admin.team.id,
        `snapshots/${fileId}/1000-0123456789abcdef.json`,
        1000,
        JSON.stringify([admin.user.id]),
        3,
      ],
    );
    await rpc(server.url, "versions", "rename", { versionId: verId, name: "v1" }, adminToken);
    const verList = (await rpc<{ _id: string; name: string }[]>(server.url, "versions", "list", { fileId }, adminToken))
      .body.data;
    expect(verList?.[0]).toMatchObject({ _id: verId, name: "v1" });

    // 8. Workspaces.switchToFile + archive/remove cleanup
    const sw = await rpc<string | null>(server.url, "workspaces", "switchToFile", { fileId }, editorToken);
    expect(sw.body.data).toBe(admin.team.id);

    await rpc(server.url, "files", "archive", { fileIds: [copyId] }, adminToken);
    const archived = (await rpc<{ _id: string }[]>(server.url, "files", "archived", {}, adminToken)).body.data;
    expect(archived?.map((f) => f._id)).toEqual([copyId]);
    await rpc(server.url, "files", "remove", { fileIds: [copyId] }, adminToken);
    expect(db.get("SELECT id FROM files WHERE id = ?", [copyId])).toBeUndefined();
  });
});
