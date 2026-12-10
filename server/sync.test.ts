// @vitest-environment node
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { ShellDoc } from "@straye/doc";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { createSession, provisionOidcUser } from "./auth/session.ts";
import { newId } from "./db/ids.ts";
import { openSqlite } from "./db/sqlite.ts";
import { type RunningServer, startServer } from "./index.ts";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

function connectDoc(wsUrl: string, documentName: string, token: string) {
  const ydoc = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({
    url: wsUrl,
    WebSocketPolyfill: WebSocket,
  });
  let authFailed: string | null = null;
  let syncedResolve!: () => void;
  let authFailResolve!: (reason: string) => void;
  const synced = new Promise<void>((resolve) => {
    syncedResolve = resolve;
  });
  const failed = new Promise<string>((resolve) => {
    authFailResolve = resolve;
  });
  const provider = new HocuspocusProvider({
    name: documentName,
    document: ydoc,
    token,
    websocketProvider: socket,
    onSynced: ({ state }) => {
      if (state) syncedResolve();
    },
    onAuthenticationFailed: ({ reason }) => {
      authFailed = reason;
      authFailResolve(reason);
    },
  });
  provider.attach();
  cleanups.push(() => {
    provider.destroy();
    socket.destroy();
    ydoc.destroy();
  });
  return { ydoc, provider, socket, synced, failed, getAuthFailed: () => authFailed };
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("Hocuspocus sync server", () => {
  it("syncs Yjs updates between two editors, persists to SQLite, enforces viewer read-only, and rejects unauthenticated clients", async () => {
    const db = openSqlite(":memory:");
    const server: RunningServer = await startServer({
      port: 0,
      hostname: "127.0.0.1",
      db,
      sync: { debounce: 30, maxDebounce: 80 },
    });
    cleanups.push(async () => {
      await server.close();
      db.close();
    });

    // Provision admin (editor A), second editor (editor B), and a viewer.
    const admin = provisionOidcUser(db, {
      issuer: "https://idp.test",
      subject: "u1",
      email: "a@straye.dev",
      name: "Alice",
      avatarUrl: null,
    });
    const editor = provisionOidcUser(db, {
      issuer: "https://idp.test",
      subject: "u2",
      email: "b@straye.dev",
      name: "Bob",
      avatarUrl: null,
    });
    const viewer = provisionOidcUser(db, {
      issuer: "https://idp.test",
      subject: "u3",
      email: "v@straye.dev",
      name: "Vera",
      avatarUrl: null,
    });
    db.run("UPDATE members SET role = 'viewer' WHERE id = ?", [viewer.member.id]);

    const fileId = newId("file");
    const now = Date.now();
    db.run(
      "INSERT INTO files (id, team_id, name, created_by, last_edited_at, is_scratchpad, access, created_at) VALUES (?, ?, ?, ?, ?, 0, 'team', ?)",
      [fileId, admin.team.id, "Design", admin.user.id, now, now],
    );

    const tokenA = createSession(db, admin.user.id);
    const tokenB = createSession(db, editor.user.id);
    const tokenViewer = createSession(db, viewer.user.id);
    const docName = `file:${fileId}:shell`;

    // 1. Editor A and Editor B connect and sync real-time updates.
    const clientA = connectDoc(server.wsUrl, docName, tokenA);
    const clientB = connectDoc(server.wsUrl, docName, tokenB);
    await Promise.all([clientA.synced, clientB.synced]);

    // Shell was auto-seeded with Page 1 on load.
    expect(new ShellDoc(clientA.ydoc).pages().length).toBe(1);

    // Editor A writes a token; Editor B sees it.
    clientA.ydoc.getMap("tokens").set("brand", { type: "color", light: "#112233" });
    await waitFor(() => Boolean(clientB.ydoc.getMap("tokens").get("brand")));
    expect(clientB.ydoc.getMap("tokens").get("brand")).toEqual({ type: "color", light: "#112233" });

    // 2. Viewer can read, but viewer writes are rejected (not synced to A and not persisted).
    const clientV = connectDoc(server.wsUrl, docName, tokenViewer);
    await clientV.synced;
    expect(clientV.ydoc.getMap("tokens").get("brand")).toEqual({ type: "color", light: "#112233" });
    clientV.ydoc.getMap("tokens").set("forbidden", { type: "color", light: "#ff0000" });

    // Wait for debounce + persistence to flush to yjs_docs.
    await waitFor(() =>
      Boolean(db.get("SELECT state FROM yjs_docs WHERE file_id = ? AND doc_name = ?", [fileId, "shell"])),
    );
    await new Promise((r) => setTimeout(r, 120));
    expect(clientA.ydoc.getMap("tokens").get("forbidden")).toBeUndefined();

    // 3. Disconnect all and reconnect a fresh editor C — persisted state loads from SQLite without viewer's write.
    clientA.provider.destroy();
    clientA.socket.destroy();
    clientB.provider.destroy();
    clientB.socket.destroy();
    clientV.provider.destroy();
    clientV.socket.destroy();

    const clientC = connectDoc(server.wsUrl, docName, tokenA);
    await clientC.synced;
    expect(clientC.ydoc.getMap("tokens").get("brand")).toEqual({ type: "color", light: "#112233" });
    expect(clientC.ydoc.getMap("tokens").get("forbidden")).toBeUndefined();

    // 4. Unauthenticated / invalid token connection is rejected.
    const bad = connectDoc(server.wsUrl, docName, "not-a-valid-session");
    const reason = await bad.failed;
    expect(reason).toBeTruthy();
    expect(bad.getAuthFailed()).toBeTruthy();
  });
});
