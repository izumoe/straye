export const OAUTH_SCOPES = ["canvas", "offline_access"] as const;

// OAuth discovery for the MCP server ("sign in with your Straye account"), per the MCP authorization spec. A client
// that gets a 401 from <CONVEX_SITE_URL>/mcp reads the WWW-Authenticate header, fetches the protected resource
// metadata (RFC 9728) named there, which points at the authorization server, then fetches that server's metadata
// (RFC 8414). The authorization server is Better Auth's OAuth provider on the same Convex site (convex/auth.ts), so
// its issuer is `<CONVEX_SITE_URL>/api/auth` and its metadata lives at
// `/.well-known/oauth-authorization-server/api/auth`. These documents have to sit at the site's root, outside
// /api/auth, so convex/http.ts serves them from here.

const PROTECTED_RESOURCE = "/.well-known/oauth-protected-resource";
const AUTHORIZATION_SERVER = "/.well-known/oauth-authorization-server";
const MCP_PATH = "/mcp";
const ISSUER_PATH = "/api/auth";

export const isOAuthDiscoveryRoute = (pathname: string) =>
  pathname === PROTECTED_RESOURCE ||
  pathname === `${PROTECTED_RESOURCE}${MCP_PATH}` ||
  pathname === AUTHORIZATION_SERVER ||
  pathname === `${AUTHORIZATION_SERVER}${ISSUER_PATH}`;

/** Where a client finds how to sign in, for the 401's WWW-Authenticate header. */
export const resourceMetadataUrl = (origin: string) => `${origin}${PROTECTED_RESOURCE}${MCP_PATH}`;

/** The WWW-Authenticate challenge on a 401 from /mcp: where to discover sign-in, and which scopes to ask for. */
export function bearerChallenge(origin: string, error?: { code: "invalid_token"; description: string }): string {
  const parts = [
    `realm="Nollie"`,
    `resource_metadata="${resourceMetadataUrl(origin)}"`,
    `scope="${OAUTH_SCOPES.join(" ")}"`,
  ];
  // RFC 6750: no error code when the request carried no token at all.
  if (error) parts.push(`error="${error.code}"`, `error_description="${error.description.replace(/["\\]/g, "")}"`);
  return `Bearer ${parts.join(", ")}`;
}

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" };

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { ...CORS, "Cache-Control": "public, max-age=60" },
  });
}

/** Better Auth's own path for its authorization server metadata, under the issuer. */
export const ISSUER_METADATA_PATH = `${ISSUER_PATH}${AUTHORIZATION_SERVER}`;

export type DiscoveryHosts = {
  /** The Convex site the MCP server and Better Auth answer on. */
  site: string;
  /** The app, where people read about connecting agents. */
  app: string;
  /** Better Auth's authorization server metadata (ISSUER_METADATA_PATH on the site). */
  authorizationServer(): Promise<Response>;
};

export async function handleOAuthDiscovery(request: Request, hosts: DiscoveryHosts): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } });
  const { pathname } = new URL(request.url);
  const site = hosts.site.replace(/\/+$/, "");

  if (pathname.startsWith(PROTECTED_RESOURCE)) {
    return json({
      resource: `${site}${MCP_PATH}`,
      authorization_servers: [`${site}${ISSUER_PATH}`],
      scopes_supported: [...OAUTH_SCOPES],
      bearer_methods_supported: ["header"],
      resource_name: "Nollie",
      resource_documentation: `${hosts.app.replace(/\/+$/, "")}/team/agents`,
    });
  }

  // The authorization server's own document, from Better Auth: its URLs are built from Better Auth's baseURL.
  const upstream = await hosts.authorizationServer().catch(() => null);
  if (!upstream?.ok) return json({ error: "temporarily_unavailable" }, 503);
  return json(await upstream.json());
}
