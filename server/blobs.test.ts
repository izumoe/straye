// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { createDiskBlobStore } from "./blobs/disk.ts";
import { openSqlite } from "./db/sqlite.ts";

const dirs: string[] = [];

function setupStore() {
  const dir = mkdtempSync(join(tmpdir(), "straye-blobs-"));
  dirs.push(dir);
  const db = openSqlite(":memory:");
  const blobs = createDiskBlobStore(db, dir);
  return { dir, db, blobs };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("disk BlobStore", () => {
  it("stores, reads bytes and byte ranges, checks existence, and deletes by key or prefix", async () => {
    const { db, blobs } = setupStore();
    try {
      const key = "assets/file_1/0123456789abcdef01234567.mp4";
      const data = new TextEncoder().encode("0123456789abcdef");
      await blobs.put(key, data, { contentType: "video/mp4", meta: { fileId: "file_1" } });

      expect(await blobs.exists(key)).toBe(true);
      const got = await blobs.get(key);
      if (!got) throw new Error("Expected blob to exist");
      expect(got.size).toBe(data.byteLength);
      expect(got.contentType).toBe("video/mp4");
      expect(got.meta).toEqual({ fileId: "file_1" });
      expect(new TextDecoder().decode(await got.bytes())).toBe("0123456789abcdef");
      expect(new TextDecoder().decode(await got.range(4, 5))).toBe("45678");
      expect(await blobs.url(key)).toBeNull();

      await blobs.put("assets/file_1/fedcba9876543210fedcba98.png", new Uint8Array([1, 2, 3]), {
        contentType: "image/png",
      });
      await blobs.put("assets/file_2/aaaaaaaaaaaaaaaaaaaaaaaa.png", new Uint8Array([4, 5, 6]), {
        contentType: "image/png",
      });

      expect(await blobs.deletePrefix("assets/file_1")).toBe(2);
      expect(await blobs.exists(key)).toBe(false);
      expect(await blobs.exists("assets/file_2/aaaaaaaaaaaaaaaaaaaaaaaa.png")).toBe(true);

      await blobs.delete("assets/file_2/aaaaaaaaaaaaaaaaaaaaaaaa.png");
      expect(await blobs.exists("assets/file_2/aaaaaaaaaaaaaaaaaaaaaaaa.png")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("rejects path traversal keys", async () => {
    const { db, blobs } = setupStore();
    try {
      await expect(blobs.put("../escape.txt", new Uint8Array([1]))).rejects.toThrow(/Invalid blob key/);
      await expect(blobs.put("/etc/passwd", new Uint8Array([1]))).rejects.toThrow(/Invalid blob key/);
      await expect(blobs.get("assets/../../secret")).rejects.toThrow(/Invalid blob key/);
    } finally {
      db.close();
    }
  });

  it("serves blobs with ETag, 304, and video byte-range 206 over HTTP", async () => {
    const { db, blobs } = setupStore();
    try {
      const key = "assets/file_1/0123456789abcdef01234567.mp4";
      await blobs.put(key, new TextEncoder().encode("abcdefghij"), { contentType: "video/mp4" });
      const app = createApp({ db, blobs });

      const full = await app.request(`/assets/${key}`);
      expect(full.status).toBe(200);
      expect(full.headers.get("content-type")).toBe("video/mp4");
      expect(full.headers.get("accept-ranges")).toBe("bytes");
      expect(await full.text()).toBe("abcdefghij");

      const etag = full.headers.get("etag") as string;
      const notMod = await app.request(`/assets/${key}`, { headers: { "If-None-Match": etag } });
      expect(notMod.status).toBe(304);

      const partial = await app.request(`/assets/${key}`, { headers: { Range: "bytes=2-5" } });
      expect(partial.status).toBe(206);
      expect(partial.headers.get("content-range")).toBe("bytes 2-5/10");
      expect(await partial.text()).toBe("cdef");
    } finally {
      db.close();
    }
  });
});
