import { Hono } from "hono";
import { handleMcp } from "../../src/lib/server/mcp/handler.ts";
import { createMcpBackend, type McpBackendDeps } from "../mcp/backend.ts";

export function createMcpRoutes(deps: McpBackendDeps): Hono {
  const app = new Hono();
  const backend = createMcpBackend(deps);

  app.options(
    "/",
    () =>
      new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id",
          "Access-Control-Max-Age": "86400",
        },
      }),
  );

  app.all("/", async (c) => {
    const response = await handleMcp(c.req.raw, backend, deps.siteUrl.replace(/\/+$/, ""));
    const headers = new Headers(response.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  });

  return app;
}
