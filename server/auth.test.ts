// @vitest-environment node
import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import type { OidcConfig } from "./auth/oidc.ts";
import { createDiskBlobStore } from "./blobs/disk.ts";
import { openSqlite } from "./db/sqlite.ts";

async function createMockOidc() {
  const issuer = "https://idp.example.test";
  const clientId = "straye-client";
  const clientSecret = "straye-secret";
  const redirectUri = "http://localhost:3001/api/auth/callback";
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = "key-1";
  publicJwk.use = "sig";
  publicJwk.alg = "RS256";

  let nextUser = { sub: "user-1", email: "tamsin@straye.dev", name: "Tamsin" };
  let lastChallenge: string | null = null;
  let lastRedirectUri: string | null = null;

  const mockFetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${issuer}/.well-known/openid-configuration`) {
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks.json`,
      });
    }
    if (url === `${issuer}/jwks.json`) {
      return Response.json({ keys: [publicJwk] });
    }
    if (url === `${issuer}/token`) {
      const form = new URLSearchParams(String(init?.body ?? ""));
      expect(form.get("client_id")).toBe(clientId);
      expect(form.get("client_secret")).toBe(clientSecret);
      const verifier = form.get("code_verifier") ?? "";
      const computed = createHash("sha256").update(verifier).digest("base64url");
      if (lastChallenge) expect(computed).toBe(lastChallenge);
      const code = form.get("code") ?? "";
      const nonce = Buffer.from(code, "base64url").toString("utf8");
      const idToken = await new SignJWT({
        email: nextUser.email,
        name: nextUser.name,
        nonce,
      })
        .setProtectedHeader({ alg: "RS256", kid: "key-1" })
        .setIssuer(issuer)
        .setAudience(clientId)
        .setSubject(nextUser.sub)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return Response.json({ id_token: idToken, access_token: "at_test" });
    }
    throw new Error(`Unexpected fetch to ${url}`);
  };

  const oidc: OidcConfig = { issuer, clientId, clientSecret, redirectUri, fetch: mockFetch };

  async function signIn(
    app: ReturnType<typeof createApp>,
    user: { sub: string; email: string; name: string },
    returnTo = "/files",
  ) {
    nextUser = user;
    const loginRes = await app.request(`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
    expect(loginRes.status).toBe(302);
    const location = new URL(loginRes.headers.get("location") as string);
    expect(location.origin + location.pathname).toBe(`${issuer}/authorize`);
    const state = location.searchParams.get("state") as string;
    const nonce = location.searchParams.get("nonce") as string;
    lastChallenge = location.searchParams.get("code_challenge");
    lastRedirectUri = location.searchParams.get("redirect_uri");
    expect(lastRedirectUri).toBe(redirectUri);

    const code = Buffer.from(nonce, "utf8").toString("base64url");
    const cbRes = await app.request(
      `/api/auth/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe(returnTo);
    const setCookie = cbRes.headers.get("set-cookie") ?? "";
    const cookiePair = setCookie.split(";")[0] as string;
    expect(cookiePair.startsWith("straye_session=")).toBe(true);
    return cookiePair;
  }

  return { oidc, signIn };
}

describe("OIDC auth and shared workspace provisioning", () => {
  it("logs in via OIDC + PKCE, makes first user admin and subsequent users editors, and honors ADMIN_EMAILS", async () => {
    const db = openSqlite(":memory:");
    const blobs = createDiskBlobStore(db, "/tmp/unused");
    const { oidc, signIn } = await createMockOidc();
    const app = createApp({
      db,
      blobs,
      config: { oidc, adminEmails: new Set(["soren@straye.dev"]), defaultWorkspaceName: "Studio" },
    });

    try {
      // First user automatically becomes admin.
      const cookie1 = await signIn(app, { sub: "sub-1", email: "tamsin@straye.dev", name: "Tamsin" });
      const me1 = await app.request("/api/auth/me", { headers: { Cookie: cookie1 } });
      expect(me1.status).toBe(200);
      const body1 = (await me1.json()) as { user: { email: string }; team: { id: string; name: string; role: string } };
      expect(body1.user.email).toBe("tamsin@straye.dev");
      expect(body1.team).toMatchObject({ name: "Studio", role: "admin" });

      // Second user auto-joins the shared workspace as editor.
      const cookie2 = await signIn(app, { sub: "sub-2", email: "maya@straye.dev", name: "Maya" });
      const me2 = await app.request("/api/auth/me", { headers: { Cookie: cookie2 } });
      expect(me2.status).toBe(200);
      const body2 = (await me2.json()) as { team: { id: string; role: string } };
      expect(body2.team.id).toBe(body1.team.id);
      expect(body2.team.role).toBe("editor");

      // User listed in ADMIN_EMAILS gets admin.
      const cookie3 = await signIn(app, { sub: "sub-3", email: "Soren@Straye.dev", name: "Soren" });
      const me3 = await app.request("/api/auth/me", { headers: { Cookie: cookie3 } });
      const body3 = (await me3.json()) as { team: { id: string; role: string } };
      expect(body3.team.id).toBe(body1.team.id);
      expect(body3.team.role).toBe("admin");

      // Each user got their own Scratchpad.
      const scratchpads = db.all<{ owner_id: string }>("SELECT owner_id FROM files WHERE is_scratchpad = 1");
      expect(scratchpads).toHaveLength(3);

      // Logout invalidates the session.
      const logoutRes = await app.request("/api/auth/logout", { method: "POST", headers: { Cookie: cookie2 } });
      expect(logoutRes.status).toBe(200);
      const afterLogout = await app.request("/api/auth/me", { headers: { Cookie: cookie2 } });
      expect(afterLogout.status).toBe(401);
    } finally {
      db.close();
    }
  });

  it("supports dev-login only when devAuth is enabled", async () => {
    const db = openSqlite(":memory:");
    const blobs = createDiskBlobStore(db, "/tmp/unused");
    try {
      const disabledApp = createApp({ db, blobs, config: { devAuth: false } });
      expect((await disabledApp.request("/api/auth/dev-login", { method: "POST" })).status).toBe(404);

      const enabledApp = createApp({ db, blobs, config: { devAuth: true } });
      const res = await enabledApp.request("/api/auth/dev-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "dev@straye.dev", name: "Dev" }),
      });
      expect(res.status).toBe(200);
      const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0] as string;
      const me = await enabledApp.request("/api/auth/me", { headers: { Cookie: cookie } });
      expect(me.status).toBe(200);
    } finally {
      db.close();
    }
  });
});
