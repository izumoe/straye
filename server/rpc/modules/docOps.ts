import { randomBytes } from "node:crypto";
import { CanvasDoc, type PageSnapshot, ShellDoc, toPageSnapshot, toShellSnapshot } from "@straye/doc";
import * as Y from "yjs";
import { detachRefs, restorePageNodes } from "../../../src/lib/server/page-ops.ts";
import { buildManifest, MANIFEST_FORMAT, savePageVersion } from "../../../src/lib/server/version-manifest.ts";
import { RestoreRefused, restoreShellParts, restoreVersion } from "../../../src/lib/server/version-restore.ts";
import { newId } from "../../db/ids.ts";
import { publishPage, readDocState, withLiveDoc } from "../../sync/docStore.ts";
import { type RpcContext, requireFile, requireRole } from "../context.ts";
import { refuse } from "../errors.ts";
import type { RpcHandler } from "../router.ts";

function isVersionKey(fileId: string, key: string): boolean {
  const prefix = `snapshots/${fileId}/`;
  return key.startsWith(prefix) && /^\d+-[a-f0-9]{16}\.json$/.test(key.slice(prefix.length));
}

async function saveVersionNow(
  ctx: RpcContext,
  fileId: string,
  teamId: string,
  name: string | null,
  namedBy: string | null,
): Promise<{ versionId: string; key: string; createdAt: number }> {
  const shellState = await readDocState(ctx, fileId, "shell");
  const shellYdoc = new Y.Doc();
  Y.applyUpdate(shellYdoc, shellState);
  const shellDoc = new ShellDoc(shellYdoc);

  let totalPageBytes = 0;
  let manifestBody: Uint8Array;
  try {
    const built = await buildManifest(toShellSnapshot(shellDoc), async (pageId) => {
      const pageState = await readDocState(ctx, fileId, pageId);
      const pageYdoc = new Y.Doc();
      Y.applyUpdate(pageYdoc, pageState);
      const page = new CanvasDoc(pageYdoc, { shell: shellDoc, pageId, origin: "snapshot" });
      try {
        return await savePageVersion(fileId, toPageSnapshot(page, pageId), {
          lastKey: null,
          exists: (k) => ctx.blobs.exists(k),
          put: (k, body) => ctx.blobs.put(k, body, { contentType: "application/json" }),
        });
      } finally {
        page.dispose();
        pageYdoc.destroy();
      }
    });
    totalPageBytes = built.bytes;
    manifestBody = new TextEncoder().encode(JSON.stringify(built.manifest));
  } finally {
    shellYdoc.destroy();
  }

  const createdAt = Date.now();
  const key = `snapshots/${fileId}/${createdAt}-${randomBytes(8).toString("hex")}.json`;
  await ctx.blobs.put(key, manifestBody, {
    contentType: "application/json",
    meta: { format: MANIFEST_FORMAT },
  });

  const versionId = newId("ver");
  const editors = namedBy ? [namedBy] : [];
  ctx.db.run(
    "INSERT INTO versions (id, file_id, team_id, blob_key, created_at, created_by_json, edits, name, named_by, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [
      versionId,
      fileId,
      teamId,
      key,
      createdAt,
      JSON.stringify(editors),
      0,
      name,
      namedBy,
      manifestBody.byteLength + totalPageBytes,
    ],
  );
  ctx.events.emit(teamId, `versions:${fileId}`);
  return { versionId, key, createdAt };
}

