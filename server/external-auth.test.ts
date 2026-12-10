// @vitest-environment node
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import type { OidcConfig } from "./auth/oidc.ts";
import { AccessDeniedError, provisionOidcUser } from "./auth/session.ts";
import { createDiskBlobStore } from "./blobs/disk.ts";
import { newId } from "./db/ids.ts";
import { openSqlite } from "./db/sqlite.ts";

async function rpc<T = unknown>(
  app: ReturnType<typeof createApp>,
  mod: string,
  fn: string,
  args: Record<string, unknown> = {},
  cookie?: string,
): Promise<{ status: number; body: { ok: boolean; data?: T; code?: string; message?: string } }> {
  const res = await app.request(`/api/rpc/${mod}/${fn}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({ args }),
  });
  return { status: res.status, body: (await res.json()) as { ok: boolean; data?: T; code?: string; message?: string } };
}

async function createMockOidcProvider(issuer: string, redirectUri: string) {
  const clientId = "test-client";
  const clientSecret = "test-secret";
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = "key-1";
  publicJwk.use = "sig";
  publicJwk.alg = "RS256";

  let nextUser = { sub: "sub-1", email: "user@example.com", name: "User" };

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
      const code = form.get("code") ?? "";
      const nonce = Buffer.from(code, "base64url").toString("utf8");
      const idToken = await new SignJWT({ email: nextUser.email, name: nextUser.name, nonce })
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

  const config: OidcConfig = { issuer, clientId, clientSecret, redirectUri, fetch: mockFetch };

  async function callback(
    app: ReturnType<typeof createApp>,
    pathPrefix: "/api/auth" | "/api/auth/external",
    user: { sub: string; email: string; name: string },
    returnTo = "/",
  ) {
    nextUser = user;
    const loginRes = await app.request(`${pathPrefix}/login?returnTo=${encodeURIComponent(returnTo)}`);
    expect(loginRes.status).toBe(302);
    const location = new URL(loginRes.headers.get("location") as string);
    const state = location.searchParams.get("state") as string;
    const nonce = location.searchParams.get("nonce") as string;
    const code = Buffer.from(nonce, "utf8").toString("base64url");
    return app.request(`${pathPrefix}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`);
  }

  return { config, callback };
}

function setupAdmin(db: ReturnType<typeof openSqlite>, email = "admin@acme.dev") {
  const admin = provisionOidcUser(db, {
    issuer: "https://idp.acme.dev",
    subject: "sub-admin",
    email,
    name: "Admin",
    avatarUrl: null,
  });
  const now = Date.now();
  const fileId = newId("file");
  db.run(
    "INSERT INTO files (id, team_id, name, created_by, last_edited_at, is_scratchpad, access, created_at) VALUES (?, ?, 'Deck', ?, ?, 0, 'team', ?)",
    [fileId, admin.team.id, admin.user.id, now, now],
  );
  const fileId2 = newId("file");
  db.run(
    "INSERT INTO files (id, team_id, name, created_by, last_edited_at, is_scratchpad, access, created_at) VALUES (?, ?, 'Specs', ?, ?, 0, 'team', ?)",
    [fileId2, admin.team.id, admin.user.id, now, now],
  );
  return { admin, fileId, fileId2 };
}

async function adminCookieFor(db: ReturnType<typeof openSqlite>) {
  const { createSession } = await import("./auth/session.ts");
  const { admin, fileId, fileId2 } = setupAdmin(db);
  const token = createSession(db, admin.user.id);
  return { admin, fileId, fileId2, cookie: `straye_session=${token}` };
}

describe("Reusable magic links and external accounts", () => {
  it("supports reusable 30-day and non-expiring guest magic links, avoids duplicate grants, and revokes cleanly", async () => {
    const db = openSqlite(":memory:");
    const blobs = createDiskBlobStore(db, "/tmp/unused");
    const app = createApp({ db, blobs, config: { siteUrl: "http://localhost:3001" } });

    try {
      const { admin, fileId, fileId2, cookie: adminCookie } = await adminCookieFor(db);

      // 1a. 30-day guest share creates reusable magic link
      const share1 = await rpc<{ email: string; kind: string; link?: string }[]>(
        app,
        "guests",
        "share",
        { fileId, emails: ["agency@studio.test"], expiresInDays: 30 },
        adminCookie,
      );
      expect(share1.body.data?.[0]?.kind).toBe("invited");
      const token1 = share1.body.data?.[0]?.link?.split("/join/")[1] ?? "";
      expect(token1).toBeTruthy();

      const lookup1 = await rpc<{ status: string; expiresAt: number | null; reusable: boolean }>(
        app,
        "invites",
        "lookup",
        { token: token1 },
      );
      expect(lookup1.body.data).toMatchObject({ status: "valid", reusable: true });
      expect(typeof lookup1.body.data?.expiresAt).toBe("number");

      const redeem1 = await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token1, name: "Agency Reviewer" }),
      });
      expect(redeem1.status).toBe(200);
      const guestCookie1 = (redeem1.headers.get("set-cookie") ?? "").split(";")[0] as string;
      expect(guestCookie1.startsWith("straye_session=")).toBe(true);

      // Re-login via the exact same link succeeds and doesn't duplicate grants
      const lookupRepeat = await rpc<{ status: string; reusable: boolean }>(app, "invites", "lookup", {
        token: token1,
      });
      expect(lookupRepeat.body.data).toMatchObject({ status: "reusable", reusable: true });

      const redeemRepeat = await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token1 }),
      });
      expect(redeemRepeat.status).toBe(200);

      const grants = db.all<{ id: string }>("SELECT id FROM grants WHERE team_id = ?", [admin.team.id]);
      expect(grants).toHaveLength(1);

      // Removing the guest immediately invalidates their reusable magic link
      const guestsRes = await rpc<{ memberId: string; email: string }[]>(app, "guests", "list", {}, adminCookie);
      const guestMemberId = guestsRes.body.data?.[0]?.memberId as string;
      await rpc(app, "members", "remove", { memberId: guestMemberId }, adminCookie);

      const lookupAfterRemove = await rpc<{ status: string }>(app, "invites", "lookup", { token: token1 });
      expect(lookupAfterRemove.body.data?.status).toBe("expired");

      const redeemAfterRemove = await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: token1 }),
      });
      expect(redeemAfterRemove.status).toBe(401);

      // 1b. No-expiry share works indefinitely and stays reusable
      const shareNever = await rpc<{ link?: string }[]>(
        app,
        "guests",
        "share",
        { fileId: fileId2, emails: ["friend@partner.test"] },
        adminCookie,
      );
      const neverToken = shareNever.body.data?.[0]?.link?.split("/join/")[1] ?? "";
      const lookupNever = await rpc<{ status: string; expiresAt: number | null; reusable: boolean }>(
        app,
        "invites",
        "lookup",
        { token: neverToken },
      );
      expect(lookupNever.body.data).toMatchObject({ status: "valid", expiresAt: null, reusable: true });

      const redeemNever1 = await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: neverToken, name: "Friend" }),
      });
      expect(redeemNever1.status).toBe(200);

      const redeemNever2 = await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: neverToken }),
      });
      expect(redeemNever2.status).toBe(200);

      // Revoking the invite directly blocks subsequent use
      db.run("UPDATE invites SET revoked_at = ? WHERE team_id = ? AND email = 'friend@partner.test'", [
        Date.now(),
        admin.team.id,
      ]);
      const redeemRevoked = await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: neverToken }),
      });
      expect(redeemRevoked.status).toBe(401);
    } finally {
      db.close();
    }
  });

  it("rejects second redemption of one-time invites", async () => {
    const db = openSqlite(":memory:");
    const blobs = createDiskBlobStore(db, "/tmp/unused");
    const app = createApp({ db, blobs, config: { siteUrl: "http://localhost:3001" } });

    try {
      const { cookie: adminCookie } = await adminCookieFor(db);
      const created = await rpc<{ id: string; link: string }>(
        app,
        "invites",
        "create",
        { email: "teammate@acme.dev", role: "editor", expiresInDays: null, reusable: false },
        adminCookie,
      );
      const token = created.body.data?.link.split("/join/")[1] ?? "";
      expect(token).toBeTruthy();

      const first = await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, name: "Teammate" }),
      });
      expect(first.status).toBe(200);

      const lookupUsed = await rpc<{ status: string }>(app, "invites", "lookup", { token });
      expect(lookupUsed.body.data?.status).toBe("used");

      const second = await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      expect(second.status).toBe(401);
    } finally {
      db.close();
    }
  });

  it("rotates guest magic links via guests.magicLink and revokes the prior link", async () => {
    const db = openSqlite(":memory:");
    const blobs = createDiskBlobStore(db, "/tmp/unused");
    const app = createApp({ db, blobs, config: { siteUrl: "http://localhost:3001" } });

    try {
      const { fileId, cookie: adminCookie } = await adminCookieFor(db);
      const share = await rpc<{ link?: string }[]>(
        app,
        "guests",
        "share",
        { fileId, emails: ["rotate@studio.test"], expiresInDays: 30 },
        adminCookie,
      );
      const firstToken = share.body.data?.[0]?.link?.split("/join/")[1] ?? "";
      await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: firstToken }),
      });

      const guestsRes = await rpc<{ memberId: string }[]>(app, "guests", "list", {}, adminCookie);
      const memberId = guestsRes.body.data?.[0]?.memberId as string;

      const rotated = await rpc<{ link: string; expiresAt: number | null }>(
        app,
        "guests",
        "magicLink",
        { memberId, expiresInDays: null },
        adminCookie,
      );
      expect(rotated.status).toBe(200);
      expect(rotated.body.data?.expiresAt).toBeNull();
      const secondToken = rotated.body.data?.link.split("/join/")[1] ?? "";

      const oldAttempt = await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: firstToken }),
      });
      expect(oldAttempt.status).toBe(401);

      const newAttempt = await app.request("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: secondToken }),
      });
      expect(newAttempt.status).toBe(200);
    } finally {
      db.close();
    }
  });

  it("keeps invited guests as guest (not editor) on OIDC login and enforces AUTO_JOIN_DOMAINS", async () => {
    const db = openSqlite(":memory:");
    const blobs = createDiskBlobStore(db, "/tmp/unused");
    const app = createApp({ db, blobs, config: { siteUrl: "http://localhost:3001" } });

    try {
      const { fileId, cookie: adminCookie } = await adminCookieFor(db);
      const autoJoinDomains = new Set(["acme.dev"]);

      // Matching domain auto-joins as editor
      const employee = provisionOidcUser(
        db,
        { issuer: "https://idp.acme.dev", subject: "sub-emp", email: "emp@acme.dev", name: "Emp", avatarUrl: null },
        { autoJoinDomains },
      );
      expect(employee.member.role).toBe("editor");

      // Uninvited non-matching domain is rejected
      expect(() =>
        provisionOidcUser(
          db,
          {
            issuer: "https://idp.acme.dev",
            subject: "sub-rando",
            email: "rando@other.com",
            name: "Rando",
            avatarUrl: null,
          },
          { autoJoinDomains },
        ),
      ).toThrow(AccessDeniedError);

      // Pending guest invite keeps external user as guest (never promoted to editor)
      await rpc(app, "guests", "share", { fileId, emails: ["consultant@agency.co"], expiresInDays: 30 }, adminCookie);
      const guestOidc = provisionOidcUser(
        db,
        {
          issuer: "https://idp.acme.dev",
          subject: "sub-cons",
          email: "consultant@agency.co",
          name: "Consultant",
          avatarUrl: null,
        },
        { autoJoinDomains },
      );
      expect(guestOidc.member.role).toBe("guest");

      // Subsequent OIDC sign-in keeps existing guest role
      const guestAgain = provisionOidcUser(
        db,
        {
          issuer: "https://idp.acme.dev",
          subject: "sub-cons",
          email: "consultant@agency.co",
          name: "Consultant",
          avatarUrl: null,
        },
        { autoJoinDomains },
      );
      expect(guestAgain.member.role).toBe("guest");
    } finally {
      db.close();
    }
  });

  it("supports EXTERNAL_OIDC_* for invited/existing guests, rejects uninvited external logins, and blocks issuer hijacking", async () => {
    const db = openSqlite(":memory:");
    const blobs = createDiskBlobStore(db, "/tmp/unused");
    const primary = await createMockOidcProvider("https://sso.acme.test", "http://localhost:3001/api/auth/callback");
    const external = await createMockOidcProvider(
      "https://accounts.google.test",
      "http://localhost:3001/api/auth/external/callback",
    );
    const app = createApp({
      db,
      blobs,
      config: {
        siteUrl: "http://localhost:3001",
        oidc: primary.config,
        externalOidc: { ...external.config, label: "Google" },
        autoJoinDomains: new Set(["acme.test"]),
      },
    });

    try {
      const cfgRes = await app.request("/api/auth/config");
      expect(await cfgRes.json()).toEqual({
        oidc: true,
        externalOidc: { label: "Google" },
        devAuth: false,
      });

      // Bootstrap admin via primary OIDC
      const adminCb = await primary.callback(app, "/api/auth", {
        sub: "sub-admin",
        email: "admin@acme.test",
        name: "Admin",
      });
      expect(adminCb.status).toBe(302);
      const adminCookie = (adminCb.headers.get("set-cookie") ?? "").split(";")[0] as string;

      const now = Date.now();
      const fileId = newId("file");
      const teamRow = db.get<{ id: string }>("SELECT id FROM teams WHERE is_default = 1");
      const adminUser = db.get<{ id: string }>("SELECT id FROM users WHERE email = 'admin@acme.test'");
      if (!teamRow || !adminUser) throw new Error("Expected team and admin user");
      db.run(
        "INSERT INTO files (id, team_id, name, created_by, last_edited_at, is_scratchpad, access, created_at) VALUES (?, ?, 'Brand', ?, ?, 0, 'team', ?)",
        [fileId, teamRow.id, adminUser.id, now, now],
      );

      // Uninvited external user gets 403
      const deniedCb = await external.callback(app, "/api/auth/external", {
        sub: "g-uninvited",
        email: "stranger@gmail.com",
        name: "Stranger",
      });
      expect(deniedCb.status).toBe(403);

      // Primary OIDC user cannot be hijacked via external provider with same email
      const hijackCb = await external.callback(app, "/api/auth/external", {
        sub: "g-attacker",
        email: "admin@acme.test",
        name: "Attacker",
      });
      expect(hijackCb.status).toBe(403);

      // Invited external guest succeeds via external OIDC and lands as guest with their grant
      await rpc(app, "guests", "share", { fileId, emails: ["designer@gmail.com"], expiresInDays: 30 }, adminCookie);
      const guestCb = await external.callback(app, "/api/auth/external", {
        sub: "g-designer",
        email: "designer@gmail.com",
        name: "External Designer",
      });
      expect(guestCb.status).toBe(302);
      const guestCookie = (guestCb.headers.get("set-cookie") ?? "").split(";")[0] as string;
      const meRes = await app.request("/api/auth/me", { headers: { Cookie: guestCookie } });
      expect(meRes.status).toBe(200);
      expect((await meRes.json()) as { team: { role: string } }).toMatchObject({
        team: { role: "guest" },
      });
    } finally {
      db.close();
    }
  });
});
