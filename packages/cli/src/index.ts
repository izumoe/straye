#!/usr/bin/env bun
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { installDocEngines } from "@straye/doc/engines";
import { buildServer, type McpBackend } from "../../../src/lib/server/mcp/handler";
import type { Identity } from "../../../src/lib/server/mcp/identity";
import { errorResult, ToolError, type ToolResult } from "../../../src/lib/server/mcp/results";
import { callTool } from "../../../src/lib/server/mcp/tools";
import { NO_RENDERER } from "../../../src/lib/server/render/page";
import { localHost } from "./host";
import { ServiceRefused, service } from "./service";

// `straye mcp`: Straye's MCP server on your own machine, over stdio. The tools are the cloud server's, and the doc
// work they do (reading and changing pages) runs here, against your files' docs, which it reads and writes through
// your access key. That is what makes agent calls on a paid plan free of any weekly cap: a call costs the service a
// read and a write, not a server holding your file. Tools that draw (screenshots, exports) need the cloud's renderer
// and are passed to the cloud server as they are.

const HELP = `straye mcp: Straye's MCP server, on this machine, over stdio.

Set STRAYE_KEY to an access key from Settings, Agents in Straye. STRAYE_URL is the
Straye service to use (default https://api.straye.dev; a self-hosted Straye's Convex site URL).

  claude mcp add straye --env STRAYE_KEY=sk_... -- bunx straye mcp
`;

function config() {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? args[at + 1] : undefined;
  };
  return {
    command: args[0],
    key: flag("key") ?? process.env.STRAYE_KEY ?? "",
    url: flag("url") ?? process.env.STRAYE_URL ?? "https://api.straye.dev",
    app: flag("app") ?? process.env.STRAYE_APP ?? "https://app.straye.dev",
  };
}

/** The cloud MCP server, connected the first time a tool needs it. */
function cloud(url: string, key: string) {
  let connected: Promise<Client> | null = null;
  return async (name: string, args: Record<string, unknown>): Promise<ToolResult> => {
    connected ??= (async () => {
      const client = new Client({ name: "straye-local", version: "0.1.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${key}` } },
        }),
      );
      return client;
    })();
    return (await (await connected).callTool({ name, arguments: args })) as ToolResult;
  };
}

async function mcp() {
  const { key, url, app } = config();
  if (!key) {
    process.stderr.write(HELP);
    process.exit(2);
  }
  // Booleans (paper.js) and shader fills, as on the cloud server.
  installDocEngines();
  const svc = service(url, key);
  const host = localHost(svc, app);
  const viaCloud = cloud(svc.url, key);
  const backend: McpBackend = {
    identify: (_hash, clientName) => svc.request<Identity>({ type: "op", op: "identify", args: { clientName } }),
    begin: (_hash, tool) => svc.request<Identity>({ type: "op", op: "begin", args: { tool } }),
    async call({ identity, name, args, deadline }) {
      try {
        const result = await callTool({ host, identity, hash: "", origin: app, deadline }, name, args);
        // A tool that draws answers that there is no renderer here: the cloud has one, so the call goes there.
        if (result.isError && result.content.some((block) => block.type === "text" && block.text === NO_RENDERER))
          return viaCloud(name, args);
        return result;
      } catch (error) {
        // A tool that draws: the cloud has the renderer, so the call goes there as it is.
        if (error instanceof ToolError && error.message === NO_RENDERER) return viaCloud(name, args);
        if (error instanceof ToolError || error instanceof ServiceRefused) return errorResult(error.message);
        throw error;
      }
    },
  };
  let identity: Identity;
  try {
    identity = await backend.identify("", "straye-local");
  } catch (error) {
    process.stderr.write(`straye mcp: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
  const server = buildServer({ backend, identity, hash: "" });
  await server.connect(new StdioServerTransport());
  process.stderr.write(`straye mcp: ready as ${identity.keyName} on ${identity.teamName}\n`);
}

const { command } = config();
if (command === "mcp") await mcp();
else {
  process.stdout.write(HELP);
  process.exit(command ? 2 : 0);
}
