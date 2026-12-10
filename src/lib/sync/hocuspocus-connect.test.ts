// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CanvasDoc, ShellDoc } from "@straye/doc";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { createSession, provisionOidcUser } from "../../../server/auth/session";
import { createDiskBlobStore } from "../../../server/blobs/disk";
import { openSqlite } from "../../../server/db/sqlite";
import { startServer } from "../../../server/index";
import type { Connection } from "../../editor/paged-room";
import { hocuspocusConnect } from "./hocuspocus-connect";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

function waitUntil(check: () => boolean, timeoutMs = 4000): Promise<void> {
  if (check()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error("Timed out waiting for sync condition"));
      }
    }, 20);
  });
}

describe("hocuspocusConnect", () => {
  it("syncs shell/page docs and awareness across clients and reports auth refusals", async () => {
    const dir = mkdtempSync(join(tmpdir(), "straye-hp-"));
    const db = openSqlite(":memory:");
    const blobs = createDiskBlobStore(db, dir);
    const server = await startServer({
      port: 0,
      hostname: "127.0.0.1",
      db,
      blobs,
      sync: { debounce: 25, maxDebounce: 60 },
    });
    cleanups.push(async () => {
      await server.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const user = provisionOidcUser(db, {
      issuer: "https://idp.example.com",
      subject: "u-hp",
      email: "hp@example.com",
      name: "HP User",
      avatarUrl: null,
    });
    const token = createSession(db, user.user.id);

    const createdRes = await fetch(`${server.url}/api/rpc/files/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ args: { name: "Synced File" } }),
    });
    const createdJson = (await createdRes.json()) as { ok: boolean; data: string };
    expect(createdJson.ok).toBe(true);
    const fileId = createdJson.data;

    const connectA = hocuspocusConnect({ fileId, url: server.wsUrl, token, WebSocketPolyfill: WebSocket });
    const connectB = hocuspocusConnect({ fileId, url: server.wsUrl, token, WebSocketPolyfill: WebSocket });

    const shellA = new Y.Doc();
    const shellB = new Y.Doc();
    const awarenessA = new Awareness(shellA);
    const awarenessB = new Awareness(shellB);

    const conns: Connection[] = [];
    cleanups.push(() => {
      for (const c of conns) c.destroy();
      awarenessA.destroy();
      awarenessB.destroy();
      shellA.destroy();
      shellB.destroy();
    });

    const connShellA = connectA.socket(shellA, { kind: "shell" }, { awareness: awarenessA, refused: () => {} });
    const connShellB = connectB.socket(shellB, { kind: "shell" }, { awareness: awarenessB, refused: () => {} });
    conns.push(connShellA, connShellB);

    await waitUntil(() => connShellA.synced && connShellB.synced);

    const pagesA = new ShellDoc(shellA).pages();
    const pagesB = new ShellDoc(shellB).pages();
    expect(pagesA.length).toBeGreaterThanOrEqual(1);
    expect(pagesB[0]?.id).toBe(pagesA[0]?.id);
    const pageId = pagesA[0]?.id ?? "";

    // Open same page doc on both clients over the shared socket
    const pageDocA = new Y.Doc();
    const pageDocB = new Y.Doc();
    cleanups.push(() => {
      pageDocA.destroy();
      pageDocB.destroy();
    });

    const connPageA = connectA.socket(pageDocA, { kind: "page", pageId }, { refused: () => {} });
    const connPageB = connectB.socket(pageDocB, { kind: "page", pageId }, { refused: () => {} });
    conns.push(connPageA, connPageB);

    await waitUntil(() => connPageA.synced && connPageB.synced);

    const canvasA = new CanvasDoc(pageDocA, { shell: new ShellDoc(shellA), pageId, origin: user.user.id });
    const nodeId = canvasA.createNode(
      { type: "frame", name: "Card", styles: { width: "200px", height: "100px" } },
      { parentId: null },
    );
    canvasA.dispose();

    const canvasB = new CanvasDoc(pageDocB, { shell: new ShellDoc(shellB), pageId, origin: user.user.id });
    await waitUntil(() => canvasB.rawNode(nodeId)?.name === "Card");
    expect(canvasB.rawNode(nodeId)?.name).toBe("Card");
    canvasB.dispose();

    // Awareness sync over the shell connection
    awarenessA.setLocalState({ user: { name: "Alice" }, cursor: { x: 42, y: 84 } });
    await waitUntil(() => {
      for (const [, state] of awarenessB.getStates()) {
        if ((state as { user?: { name?: string } })?.user?.name === "Alice") return true;
      }
      return false;
    });

    // Invalid token triggers refused callback
    const badConnect = hocuspocusConnect({
      fileId,
      url: server.wsUrl,
      token: "invalid-token",
      WebSocketPolyfill: WebSocket,
    });
    const badDoc = new Y.Doc();
    let refusedReason = "";
    const badConn = badConnect.socket(
      badDoc,
      { kind: "shell" },
      {
        refused: (reason) => {
          refusedReason = reason;
        },
      },
    );
    cleanups.push(() => {
      badConn.destroy();
      badDoc.destroy();
    });

    await waitUntil(() => refusedReason.length > 0);
    expect(badConn.refused).toBeTruthy();
  });
});
