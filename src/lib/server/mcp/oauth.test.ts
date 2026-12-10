import { describe, expect, it, vi } from "vitest";
import { bearerChallenge, handleOAuthDiscovery, ISSUER_METADATA_PATH, isOAuthDiscoveryRoute } from "./oauth";

// OAuth discovery for the MCP server on the Convex site: the 401 challenge points at the protected resource
// metadata, which points at Better Auth's issuer on the same site, whose own metadata is relayed from Better Auth.

const SITE = "https://example.convex.site";
const APP = "https://app.straye.test";
const hosts = (authorizationServer = async () => Response.json({})) => ({ site: SITE, app: APP, authorizationServer });

describe("MCP OAuth discovery", () => {
  it("challenges with the resource metadata URL, and marks a refused token invalid", () => {
    expect(bearerChallenge(SITE)).toBe(
      `Bearer realm="Nollie", resource_metadata="${SITE}/.well-known/oauth-protected-resource/mcp", scope="canvas offline_access"`,
    );
    expect(bearerChallenge(SITE, { code: "invalid_token", description: 'Revoked "now"' })).toContain(
      `error="invalid_token", error_description="Revoked now"`,
    );
  });

  it("serves the protected resource metadata at the RFC 9728 path and the root, naming the Convex site", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      expect(isOAuthDiscoveryRoute(path)).toBe(true);
      const response = await handleOAuthDiscovery(new Request(`${SITE}${path}`), hosts());
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(await response.json()).toMatchObject({
        resource: `${SITE}/mcp`,
        authorization_servers: [`${SITE}/api/auth`],
        scopes_supported: ["canvas", "offline_access"],
        resource_documentation: `${APP}/team/agents`,
      });
    }
    expect(isOAuthDiscoveryRoute("/.well-known/oauth-protected-resource/other")).toBe(false);
  });

  it("relays the authorization server metadata from Better Auth", async () => {
    const metadata = { issuer: `${SITE}/api/auth`, token_endpoint: `${SITE}/api/auth/oauth2/token` };
    const upstream = vi.fn(async () => Response.json(metadata));
    const response = await handleOAuthDiscovery(
      new Request(`${SITE}/.well-known/oauth-authorization-server/api/auth`),
      hosts(upstream),
    );
    expect(upstream).toHaveBeenCalledOnce();
    expect(ISSUER_METADATA_PATH).toBe("/api/auth/.well-known/oauth-authorization-server");
    expect(await response.json()).toEqual(metadata);
    const down = await handleOAuthDiscovery(
      new Request(`${SITE}/.well-known/oauth-authorization-server`),
      hosts(async () => new Response("no", { status: 500 })),
    );
    expect(down.status).toBe(503);
    const post = await handleOAuthDiscovery(
      new Request(`${SITE}/.well-known/oauth-authorization-server`, { method: "POST" }),
      hosts(),
    );
    expect(post.status).toBe(405);
  });
});
