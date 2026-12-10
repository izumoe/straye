// `bun run perf`: the whole perf run from nothing. Builds the app, starts the local Nollie server on PERF_PORT (5175)
// with dev sign-in serving dist, seeds it (scripts/seed-perf.ts), runs the Playwright suite (playwright.config.ts),
// and stops what it started. Arguments after `--` go to `playwright test`.
//
// Setup steps retry; the measurements never do (playwright.config.ts). The exit code is Playwright's.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { seedPerf } from "../scripts/seed-perf";
import { baseURL, email, port, root } from "./config";

/** A throwaway database the seed fills: kept between runs, so a rerun reuses what it made (scripts/seed-perf.ts). */
const dataDir = join(root, "perf", ".cache", "data");

const started: ChildProcess[] = [];
const log = (message: string) => console.log(`[perf] ${message}`);

function stopAll() {
  for (const child of started.reverse()) {
    if (child.exitCode !== null || !child.pid) continue;
    try {
      // The server runs in its own process group (detached), so this stops what it started too.
      process.kill(-child.pid, "SIGTERM");
    } catch {}
  }
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    stopAll();
    process.exit(130);
  });

function run(command: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("error", (error) => fail(error));
    child.on("exit", (code) =>
      code === 0 ? done(out) : fail(new Error(`${command} ${args.join(" ")} exited (${code}):\n${out}`)),
    );
  });
}

async function reachable(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

/** Starts the app's server with dev sign-in, serving the build, and answers once it is answering. */
async function backend(): Promise<void> {
  if (await reachable(`${baseURL}/health`))
    throw new Error(`Something is already serving ${baseURL}; stop it or set PERF_PORT.`);
  const server = spawn("bun", ["run", "server"], {
    cwd: root,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, DEV_AUTH: "1", DATA_DIR: dataDir, PORT: String(port), ADMIN_EMAILS: email },
  });
  started.push(server);
  let output = "";
  for (const stream of [server.stdout, server.stderr])
    stream?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (process.env.PERF_VERBOSE) process.stdout.write(`[server] ${chunk}`);
    });

  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null)
      throw new Error(`The server exited (${server.exitCode}) before it was up:\n${output}`);
    if (await reachable(`${baseURL}/health`)) {
      log(`server up at ${baseURL}, data in ${dataDir}`);
      return;
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`The server wasn't up after 120 s:\n${output}`);
}

async function main(): Promise<number> {
  const startedAt = Date.now();
  if (!process.env.PERF_SKIP_BUILD) {
    log("building the app (vite build)");
    await run("bun", ["run", "build"]);
  }
  await backend();
  await seedPerf();
  log(`serving ${baseURL} (setup took ${Math.round((Date.now() - startedAt) / 1000)} s)`);

  const extra = process.argv.slice(2);
  const code = await new Promise<number>((done) => {
    const child = spawn("bunx", ["playwright", "test", ...extra], { cwd: root, stdio: "inherit" });
    child.on("exit", (exit) => done(exit ?? 1));
  });
  if (existsSync(join(root, "perf-results.json")))
    log(`results: ${JSON.stringify(JSON.parse(readFileSync(join(root, "perf-results.json"), "utf8")).status)}`);
  return code;
}

main()
  .then((code) => {
    stopAll();
    process.exit(code);
  })
  .catch((error) => {
    console.error(`[perf] setup failed: ${(error as Error).message}`);
    stopAll();
    process.exit(2);
  });
