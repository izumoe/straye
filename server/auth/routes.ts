import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Db } from "../db/types.ts";
import { finishOidcCallback, type OidcConfig, startOidcLogin } from "./oidc.ts";
import {
  createSession,
  deleteSession,
  getSession,
  provisionOidcUser,
  SESSION_COOKIE,
  SESSION_TTL_MS,
} from "./session.ts";

export interface AuthRoutesOptions {
  db: Db;
  oidc?: OidcConfig;
  adminEmails?: Set<string>;
  defaultWorkspaceName?: string;
  siteUrl?: string;
  devAuth?: boolean;
}

export function readSessionTokenFromHeaders(cookieHeader: string | undefined, authHeader?: string): string | null {
  if (authHeader?.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name === SESSION_COOKIE) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
}

export function createAuthRoutes(options: AuthRoutesOptions): Hono {
  const app = new Hono();
  const secure = options.siteUrl?.startsWith("https://") ?? false;

  app.get("/config", (c) => {
    return c.json({
      oidc: Boolean(options.oidc),
      devAuth: Boolean(options.devAuth),
    });
  });

  app.get("/login", async (c) => {
    if (!options.oidc) {
      return c.json({ ok: false, error: "OIDC is not configured." }, 503);
    }
    const returnTo = c.req.query("returnTo");
    const url = await startOidcLogin(options.db, options.oidc, returnTo);
    return c.redirect(url, 302);
  });

  app.get("/callback", async (c) => {
    if (!options.oidc) {
      return c.json({ ok: false, error: "OIDC is not configured." }, 503);
    }
    const error = c.req.query("error");
    if (error) {
      const desc = c.req.query("error_description") ?? error;
      return c.json({ ok: false, error: desc }, 400);
    }
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      return c.json({ ok: false, error: "Missing OIDC code or state." }, 400);
    }
    try {
      const { claims, returnTo } = await finishOidcCallback(options.db, options.oidc, { code, state });
      const { user } = provisionOidcUser(options.db, claims, {
        adminEmails: options.adminEmails,
        defaultWorkspaceName: options.defaultWorkspaceName,
      });
      const token = createSession(options.db, user.id);
      setCookie(c, SESSION_COOKIE, token, {
        httpOnly: true,
        path: "/",
        sameSite: "Lax",
        secure,
        maxAge: Math.floor(SESSION_TTL_MS / 1000),
      });
      return c.redirect(returnTo, 302);
    } catch (err) {
      return c.json({ ok: false, error: err instanceof Error ? err.message : "OIDC callback failed." }, 401);
    }
  });

  app.post("/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) deleteSession(options.db, token);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  app.get("/me", (c) => {
    const token =
      getCookie(c, SESSION_COOKIE) ??
      readSessionTokenFromHeaders(c.req.header("cookie"), c.req.header("authorization"));
    const session = token ? getSession(options.db, token) : null;
    if (!session) return c.json({ ok: false, error: "Not signed in." }, 401);
    return c.json({
      user: {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        avatarUrl: session.user.avatar_url,
      },
      team: {
        id: session.team.id,
        name: session.team.name,
        kind: session.team.kind,
        role: session.member.role,
      },
    });
  });

  app.post("/dev-login", async (c) => {
    if (!options.devAuth) return c.json({ ok: false, error: "Not found." }, 404);
    const body = (await c.req.json().catch(() => null)) as { email?: string; name?: string } | null;
    const email = body?.email?.trim().toLowerCase();
    if (!email) return c.json({ ok: false, error: "Email is required." }, 400);
    const name = body?.name?.trim() || email.split("@")[0] || "Developer";
    const { user, team, member } = provisionOidcUser(
      options.db,
      { issuer: "dev", subject: email, email, name, avatarUrl: null },
      { adminEmails: options.adminEmails, defaultWorkspaceName: options.defaultWorkspaceName },
    );
    const token = createSession(options.db, user.id);
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      path: "/",
      sameSite: "Lax",
      secure,
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });
    return c.json({
      user: { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatar_url },
      team: { id: team.id, name: team.name, kind: team.kind, role: member.role },
    });
  });

  return app;
}
