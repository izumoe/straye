// Seeds the local Nollie backend for the perf suite (perf/): signs the admin in, makes ~30 dashboard files with
// thumbnails, a file with a few artboards and a file with 5,000 layers (scripts/big-page.ts), an animated copy of it,
// then writes what it made to perf/.cache/seed.json for the tests. Safe to run again: files are found by name and
// reused.
//
//   bun scripts/seed-perf.ts
//
// Needs the app and its backend running (perf/run.ts builds and starts them): PERF_BASE_URL, default
// http://localhost:5175. Everything goes through the app's own surfaces, as a browser and an agent use them: the RPC
// the app calls, MCP with an access key (Team settings, Agents), and the thumbnail upload.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import type { Client } from "@modelcontextprotocol/client";
import { baseURL, cacheDir, email, type Seed, seedFile } from "../perf/config";
import { buildBigPage, LAYERS_PER_BOARD } from "./big-page";
import { type Call, connectMcp } from "./mcp";

const dashboardFiles = Number(process.env.PERF_DASHBOARD_FILES ?? 30);
const layers = Number(process.env.PERF_LAYERS ?? 5000);
const artboards = 6;
/** How many of the animated file's layers play an animation (perf/perf.spec.ts's second drag target). */
const animated = 50;

/** Retries a setup step (never a measurement) a few times, for an app still starting. */
async function retry<T>(what: string, step: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await step();
    } catch (error) {
      if (attempt >= attempts) throw error;
      console.warn(`[perf] ${what} failed (attempt ${attempt}/${attempts}), retrying: ${(error as Error).message}`);
      await new Promise((done) => setTimeout(done, 2000 * attempt));
    }
  }
}

/** The seeded admin's session cookie, from the dev sign-in perf/run.ts starts the server with. */
async function devLogin(): Promise<string> {
  const response = await fetch(`${baseURL}/api/auth/dev-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, name: "Perf Admin" }),
  });
  if (!response.ok) throw new Error(`Dev sign-in answered ${response.status}: ${await response.text()}`);
  const [cookie] = response.headers.getSetCookie();
  if (!cookie) throw new Error("Dev sign-in set no session cookie.");
  return cookie.split(";")[0] as string;
}

async function rpc<T>(cookie: string, module: string, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(`${baseURL}/api/rpc/${module}/${fn}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const body = (await response.json()) as { ok: boolean; data?: T; message?: string };
  if (!body.ok) throw new Error(`${module}.${fn}: ${body.message}`);
  return body.data as T;
}

/**
 * The key the seed talks to MCP with, kept in perf/.cache between runs (it is only ever shown once, when it is made).
 * A key that no longer works is replaced.
 */
async function accessKey(cookie: string): Promise<{ client: Client; call: Call }> {
  const file = join(cacheDir, "mcp-key");
  const url = `${baseURL}/mcp`;
  if (existsSync(file)) {
    try {
      return await connectMcp(url, readFileSync(file, "utf8").trim(), "perf-seed");
    } catch {}
  }
  const { secret } = await rpc<{ secret: string }>(cookie, "accessKeys", "create", { name: "Perf seed" });
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(file, secret);
  return connectMcp(url, secret, "perf-seed");
}

type Listed = { files: { id: string; name: string }[] };

/** The team's files by name, so a rerun finds what a previous one made instead of making it again. */
async function files(call: Call): Promise<Map<string, string>> {
  const listed = await call<Listed>("list_files", { limit: 200 });
  return new Map(listed.files.map((file) => [file.name, file.id]));
}

/** A `width` × `height` PNG of one colour: what a dashboard card shows, without a browser to draw one. */
function solidPng(width: number, height: number, [red, green, blue]: number[]): Buffer {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * row + 1 + x * 3;
      raw[at] = red as number;
      raw[at + 1] = green as number;
      raw[at + 2] = blue as number;
    }
  }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.byteLength, 0);
    head.write(type, 4, "ascii");
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(2, 9);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function uploadThumbnail(cookie: string, fileId: string, colour: number[]): Promise<void> {
  const response = await fetch(`${baseURL}/api/uploads/asset`, {
    method: "POST",
    headers: { cookie, "content-type": "image/png", "x-file-id": fileId, "x-upload-kind": "thumbnail" },
    body: new Uint8Array(solidPng(640, 400, colour)),
  });
  if (!response.ok) throw new Error(`Thumbnail answered ${response.status}: ${await response.text()}`);
}

/** The file's first page, its artboards and how many layers it holds (get_basic_info counts the page's root too). */
async function basicInfo(call: Call, fileId: string) {
  const info = await call<{ pageId: string; nodeCount: number; artboards: { id: string }[] }>("get_basic_info", {
    fileId,
  });
  return { ...info, nodeCount: info.nodeCount - 1 };
}

