import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import type { Db } from "../db/types.ts";
import type { BlobStore, PutOptions, StoredBlob } from "./types.ts";

type BlobRow = {
  key: string;
  backend: string;
  size: number;
  content_type: string | null;
  meta_json: string;
};

const VALID_KEY = /^[a-zA-Z0-9/_.-]+$/;

export function assertValidBlobKey(key: string): void {
  if (!key || key.startsWith("/") || key.includes("..") || key.includes("\\") || !VALID_KEY.test(key)) {
    throw new Error(`Invalid blob key: ${key}`);
  }
  const segments = key.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error(`Invalid blob key: ${key}`);
  }
}

function resolveUnder(root: string, key: string): string {
  assertValidBlobKey(key);
  const absRoot = resolve(root);
  const target = resolve(absRoot, key);
  const rel = relative(absRoot, target);
  if (!rel || rel.startsWith("..") || rel.split(sep).includes("..")) {
    throw new Error(`Blob key escapes storage root: ${key}`);
  }
  return target;
}

function parseMeta(json: string): Record<string, string> {
  try {
    return JSON.parse(json) as Record<string, string>;
  } catch {
    return {};
  }
}

export function createDiskBlobStore(db: Db, rootDir: string): BlobStore {
  const root = resolve(rootDir);

  return {
    async put(key: string, body: Uint8Array, options: PutOptions = {}): Promise<void> {
      const target = resolveUnder(root, key);
      const existing = db.get<{ key: string }>("SELECT key FROM blobs WHERE key = ?", [key]);
      if (existing) return;
      await mkdir(dirname(target), { recursive: true });
      const tmp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
      await writeFile(tmp, body);
      try {
        await rename(tmp, target);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => {});
        throw error;
      }
      db.run(
        "INSERT OR IGNORE INTO blobs (key, backend, size, content_type, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [
          key,
          "disk",
          body.byteLength,
          options.contentType ?? "application/octet-stream",
          JSON.stringify(options.meta ?? {}),
          Date.now(),
        ],
      );
    },

    async get(key: string): Promise<StoredBlob | null> {
      const target = resolveUnder(root, key);
      const row = db.get<BlobRow>("SELECT key, backend, size, content_type, meta_json FROM blobs WHERE key = ?", [key]);
      if (!row) return null;
      return {
        size: row.size,
        contentType: row.content_type,
        meta: parseMeta(row.meta_json),
        async bytes(): Promise<Uint8Array> {
          const buf = await readFile(target);
          return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        },
        async range(offset: number, length: number): Promise<Uint8Array> {
          if (offset < 0 || length < 0 || offset >= row.size) return new Uint8Array(0);
          const count = Math.min(length, row.size - offset);
          if (count <= 0) return new Uint8Array(0);
          const fh = await open(target, "r");
          try {
            const out = new Uint8Array(count);
            const { bytesRead } = await fh.read(out, 0, count, offset);
            return bytesRead === count ? out : out.subarray(0, bytesRead);
          } finally {
            await fh.close();
          }
        },
      };
    },

    async exists(key: string): Promise<boolean> {
      assertValidBlobKey(key);
      return Boolean(db.get<{ key: string }>("SELECT key FROM blobs WHERE key = ?", [key]));
    },

    async delete(key: string): Promise<void> {
      const target = resolveUnder(root, key);
      await rm(target, { force: true });
      db.run("DELETE FROM blobs WHERE key = ?", [key]);
    },

    async deletePrefix(prefix: string): Promise<number> {
      const clean = prefix.replace(/\/+$/, "");
      assertValidBlobKey(clean);
      const likePattern = `${clean}/%`;
      const rows = db.all<{ key: string }>("SELECT key FROM blobs WHERE key = ? OR key LIKE ?", [clean, likePattern]);
      for (const row of rows) {
        const target = resolveUnder(root, row.key);
        await rm(target, { force: true });
      }
      const res = db.run("DELETE FROM blobs WHERE key = ? OR key LIKE ?", [clean, likePattern]);
      return Number(res.changes);
    },

    async url(): Promise<string | null> {
      return null;
    },
  };
}
