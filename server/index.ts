import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Hocuspocus } from "@hocuspocus/server";
import { createAdaptorServer } from "@hono/node-server";
import { WebSocketServer } from "ws";
import { type AppConfig, createApp } from "./app.ts";
import type { OidcConfig } from "./auth/oidc.ts";
import { type BlobStore, createBlobStore } from "./blobs/index.ts";
import { openSqlite } from "./db/sqlite.ts";
import type { Db } from "./db/types.ts";
import { EventBus } from "./rpc/events.ts";
import { createSyncServer, type SyncServerOptions } from "./sync/hocuspocus.ts";

export interface ServerOptions {
  port?: number;
  hostname?: string;
  db?: Db;
  databasePath?: string;
  blobs?: BlobStore;
  config?: AppConfig;
  sync?: SyncServerOptions;
}

export interface RunningServer {
  port: number;
  url: string;
  wsUrl: string;
  db: Db;
  blobs: BlobStore;
  events: EventBus;
  hocuspocus: Hocuspocus;
  close(): Promise<void>;
}

export function readEnvConfig(env: Record<string, string | undefined> = process.env): {
  port: number;
  hostname: string;
  databasePath: string;
  config: AppConfig;
} {
  const dataDir = env.DATA_DIR?.trim() || "./data";
  const databasePath = env.DATABASE_PATH?.trim() || join(dataDir, "straye.db");
  const port = Number(env.PORT || 3001);
  const hostname = env.HOST?.trim() || "0.0.0.0";
  const siteUrl = env.SITE_URL?.trim();

  const issuer = env.OIDC_ISSUER?.trim();
  const clientId = env.OIDC_CLIENT_ID?.trim();
  const clientSecret = env.OIDC_CLIENT_SECRET?.trim();
  const redirectUri =
    env.OIDC_REDIRECT_URI?.trim() || (siteUrl ? `${siteUrl.replace(/\/+$/, "")}/api/auth/callback` : undefined);

  let oidc: OidcConfig | undefined;
  if (issuer && clientId && clientSecret && redirectUri) {
    oidc = {
      issuer,
      clientId,
      clientSecret,
      redirectUri,
      ...(env.OIDC_SCOPES?.trim() ? { scopes: env.OIDC_SCOPES.trim() } : {}),
    };
  }

  const extIssuer = env.EXTERNAL_OIDC_ISSUER?.trim();
  const extClientId = env.EXTERNAL_OIDC_CLIENT_ID?.trim();
  const extClientSecret = env.EXTERNAL_OIDC_CLIENT_SECRET?.trim();
  const extRedirectUri =
    env.EXTERNAL_OIDC_REDIRECT_URI?.trim() ||
    (siteUrl ? `${siteUrl.replace(/\/+$/, "")}/api/auth/external/callback` : undefined);
  let externalOidc: (OidcConfig & { label: string }) | undefined;
  if (extIssuer && extClientId && extClientSecret && extRedirectUri) {
    externalOidc = {
      issuer: extIssuer,
      clientId: extClientId,
      clientSecret: extClientSecret,
      redirectUri: extRedirectUri,
      label: env.EXTERNAL_OIDC_LABEL?.trim() || "External account",
      ...(env.EXTERNAL_OIDC_SCOPES?.trim() ? { scopes: env.EXTERNAL_OIDC_SCOPES.trim() } : {}),
    };
  }

  const domainList = (env.AUTO_JOIN_DOMAINS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const autoJoinDomains = domainList.length > 0 ? new Set(domainList) : undefined;

  const adminEmails = new Set(
    (env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

  const rawStaticDir = env.STATIC_DIR?.trim();
  let staticDir: string | undefined;
  if (rawStaticDir && rawStaticDir !== "none") {
    staticDir = resolve(rawStaticDir);
  } else if (rawStaticDir === undefined) {
    const defaultDist = resolve(process.cwd(), "dist");
    if (existsSync(join(defaultDist, "index.html"))) {
      staticDir = defaultDist;
    }
  }

  return {
    port,
    hostname,
    databasePath,
    config: {
      oidc,
      externalOidc,
      autoJoinDomains,
      adminEmails,
      defaultWorkspaceName: env.DEFAULT_WORKSPACE_NAME?.trim() || "Nollie",
      siteUrl,
      devAuth: env.DEV_AUTH === "1",
      roomSecret: env.ROOM_TOKEN_SECRET?.trim(),
      staticDir,
    },
  };
}

export async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const envDefaults = readEnvConfig();
  const ownsDb = !options.db;
  const db = options.db ?? openSqlite(options.databasePath ?? envDefaults.databasePath);
  const blobs = options.blobs ?? createBlobStore(db);
  const baseConfig = options.config ?? envDefaults.config;
  const roomSecret = baseConfig.roomSecret ?? options.sync?.roomSecret ?? randomBytes(32).toString("hex");
  const config: AppConfig = { ...baseConfig, roomSecret };
  const events = new EventBus();
  const hocuspocus = createSyncServer(db, { ...options.sync, roomSecret });
  const app = createApp({ db, blobs, events, hocuspocus, config });

  const httpServer = createAdaptorServer({ fetch: app.fetch });
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (pathname !== "/ws" && pathname !== "/sync") {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      hocuspocus.handleConnection(ws, req);
    });
  });

  const port = options.port ?? envDefaults.port;
  const hostname = options.hostname ?? envDefaults.hostname;

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, hostname, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const address = httpServer.address() as AddressInfo;
  const actualPort = address.port;
  const host = hostname === "0.0.0.0" || hostname === "::" ? "127.0.0.1" : hostname;

  return {
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    wsUrl: `ws://${host}:${actualPort}/ws`,
    db,
    blobs,
    events,
    hocuspocus,
    async close() {
      hocuspocus.closeConnections();
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      if (ownsDb) db.close();
    },
  };
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1] as string).href;

if (isMain) {
  const server = await startServer();
  console.log(`Nollie server listening on ${server.url} (ws: ${server.wsUrl})`);
  const shutdown = () => {
    void server.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
