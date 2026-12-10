// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createApp } from "./app.ts";
import { type BlobStore, createDiskBlobStore } from "./blobs/index.ts";
import { openSqlite } from "./db/sqlite.ts";
import type { Db } from "./db/types.ts";

describe("production static SPA serving", () => {
  let tmpDir: string;
  let staticDir: string;
  let blobsDir: string;
  let db: Db;
  let blobs: BlobStore;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "straye-static-test-"));
    staticDir = join(tmpDir, "dist");
    blobsDir = join(tmpDir, "blobs");
    mkdirSync(join(staticDir, "assets"), { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><html><body>SPA Root</body></html>");
    writeFileSync(join(staticDir, "favicon.svg"), "<svg></svg>");
    writeFileSync(join(staticDir, "assets", "app-123.js"), "console.log('straye');");

    db = openSqlite(":memory:");
    blobs = createDiskBlobStore(db, blobsDir);
    await blobs.put("assets/file1/0123456789abcdef01234567.png", new Uint8Array([137, 80, 78, 71]), {
      contentType: "image/png",
    });

    app = createApp({ db, blobs, config: { staticDir } });
  });

  afterAll(() => {
    db.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("serves index.html on /", async () => {
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("SPA Root");
  });

  test("serves SPA fallback index.html on unknown client routes", async () => {
    const res = await app.request("/files/some-file-id");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("SPA Root");
  });

  test("serves root static files like /favicon.svg", async () => {
    const res = await app.request("/favicon.svg");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(await res.text()).toBe("<svg></svg>");
  });

  test("falls through /assets/<bundle>.js from blob route to static bundle", async () => {
    const res = await app.request("/assets/app-123.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/javascript");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(await res.text()).toBe("console.log('straye');");
  });

  test("still serves uploaded blobs and returns 404 JSON for missing valid blob keys", async () => {
    const found = await app.request("/assets/assets/file1/0123456789abcdef01234567.png");
    expect(found.status).toBe(200);
    expect(found.headers.get("content-type")).toBe("image/png");

    const missing = await app.request("/assets/assets/file1/fedcba9876543210fedcba98.png");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("application/json");
  });

  test("does not swallow /api routes or missing /assets/*.js with SPA fallback", async () => {
    const apiRes = await app.request("/api/rpc/unknown/fn", { method: "POST" });
    expect(apiRes.status).toBe(404);
    expect(apiRes.headers.get("content-type")).toContain("application/json");

    const missingAsset = await app.request("/assets/missing-chunk.js");
    expect(missingAsset.status).toBe(404);
    expect(await missingAsset.text()).toBe("Not found");
  });

  test("blocks path traversal outside staticDir", async () => {
    const res = await app.request("/..%2f..%2fpackage.json");
    expect(res.status).toBe(404);
  });
});
