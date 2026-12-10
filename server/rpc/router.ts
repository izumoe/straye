import type { Hocuspocus } from "@hocuspocus/server";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { readSessionTokenFromHeaders } from "../auth/routes.ts";
import { SESSION_COOKIE } from "../auth/session.ts";
import type { BlobStore } from "../blobs/types.ts";
import type { Db } from "../db/types.ts";
import type { RpcContext } from "./context.ts";
import { RpcError } from "./errors.ts";
import type { EventBus } from "./events.ts";

export type RpcHandler = (ctx: RpcContext, args: Record<string, unknown>) => Promise<unknown> | unknown;
export type RpcRegistry = Record<string, Record<string, RpcHandler>>;

export interface RpcRouterDeps {
  db: Db;
  blobs: BlobStore;
  events: EventBus;
  hocuspocus?: Hocuspocus;
  siteUrl: string;
  roomSecret: string;
}

export function createRpcRouter(deps: RpcRouterDeps, modules: RpcRegistry): Hono {
  const app = new Hono();

  app.post("/:module/:fn", async (c) => {
    const mod = c.req.param("module");
    const fn = c.req.param("fn");
    const handler = modules[mod]?.[fn];
    if (!handler) {
      return c.json({ ok: false, code: "not_found", message: `Unknown RPC endpoint: ${mod}.${fn}` }, 404);
    }

    let args: Record<string, unknown> = {};
    const rawText = await c.req.text();
    if (rawText.trim()) {
      try {
        const parsed = JSON.parse(rawText) as Record<string, unknown>;
        if (parsed && typeof parsed === "object") {
          args =
            parsed.args && typeof parsed.args === "object" && !Array.isArray(parsed.args)
              ? (parsed.args as Record<string, unknown>)
              : parsed;
        }
      } catch {
        return c.json({ ok: false, code: "invalid", message: "Invalid JSON body." }, 400);
      }
    }

    const sessionToken =
      getCookie(c, SESSION_COOKIE) ??
      readSessionTokenFromHeaders(c.req.header("cookie"), c.req.header("authorization"));

    const ctx: RpcContext = {
      db: deps.db,
      blobs: deps.blobs,
      events: deps.events,
      hocuspocus: deps.hocuspocus,
      sessionToken,
      siteUrl: deps.siteUrl,
      roomSecret: deps.roomSecret,
    };

    try {
      const data = await handler(ctx, args);
      return c.json({ ok: true, data });
    } catch (error) {
      if (error instanceof RpcError) {
        return c.json({ ok: false, code: error.code, message: error.message }, error.status as 400 | 401 | 403 | 404);
      }
      console.error(`[rpc] ${mod}.${fn} failed:`, error);
      return c.json(
        { ok: false, code: "internal", message: error instanceof Error ? error.message : "Internal server error" },
        500,
      );
    }
  });

  return app;
}