export const docOpsModule: Record<string, RpcHandler> = {
  async nameVersion(ctx, args) {
    const access = requireRole(ctx, "editor");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const clean = String(args.name ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    if (!clean) refuse("Give the version a name.");
    return saveVersionNow(ctx, file.id, file.team_id, clean, access.userId);
  },

  async restore(ctx, args) {
    const access = requireRole(ctx, "editor");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const key = String(args.key ?? "");
    if (!isVersionKey(file.id, key)) refuse("That isn't one of this file's versions.");
    const prefix = `snapshots/${file.id}/`;

    try {
      const result = await restoreVersion(key, {
        read: async (at) => {
          const blob = await ctx.blobs.get(at);
          if (!blob) return null;
          return {
            size: blob.size,
            manifest: blob.meta.format === MANIFEST_FORMAT,
            json: async () => JSON.parse(new TextDecoder().decode(await blob.bytes())) as unknown,
          };
        },
        readPage: async (at) => {
          if (!at.startsWith(`${prefix}pages/`)) return null;
          const blob = await ctx.blobs.get(at);
          if (!blob) return null;
          const page = JSON.parse(new TextDecoder().decode(await blob.bytes())) as PageSnapshot | undefined;
          return page && page.format === 2 && Array.isArray(page.nodes) ? page : null;
        },
        saveBefore: () => saveVersionNow(ctx, file.id, file.team_id, "Before restore", access.userId),
        restoreShell: async (parts) => {
          await withLiveDoc(ctx, file.id, "shell", access.userId, (ydoc) => {
            restoreShellParts(new ShellDoc(ydoc), parts, "restore");
          });
        },
        restorePage: async (pageId, nodes) => {
          const shellState = await readDocState(ctx, file.id, "shell");
          const shellYdoc = new Y.Doc();
          Y.applyUpdate(shellYdoc, shellState);
          const shellDoc = new ShellDoc(shellYdoc);
          try {
            await withLiveDoc(ctx, file.id, pageId, access.userId, (pageYdoc) => {
              const page = new CanvasDoc(pageYdoc, { shell: shellDoc, pageId, origin: "restore" });
              try {
                restorePageNodes(page, nodes, "restore");
              } finally {
                page.dispose();
              }
            });
            await publishPage(ctx, file.id, pageId);
          } finally {
            shellYdoc.destroy();
          }
        },
      });
      return { pages: result.pages, missing: result.missing };
    } catch (error) {
      if (error instanceof RestoreRefused) refuse(error.message);
      throw error;
    }
  },

  async search(ctx, args) {
    const access = requireRole(ctx, "guest");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const clean = String(args.q ?? "")
      .trim()
      .slice(0, 100)
      .toLowerCase();
    if (!clean) return [];
    const limit = Math.min(Math.max(1, Math.floor(Number(args.limit ?? 50))), 50);

    const shellState = await readDocState(ctx, file.id, "shell");
    const shellYdoc = new Y.Doc();
    Y.applyUpdate(shellYdoc, shellState);
    const shellDoc = new ShellDoc(shellYdoc);

    const hits: { nodeId: string; pageId: string; name: string; text: string }[] = [];
    try {
      for (const pageMeta of shellDoc.pages()) {
        if (hits.length >= limit) break;
        const pageState = await readDocState(ctx, file.id, pageMeta.id);
        const pageYdoc = new Y.Doc();
        Y.applyUpdate(pageYdoc, pageState);
        const page = new CanvasDoc(pageYdoc, { shell: shellDoc, pageId: pageMeta.id });
        try {
          for (const nodeId of page.nodesMap.keys()) {
            const node = page.rawNode(nodeId);
            if (!node) continue;
            const hay = `${node.name ?? ""} ${node.text ?? ""}`.toLowerCase();
            if (hay.includes(clean)) {
              hits.push({ nodeId, pageId: pageMeta.id, name: node.name ?? "", text: node.text ?? "" });
              if (hits.length >= limit) break;
            }
          }
        } finally {
          page.dispose();
          pageYdoc.destroy();
        }
      }
      return hits;
    } finally {
      shellYdoc.destroy();
    }
  },

  async detach(ctx, args) {
    const access = requireRole(ctx, "editor");
    const file = requireFile(ctx, access, String(args.fileId ?? ""));
    const refs = Array.isArray(args.refs) ? args.refs.filter((r): r is string => typeof r === "string") : [];
    const pageIds = Array.isArray(args.pageIds) ? args.pageIds.filter((p): p is string => typeof p === "string") : [];
    const out: { pageId: string; detached: number }[] = [];
    if (!refs.length || !pageIds.length) return out;

    const shellState = await readDocState(ctx, file.id, "shell");
    const shellYdoc = new Y.Doc();
    Y.applyUpdate(shellYdoc, shellState);
    const live = new Set(new ShellDoc(shellYdoc).pages().map((p) => p.id));
    shellYdoc.destroy();

    const clippedRefs = refs.slice(0, 5000);
    for (const pageId of pageIds.slice(0, 500)) {
      if (!/^[\w-]{1,64}$/.test(pageId) || !live.has(pageId)) continue;
      let detached = 0;
      const changedShellYdoc = new Y.Doc();
      Y.applyUpdate(changedShellYdoc, await readDocState(ctx, file.id, "shell"));
      const shellDoc = new ShellDoc(changedShellYdoc);
      try {
        await withLiveDoc(ctx, file.id, pageId, access.userId, (ydoc) => {
          const page = new CanvasDoc(ydoc, { shell: shellDoc, pageId, origin: access.userId });
          try {
            detached = detachRefs(page, clippedRefs, "detach");
          } finally {
            page.dispose();
          }
        });
      } finally {
        changedShellYdoc.destroy();
      }
      if (detached > 0) {
        await publishPage(ctx, file.id, pageId);
      }
      out.push({ pageId, detached });
    }
    return out;
  },
};
