import { randomBytes } from "node:crypto";
import type { Hocuspocus } from "@hocuspocus/server";
import { Hono } from "hono";
import { handleOAuthDiscovery } from "../src/lib/server/mcp/oauth.ts";
import type { OidcConfig } from "./auth/oidc.ts";
import { createAuthRoutes } from "./auth/routes.ts";
import type { BlobStore } from "./blobs/types.ts";
import type { Db } from "./db/types.ts";
import { createAssetRoutes } from "./routes/assets.ts";
import { createMcpRoutes } from "./routes/mcp.ts";
import { createStaticRoutes } from "./routes/static.ts";
import { createUploadRoutes } from "./routes/uploads.ts";
import { createVersionRoutes } from "./routes/versions.ts";
import { createEventsRoute, EventBus } from "./rpc/events.ts";
import { rpcModules } from "./rpc/modules/index.ts";
import { createRpcRouter } from "./rpc/router.ts";

export interface AppConfig {
  oidc?: OidcConfig;
  externalOidc?: OidcConfig & { label: string };
  autoJoinDomains?: Set<string>;
  adminEmails?: Set<string>;
  defaultWorkspaceName?: string;
  siteUrl?: string;
  devAuth?: boolean;
  roomSecret?: string;
  staticDir?: string;
}

export function createApp(deps: {
  db: Db;
  blobs: BlobStore;
  events?: EventBus;
  hocuspocus?: Hocuspocus;
  config?: AppConfig;
}): Hono {
  const app = new Hono();
  const events = deps.events ?? new EventBus();
  const siteUrl = deps.config?.siteUrl ?? "http://localhost:5174";
  const roomSecret = deps.config?.roomSecret ?? randomBytes(32).toString("hex");

  app.get("/health", (c) => c.json({ ok: true }));

  app.route(
    "/api/auth",
    createAuthRoutes({
      db: deps.db,
      oidc: deps.config?.oidc,
      externalOidc: deps.config?.externalOidc,
      autoJoinDomains: deps.config?.autoJoinDomains,
      adminEmails: deps.config?.adminEmails,
      defaultWorkspaceName: deps.config?.defaultWorkspaceName,
      siteUrl: deps.config?.siteUrl,
      devAuth: deps.config?.devAuth,
      events,
    }),
  );

  app.route(
    "/api/rpc",
    createRpcRouter(
      {
        db: deps.db,
        blobs: deps.blobs,
        events,
        hocuspocus: deps.hocuspocus,
        siteUrl,
        roomSecret,
      },
      rpcModules,
    ),
  );

  app.route("/api/events", createEventsRoute(deps.db, events));

  app.route("/assets", createAssetRoutes(deps.blobs, { fallthrough: Boolean(deps.config?.staticDir) }));

  app.route("/api/uploads", createUploadRoutes({ db: deps.db, blobs: deps.blobs, events }));

  app.route("/docs/version", createVersionRoutes({ db: deps.db, blobs: deps.blobs, roomSecret }));

  app.route(
    "/mcp",
    createMcpRoutes({
      db: deps.db,
      blobs: deps.blobs,
      events,
      hocuspocus: deps.hocuspocus,
      siteUrl,
    }),
  );

  const oauthDiscovery = (c: { req: { raw: Request } }) =>
    handleOAuthDiscovery(c.req.raw, {
      site: siteUrl,
      app: siteUrl,
      authorizationServer: async () => new Response(null, { status: 404 }),
    });
  app.all("/.well-known/oauth-protected-resource", oauthDiscovery);
  app.all("/.well-known/oauth-protected-resource/mcp", oauthDiscovery);

  if (deps.config?.staticDir) {
    app.route("/", createStaticRoutes(deps.config.staticDir));
  }

  return app;
}
