import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Db } from "../db/types.ts";
import { RpcError } from "../rpc/errors.ts";
import type { EventBus } from "../rpc/events.ts";
import { finishOidcCallback, type OidcConfig, startOidcLogin } from "./oidc.ts";
import {
  AccessDeniedError,
  createSession,
  deleteSession,
  getSession,
  provisionOidcUser,
  redeemMagicLink,
  SESSION_COOKIE,
  SESSION_TTL_MS,
} from "./session.ts";

export interface AuthRoutesOptions {
  db: Db;
  oidc?: OidcConfig;
  externalOidc?: OidcConfig & { label: string };
  autoJoinDomains?: Set<string>;
  adminEmails?: Set<string>;
  defaultWorkspaceName?: string;
  siteUrl?: string;
  devAuth?: boolean;
  events?: EventBus;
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

  const setAuthCookie = (c: Context, userId: string) => {
    const token = createSession(options.db, userId);
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      path: "/",
      sameSite: "Lax",
      secure,
      maxAge: Math.floor(SESSION_TTL_MS / 1000),
    });
  };

  const handleOidcCallback = async (
    c: Context,
    oidcConfig: OidcConfig | undefined,
    provider: "primary" | "external",
    allowAutoJoin: boolean,
  ) => {
    if (!oidcConfig) {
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
      const { claims, returnTo } = await finishOidcCallback(options.db, oidcConfig, { code, state }, provider);
      const { user } = provisionOidcUser(options.db, claims, {
        adminEmails: options.adminEmails,
        defaultWorkspaceName: options.defaultWorkspaceName,
        autoJoinDomains: options.autoJoinDomains,
        allowAutoJoin,
      });
      setAuthCookie(c, user.id);
      return c.redirect(returnTo, 302);
    } catch (err) {
      const status = err instanceof AccessDeniedError ? 403 : 401;
      return c.json({ ok: false, error: err instanceof Error ? err.message : "OIDC callback failed." }, status);
    }
  };

  app.get("/config", (c) => {
    return c.json({
      oidc: Boolean(options.oidc),
      externalOidc: options.externalOidc ? { label: options.externalOidc.label } : null,
      devAuth: Boolean(options.devAuth),
    });
  });

  app.get("/login", async (c) => {
    if (!options.oidc) {
      return c.json({ ok: false, error: "OIDC is not configured." }, 503);
    }
    const returnTo = c.req.query("returnTo");
    const url = await startOidcLogin(options.db, options.oidc, returnTo, "primary");
    return c.redirect(url, 302);
  });

  app.get("/callback", (c) => handleOidcCallback(c, options.oidc, "primary", true));

  app.get("/external/login", async (c) => {
    if (!options.externalOidc) {
      return c.json({ ok: false, error: "External SSO is not configured." }, 503);
    }
    const returnTo = c.req.query("returnTo");
    const url = await startOidcLogin(options.db, options.externalOidc, returnTo, "external");
    return c.redirect(url, 302);
  });

  app.get("/external/callback", (c) => handleOidcCallback(c, options.externalOidc, "external", false));

  app.post("/magic-link", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { token?: string; name?: string } | null;
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (!token) return c.json({ ok: false, error: "Invite token is required." }, 400);
    try {
      const { user, team, member, acceptedNow } = redeemMagicLink(
        options.db,
        token,
        typeof body?.name === "string" ? body.name : undefined,
      );
      setAuthCookie(c, user.id);
      if (acceptedNow) {
        options.events?.emit(team.id, "members", "invites", "workspaces", "guests", "auth");
      }
      return c.json({
        user: { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatar_url },
        team: { id: team.id, name: team.name, kind: team.kind, role: member.role },
      });
    } catch (err) {
      const status =
        err instanceof AccessDeniedError ? 403 : err instanceof RpcError ? (err.status as 400 | 401 | 403 | 404) : 401;
      return c.json({ ok: false, error: err instanceof Error ? err.message : "Invalid invite link." }, status);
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
    try {
      const { user, team, member } = provisionOidcUser(
        options.db,
        { issuer: "dev", subject: email, email, name, avatarUrl: null },
        {
          adminEmails: options.adminEmails,
          defaultWorkspaceName: options.defaultWorkspaceName,
          autoJoinDomains: options.autoJoinDomains,
        },
      );
      setAuthCookie(c, user.id);
      return c.json({
        user: { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatar_url },
        team: { id: team.id, name: team.name, kind: team.kind, role: member.role },
      });
    } catch (err) {
      const status = err instanceof AccessDeniedError ? 403 : 401;
      return c.json({ ok: false, error: err instanceof Error ? err.message : "Sign in failed." }, status);
    }
  });

  return app;
}