/** Up to `limit` of a subtree's layer ids, a level at a time (set_animation takes the layers, not the artboard). */
async function layersUnder(call: Call, fileId: string, rootId: string, limit: number): Promise<string[]> {
  const ids: string[] = [];
  const queue = [rootId];
  while (queue.length && ids.length < limit) {
    const parent = queue.shift() as string;
    const { children } = await call<{ children: { id: string; childCount: number }[] }>("get_children", {
      fileId,
      nodeId: parent,
    });
    for (const child of children) {
      if (ids.length >= limit) break;
      ids.push(child.id);
      if (child.childCount) queue.push(child.id);
    }
  }
  return ids;
}

const COLOURS = [
  [242, 54, 107],
  [59, 130, 246],
  [16, 185, 129],
  [245, 158, 11],
  [139, 92, 246],
  [6, 182, 212],
];

export async function seedPerf(): Promise<Seed> {
  const started = Date.now();
  const cookie = await retry("sign in", devLogin);
  const { client, call } = await accessKey(cookie);
  const existing = await retry("list files", () => files(call));

  /** A file by name, making it with `make` when a previous run hasn't: the seed is safe to run again. */
  const ensure = async (name: string, make: () => Promise<string>): Promise<string> => existing.get(name) ?? make();

  const create = async (name: string): Promise<string> => {
    const made = await call<{ fileId: string }>("create_file", { name });
    console.log(`[perf] made ${name}`);
    return made.fileId;
  };

  // The dashboard: names on cards with thumbnails, which is what a repeat open draws.
  const dashboard: Seed["dashboard"] = [];
  for (let i = 0; i < dashboardFiles; i++) {
    const name = `Perf ${String(i + 1).padStart(2, "0")}`;
    const fileId = await ensure(name, async () => {
      const made = await create(name);
      await uploadThumbnail(cookie, made, COLOURS[i % COLOURS.length] as number[]);
      return made;
    });
    dashboard.push({ fileId, name });
  }

  // A file of plain artboards: the reopen target.
  const artboardFileId = await ensure("Perf artboards", async () => {
    const fileId = await create("Perf artboards");
    await buildBigPage(call, { fileId, boards: artboards });
    return fileId;
  });
  const artboardInfo = await basicInfo(call, artboardFileId);

  // The 5,000-layer drag target, and its twin with animations playing.
  const layersFileId = await ensure("Perf layers", async () => {
    const fileId = await create("Perf layers");
    await buildBigPage(call, {
      fileId,
      boards: Math.round(layers / LAYERS_PER_BOARD),
      onBoard: (done) => {
        if (done % 10 === 0) console.log(`[perf] ${done} boards (${Math.round((Date.now() - started) / 1000)}s)`);
      },
    });
    return fileId;
  });
  const layersInfo = await basicInfo(call, layersFileId);
  const [layersBoard] = layersInfo.artboards;

  const animatedFileId = await ensure("Perf layers animated", async () => {
    const copies = await rpc<{ id: string }[]>(cookie, "files", "duplicate", { fileIds: [layersFileId] });
    const copy = copies[0];
    if (!copy) throw new Error("Duplicating the 5,000-layer file answered no copy.");
    await rpc(cookie, "files", "rename", { fileId: copy.id, name: "Perf layers animated" });
    const [board] = (await basicInfo(call, copy.id)).artboards;
    if (!board) throw new Error("The animated copy has no artboard.");
    await call("set_animation", {
      fileId: copy.id,
      nodeIds: await layersUnder(call, copy.id, board.id, animated),
      preset: "spin",
      iterations: "infinite",
    });
    return copy.id;
  });
  const animatedInfo = await basicInfo(call, animatedFileId);
  const [animatedBoard] = animatedInfo.artboards;
  if (!layersBoard || !animatedBoard) throw new Error("The seeded files have no artboards.");

  /** The drag target of a big page: the "Drag me" layer its first artboard was built with. */
  const dragOf = async (fileId: string, boardId: string) => {
    const { children } = await call<{ children: { id: string; name: string }[] }>("get_children", {
      fileId,
      nodeId: boardId,
    });
    const drag = children.find((child) => child.name === "Drag me");
    if (!drag) throw new Error(`${fileId}'s first artboard has no "Drag me" layer.`);
    return drag.id;
  };
  const seed: Seed = {
    dashboard,
    artboards: {
      fileId: artboardFileId,
      pageId: artboardInfo.pageId,
      artboardIds: artboardInfo.artboards.map((artboard) => artboard.id),
    },
    layers: {
      fileId: layersFileId,
      pageId: layersInfo.pageId,
      nodeCount: layersInfo.nodeCount,
      artboardId: layersBoard.id,
      dragId: await dragOf(layersFileId, layersBoard.id),
    },
    animated: {
      fileId: animatedFileId,
      pageId: animatedInfo.pageId,
      nodeCount: animatedInfo.nodeCount,
      artboardId: animatedBoard.id,
      dragId: await dragOf(animatedFileId, animatedBoard.id),
      animatedCount: animated,
    },
  };
  await client.close();
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(seedFile, `${JSON.stringify(seed, null, 2)}\n`);
  console.log(
    `[perf] seeded in ${Date.now() - started} ms: ${dashboard.length} dashboard files, ` +
      `${seed.artboards.artboardIds.length} artboards, ${seed.layers.nodeCount} layers -> ${seedFile}`,
  );
  return seed;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await seedPerf();
