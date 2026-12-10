import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { sha256Hex } from "../crypto";
import { GUIDES, SERVER_INSTRUCTIONS } from "./guides";
import { type Identity, KeyRefused } from "./identity";
import { bearerChallenge } from "./oauth";
import { errorResult, ToolError, type ToolResult } from "./results";
import { readOnly, TOOL_DEFINITIONS, TOOL_TIMEOUT_MS, type ToolDefinition } from "./tool-definitions";

// The remote MCP server at <CONVEX_SITE_URL>/mcp, a Convex HTTP action (convex/http.ts): the core tools and their
// extensions over Streamable HTTP, stateless, one short-lived server per request (the official MCP TypeScript SDK's
// web-standard handler). Callers send `Authorization: Bearer <token>`: an access key from the Agents page, or an
// OAuth access token from signing in with a Straye account (./oauth.ts). Convex checks either on every request, so a
// revoked key or connection stops at its next call. An agent acts as its person with their role: a viewer's agent
// sees and runs only the read tools.
//
// This part speaks the protocol and checks the bearer; each tool call then runs in a Node action (tools.ts, through
// the backend's `call`), where the docs load and the renderer draws.

/** What the protocol needs from Convex: the bearer checks (convex/mcp.ts identify and begin), and the tools. */
export type McpBackend = {
  identify(hash: string, clientName?: string): Promise<Identity>;
  begin(hash: string, tool: string): Promise<Identity>;
  /** Runs one tool as `identity`; `deadline` is when the call times out (ms since the epoch). */
  call(input: {
    hash: string;
    identity: Identity;
    name: string;
    args: Record<string, unknown>;
    deadline: number;
  }): Promise<ToolResult>;
};

const SERVER_INFO = { name: "straye", title: "Straye", version: "1.0.0" };

/** The guides offered as MCP prompts too, for clients that show prompts (get_guide serves every guide). */
const PROMPTS = ["rive-spline"] as const;

/** The tools a key may see: everything for editors and admins, the read tools for viewers. */
export function toolsFor(role: Identity["role"]): ToolDefinition[] {
  return TOOL_DEFINITIONS.filter((tool) => role !== "viewer" || readOnly(tool));
}

/**
 * 401 with the challenge that starts OAuth discovery (./oauth.ts), so an MCP client can offer "sign in with your
 * Straye account". A refused token is marked invalid_token, which is also what tells a client to refresh it.
 */
function unauthorized(site: string, message: string, tokenSent: boolean): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32001, message }, id: null },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": bearerChallenge(
          site,
          tokenSent ? { code: "invalid_token", description: message } : undefined,
        ),
      },
    },
  );
}

function bearerKey(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/** The files an export made, in the order its items were asked for; items that failed are left out. */
export function inRequestOrder<I, E>(items: I[], made: Map<I, E>): E[] {
  return items.flatMap((item) => {
    const done = made.get(item);
    return done ? [done] : [];
  });
}

function withTimeout(work: Promise<ToolResult>, deadline: number): Promise<ToolResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<ToolResult>((resolve) => {
      timer = setTimeout(
        () => resolve(errorResult("Tool call timed out. Please check your file then try again.")),
        Math.max(0, deadline - Date.now()),
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

export type Session = { backend: McpBackend; identity: Identity; hash: string };

/** One MCP server over a backend: the remote handler below builds one per request, the local CLI one per process. */
export function buildServer(session: Session): Server {
  const server = new Server(SERVER_INFO, {
    capabilities: { tools: {}, prompts: {} },
    instructions: SERVER_INSTRUCTIONS,
  });
  server.setRequestHandler("prompts/list", async () => ({
    prompts: PROMPTS.map((name) => ({ name, description: GUIDES[name]?.summary ?? name })),
  }));
  server.setRequestHandler("prompts/get", async (request) => {
    const guide = PROMPTS.includes(request.params.name as (typeof PROMPTS)[number])
      ? GUIDES[request.params.name]
      : null;
    if (!guide) throw new Error(`Unknown prompt: "${request.params.name}". Prompts: ${PROMPTS.join(", ")}.`);
    return {
      description: guide.summary,
      messages: [{ role: "user" as const, content: { type: "text" as const, text: guide.text } }],
    };
  });
  server.setRequestHandler("tools/list", async () => ({
    tools: toolsFor(session.identity.role).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as { type: "object" },
      annotations: tool.annotations,
    })),
  }));
  server.setRequestHandler("tools/call", async (request) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      // Every call is counted and re-checks the key, so a key revoked mid-session stops here.
      const deadline = Date.now() + TOOL_TIMEOUT_MS;
      session.identity = await session.backend.begin(session.hash, name);
      const work = session.backend.call({ hash: session.hash, identity: session.identity, name, args, deadline });
      // A call that times out still finishes in the background; its answer is dropped.
      work.catch(() => {});
      return await withTimeout(work, deadline);
    } catch (error) {
      if (error instanceof ToolError || error instanceof KeyRefused) return errorResult(error.message);
      console.error("MCP tool failed", name, error);
      return errorResult(`${name} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  return server;
}

/**
 * POST /mcp (and GET or DELETE, which a stateless server answers 405). `site` is the origin the server is reached
 * at (the Convex site), which the 401's challenge points discovery at.
 */
export async function handleMcp(request: Request, backend: McpBackend, site: string): Promise<Response> {
  // An access key from the Agents page or an OAuth access token: Convex tells them apart by their hash.
  const key = bearerKey(request);
  if (!key)
    return unauthorized(
      site,
      "Nollie needs you to sign in: connect with OAuth, or send Authorization: Bearer <access key> made on the Agents page.",
      false,
    );
  const hash = await sha256Hex(key);

  let parsedBody: unknown;
  if (request.method === "POST") {
    parsedBody = await request
      .clone()
      .json()
      .catch(() => undefined);
  }
  const messages = Array.isArray(parsedBody) ? parsedBody : parsedBody ? [parsedBody] : [];
  const initialize = messages.find((message) => (message as { method?: string })?.method === "initialize") as
    | { params?: { clientInfo?: { name?: string } } }
    | undefined;

  let identity: Identity;
  try {
    identity = await backend.identify(hash, initialize?.params?.clientInfo?.name);
  } catch (error) {
    if (error instanceof KeyRefused) return unauthorized(site, error.message, true);
    throw error;
  }

  const session: Session = { backend, identity, hash };
  const handler = createMcpHandler(() => buildServer(session));
  return handler.fetch(request, parsedBody === undefined ? {} : { parsedBody });
}
