// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CanvasDoc, ShellDoc } from "@straye/doc";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createSession, provisionOidcUser } from "./auth/session.ts";
import { createDiskBlobStore } from "./blobs/disk.ts";
import { openSqlite } from "./db/sqlite.ts";
import { startServer } from "./index.ts";
import { docKey } from "./sync/docStore.ts";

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

function makeTinyPng(width = 16, height = 16): Uint8Array {
  const buf = new Uint8Array(29);
  buf.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  const view = new DataView(buf.buffer);
  view.setUint32(8, 13);
  buf.set([73, 72, 68, 82], 12); // IHDR
  view.setUint32(16, width);
  view.setUint32(20, height);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}

describe("Phase 2b modules, uploads, versions, and MCP", () => {
  it("handles access keys, uploads, fonts, libraries, project images, invites, guests, orgs, transfers, docOps, and MCP", async () => {
    const dir = mkdtempSync(join(tmpdir(), "straye-p2b-"));
    const db = openSqlite(":memory:");
    const blobs = createDiskBlobStore(db, dir);
    const server = await startServer({
      port: 0,
      hostname: "127.0.0.1",
      db,
      blobs,
      config: { roomSecret: "test-room-secret-2b" },
      sync: { debounce: 25, maxDebounce: 60 },
    });
    cleanups.push(async () => {
      await server.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const owner = provisionOidcUser(db, {
      issuer: "https://idp.example.com",
      subject: "sub-owner",
      email: "owner@example.com",
      name: "Owner Person",
      avatarUrl: null,
    });
    const token = createSession(db, owner.user.id);

    // 1. Access Keys create / list / revoke
    const createdKey = await rpc<{ secret: string }>(
      server.url,
      "accessKeys",
      "create",
      { name: "Local Agent" },
      token,
    );
    expect(createdKey.status).toBe(200);
    const secret = createdKey.body.data?.secret ?? "";
    expect(secret.startsWith("pk_live_")).toBe(true);

    const listedKeys = await rpc<{ _id: string; name: string }[]>(server.url, "accessKeys", "list", {}, token);
    expect(listedKeys.body.data).toHaveLength(1);
    const keyId = listedKeys.body.data?.[0]?._id ?? "";

    // 2. Create file + upload image & thumbnail + upload/remove font
    const createdFile = await rpc<string>(server.url, "files", "create", { name: "Design System" }, token);
    const fileId = createdFile.body.data ?? "";
    expect(fileId).toBeTruthy();

    const pngBytes = makeTinyPng(32, 32);
    const assetForm = new FormData();
    assetForm.append("file", new File([pngBytes.buffer as ArrayBuffer], "preview.png", { type: "image/png" }));
    assetForm.append("fileId", fileId);
    assetForm.append("kind", "thumbnail");
    const uploadThumbRes = await fetch(`${server.url}/api/uploads/asset`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: assetForm,
    });
    const uploadThumbJson = (await uploadThumbRes.json()) as { ok: boolean; data: { key: string; url: string } };
    expect(uploadThumbRes.status).toBe(200);
    expect(uploadThumbJson.ok).toBe(true);
    expect(uploadThumbJson.data.key.startsWith(`thumbnails/${fileId}/`)).toBe(true);

    const filesList = await rpc<{ _id: string; thumbnailUrl: string | null }[]>(
      server.url,
      "files",
      "recents",
      {},
      token,
    );
    expect(filesList.body.data?.find((f) => f._id === fileId)?.thumbnailUrl).toBe(uploadThumbJson.data.url);

    const fetchedAsset = await fetch(`${server.url}${uploadThumbJson.data.url}`);
    expect(fetchedAsset.status).toBe(200);
    expect(new Uint8Array(await fetchedAsset.arrayBuffer())).toEqual(pngBytes);

    const woff2Bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0, 1, 0, 0, 0, 0, 0, 16]);
    const fontForm = new FormData();
    fontForm.append("file", new File([woff2Bytes.buffer as ArrayBuffer], "inter.woff2", { type: "font/woff2" }));
    fontForm.append("family", "Inter");
    fontForm.append("weight", "500");
    fontForm.append("style", "normal");
    const uploadFontRes = await fetch(`${server.url}/api/uploads/font`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: fontForm,
    });
    expect(uploadFontRes.status).toBe(200);

    const fontList = await rpc<{ _id: string; family: string; weight: number }[]>(
      server.url,
      "fonts",
      "list",
      {},
      token,
    );
    expect(fontList.body.data).toHaveLength(1);
    expect(fontList.body.data?.[0]?.family).toBe("Inter");

    // 3. Libraries & Project Images
    const libPayload = JSON.stringify({
      nodes: [
        {
          id: "comp_1",
          type: "frame",
          name: "Button",
          parentId: null,
          childIds: [],
          component: true,
          styles: { display: "flex" },
        },
      ],
      tokens: [],
    });
    const pubLib = await rpc<{ version: number }>(
      server.url,
      "libraries",
      "publish",
      { fileId, library: libPayload, note: "v1" },
      token,
    );
    expect(pubLib.body.data?.version).toBe(1);
    const libs = await rpc<{ fileId: string; version: number; componentCount: number }[]>(
      server.url,
      "libraries",
      "list",
      {},
      token,
    );
    expect(libs.body.data?.[0]?.componentCount).toBe(1);

    const latestLibRaw = await rpc<string>(server.url, "libraries", "latest", { fileId }, token);
    const latestLib = JSON.parse(latestLibRaw.body.data ?? "{}") as { version: number };
    expect(latestLib.version).toBe(1);

    const folderId = (await rpc<string>(server.url, "folders", "create", { name: "Brand" }, token)).body.data ?? "";
    const projUpload = await rpc(
      server.url,
      "projectImages",
      "upload",
      { folderId, bytes: Buffer.from(pngBytes).toString("base64") },
      token,
    );
    expect(projUpload.status).toBe(200);
    await rpc(server.url, "projectImages", "remove", { folderId }, token);

    // 4. Organisations & Transfers (controller team manages client teams)
    db.run("UPDATE teams SET kind = 'controller' WHERE id = ?", [owner.team.id]);
    const orgCreated = await rpc<{ teamId: string }>(
      server.url,
      "organisations",
      "create",
      { name: "Acme Client" },
      token,
    );
    expect(orgCreated.status).toBe(200);
    const clientTeamId = orgCreated.body.data?.teamId ?? "";
    await rpc(server.url, "organisations", "setFeatures", { teamId: clientTeamId, agents: true }, token);
    await rpc(
      server.url,
      "organisations",
      "setShare",
      { teamId: clientTeamId, fontFamily: "Inter", shared: true },
      token,
    );
    await rpc(server.url, "organisations", "pause", { teamId: clientTeamId }, token);
    await rpc(server.url, "organisations", "resume", { teamId: clientTeamId }, token);
    await rpc(
      server.url,
      "organisations",
      "scheduleDelete",
      { teamId: clientTeamId, confirmName: "Acme Client" },
      token,
    );
    await rpc(server.url, "organisations", "cancelDelete", { teamId: clientTeamId }, token);

    const dests = await rpc<{ teamId: string; name: string }[]>(server.url, "transfers", "destinations", {}, token);
    expect(dests.body.data?.some((d) => d.teamId === clientTeamId)).toBe(true);
    const copyRes = await rpc<{ copies: { id: string; from: string }[]; teamName: string }>(
      server.url,
      "transfers",
      "copy",
      { fileIds: [fileId], teamId: clientTeamId },
      token,
    );
    expect(copyRes.body.data?.copies).toHaveLength(1);

    // 5. Invites & Guests
    const teammate = provisionOidcUser(db, {
      issuer: "https://idp.example.com",
      subject: "sub-guest",
      email: "guest@example.com",
      name: "Guest User",
      avatarUrl: null,
    });
    const teammateToken = createSession(db, teammate.user.id);

    const inviteRes = await rpc<{ id: string; link: string }>(
      server.url,
      "invites",
      "create",
      { teamId: clientTeamId, email: "guest@example.com", role: "editor" },
      token,
    );
    expect(inviteRes.status).toBe(200);
    const inviteToken = inviteRes.body.data?.link.split("/join/")[1] ?? "";
    const lookupRes = await rpc<{ teamName: string; role: string }>(
      server.url,
      "invites",
      "lookup",
      { token: inviteToken },
      token,
    );
    expect(lookupRes.body.data?.role).toBe("editor");

    const acceptRes = await rpc<string>(server.url, "invites", "accept", { token: inviteToken }, teammateToken);
    expect(acceptRes.body.data).toBe(clientTeamId);

    const extUser = provisionOidcUser(db, {
      issuer: "https://idp.example.com",
      subject: "sub-ext",
      email: "external@partner.com",
      name: "External Partner",
      avatarUrl: null,
    });
    db.run("UPDATE members SET team_id = ? WHERE user_id = ?", [clientTeamId, extUser.user.id]);
    const extToken = createSession(db, extUser.user.id);

    const guestShare = await rpc<{ email: string; kind: string; link?: string }[]>(
      server.url,
      "guests",
      "share",
      { fileId, emails: ["external@partner.com"], expiresInDays: 30 },
      token,
    );
    expect(guestShare.body.data?.[0]?.kind).toBe("invited");
    const guestInviteToken = guestShare.body.data?.[0]?.link?.split("/join/")[1] ?? "";
    expect(guestInviteToken).toBeTruthy();

    const guestAcceptRes = await rpc<string>(server.url, "invites", "accept", { token: guestInviteToken }, extToken);
    expect(guestAcceptRes.body.data).toBe(owner.team.id);

    const guestList = await rpc<{ email: string; access: { grantId: string }[] }[]>(
      server.url,
      "guests",
      "list",
      {},
      token,
    );
    expect(guestList.body.data).toHaveLength(1);
    const grantId = guestList.body.data?.[0]?.access[0]?.grantId ?? "";
    expect(grantId).toBeTruthy();
    await rpc(server.url, "guests", "setExpiry", { grantId, expiresInDays: null }, token);
    await rpc(server.url, "guests", "unshare", { grantId }, token);

    // 6. docOps.nameVersion, GET /docs/version, docOps.restore, docOps.search
    const shellConn = await server.hocuspocus.openDirectConnection(docKey(fileId, "shell"), {});
    let firstPageId = "";
    await shellConn.transact((ydoc) => {
      const shell = new ShellDoc(ydoc);
      firstPageId = shell.pages()[0]?.id ?? "";
    });
    await shellConn.disconnect();
    expect(firstPageId).toBeTruthy();

    let heroNodeId = "";
    const pageConn = await server.hocuspocus.openDirectConnection(docKey(fileId, firstPageId), {});
    await pageConn.transact((ydoc) => {
      const shellState = db.get<{ state: Uint8Array }>(
        "SELECT state FROM yjs_docs WHERE file_id = ? AND doc_name = 'shell'",
        [fileId],
      );
      const shellYdoc = new Y.Doc();
      if (shellState) Y.applyUpdate(shellYdoc, new Uint8Array(shellState.state));
      const canvas = new CanvasDoc(ydoc, {
        shell: new ShellDoc(shellYdoc),
        pageId: firstPageId,
        origin: owner.user.id,
      });
      heroNodeId = canvas.createNode(
        {
          type: "text",
          name: "HeroHeadline",
          text: "Welcome to Straye",
          styles: {},
        },
        { parentId: null },
      );
      canvas.dispose();
      shellYdoc.destroy();
    });
    await pageConn.disconnect();

    const searchRes = await rpc<{ nodeId: string; name: string }[]>(
      server.url,
      "docOps",
      "search",
      { fileId, q: "welcome" },
      token,
    );
    expect(searchRes.body.data?.some((hit) => hit.nodeId === heroNodeId)).toBe(true);

    const named = await rpc<{ versionId: string; key: string }>(
      server.url,
      "docOps",
      "nameVersion",
      { fileId, name: "V1 Release" },
      token,
    );
    expect(named.status).toBe(200);
    const snapKey = named.body.data?.key ?? "";

    const versionHttp = await fetch(`${server.url}/docs/version?key=${encodeURIComponent(snapKey)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(versionHttp.status).toBe(200);
    const manifestJson = (await versionHttp.json()) as { pages: { id: string }[] };
    expect(manifestJson.pages.some((p) => p.id === firstPageId)).toBe(true);

    // Delete the node in the live doc, then restore V1 Release and verify it comes back
    const mutateConn = await server.hocuspocus.openDirectConnection(docKey(fileId, firstPageId), {});
    await mutateConn.transact((ydoc) => {
      const shellState = db.get<{ state: Uint8Array }>(
        "SELECT state FROM yjs_docs WHERE file_id = ? AND doc_name = 'shell'",
        [fileId],
      );
      const shellYdoc = new Y.Doc();
      if (shellState) Y.applyUpdate(shellYdoc, new Uint8Array(shellState.state));
      const canvas = new CanvasDoc(ydoc, {
        shell: new ShellDoc(shellYdoc),
        pageId: firstPageId,
        origin: owner.user.id,
      });
      canvas.deleteNodes([heroNodeId]);
      canvas.dispose();
      shellYdoc.destroy();
    });
    await mutateConn.disconnect();

    const afterDelete = await rpc<{ nodeId: string }[]>(
      server.url,
      "docOps",
      "search",
      { fileId, q: "welcome" },
      token,
    );
    expect(afterDelete.body.data).toHaveLength(0);

    const restored = await rpc<{ pages: string[] }>(server.url, "docOps", "restore", { fileId, key: snapKey }, token);
    expect(restored.status).toBe(200);

    const afterRestore = await rpc<{ nodeId: string }[]>(
      server.url,
      "docOps",
      "search",
      { fileId, q: "welcome" },
      token,
    );
    expect(afterRestore.body.data?.some((hit) => hit.nodeId === heroNodeId)).toBe(true);

    // 7. MCP Streamable HTTP JSON-RPC (`initialize`, `tools/list`, `tools/call`)
    const mcpPost = async (payload: unknown) => {
      const res = await fetch(`${server.url}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      return { status: res.status, text };
    };

    const unauth = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource/mcp");

    const prMeta = await fetch(`${server.url}/.well-known/oauth-protected-resource/mcp`);
    expect(prMeta.status).toBe(200);
    expect(prMeta.headers.get("content-type")).toContain("application/json");
    expect(await prMeta.json()).toMatchObject({
      resource: expect.stringMatching(/\/mcp$/),
      resource_name: "Nollie",
    });

    const initRes = await mcpPost({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "vitest-mcp", version: "1.0.0" },
      },
    });
    expect(initRes.status).toBe(200);
    expect(initRes.text).toContain("straye");

    const listToolsRes = await mcpPost({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    expect(listToolsRes.status).toBe(200);
    expect(listToolsRes.text).toContain("list_files");
    expect(listToolsRes.text).toContain("create_artboard");

    const listFilesRes = await mcpPost({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "list_files", arguments: {} },
    });
    expect(listFilesRes.status).toBe(200);
    expect(listFilesRes.text).not.toContain('"isError":true');
    expect(listFilesRes.text).toContain("Design System");

    const createFileRes = await mcpPost({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "create_file", arguments: { name: "MCP Created File" } },
    });
    expect(createFileRes.status).toBe(200);
    expect(createFileRes.text).not.toContain('"isError":true');
    expect(createFileRes.text).toContain("/file/");

    // Extract created fileId and add an artboard via MCP
    const fileIdMatch = /\/file\/(file_[A-Za-z0-9_-]+)/.exec(createFileRes.text);
    const mcpFileId = fileIdMatch?.[1] ?? "";
    expect(mcpFileId).toBeTruthy();

    const createArtboardRes = await mcpPost({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "create_artboard",
        arguments: { fileId: mcpFileId, name: "Desktop Hero", styles: { width: "1280px", height: "720px" } },
      },
    });
    expect(createArtboardRes.status).toBe(200);
    expect(createArtboardRes.text).not.toContain('"isError":true');
    expect(createArtboardRes.text).toContain("Desktop Hero");

    const weeklyCalls = await rpc<number>(server.url, "accessKeys", "weeklyToolCalls", {}, token);
    expect(weeklyCalls.body.data).toBeGreaterThanOrEqual(3);

    // Clean up key + font
    await rpc(server.url, "accessKeys", "revoke", { keyId }, token);
    await rpc(server.url, "fonts", "remove", { family: "Inter" }, token);
  });
});
