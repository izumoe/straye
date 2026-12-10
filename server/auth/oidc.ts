import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import type { Db } from "../db/types.ts";

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes?: string;
  fetch?: typeof globalThis.fetch;
}

export interface OidcMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
}

export interface OidcClaims {
  issuer: string;
  subject: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

type OidcStateRow = {
  state: string;
  code_verifier: string;
  nonce: string;
  return_to: string;
  provider: string;
  expires_at: number;
};

const STATE_TTL_MS = 10 * 60 * 1000;
const metadataCache = new WeakMap<typeof globalThis.fetch, Map<string, OidcMetadata>>();
const jwksCache = new WeakMap<typeof globalThis.fetch, Map<string, ReturnType<typeof createRemoteJWKSet>>>();

function getCache<T>(
  root: WeakMap<typeof globalThis.fetch, Map<string, T>>,
  fn: typeof globalThis.fetch,
): Map<string, T> {
  let map = root.get(fn);
  if (!map) {
    map = new Map<string, T>();
    root.set(fn, map);
  }
  return map;
}

export function sanitizeReturnTo(raw: string | undefined): string {
  if (!raw?.startsWith("/") || raw.startsWith("//")) return "/";
  return raw;
}

export async function discoverOidc(
  issuer: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<OidcMetadata> {
  const normalized = issuer.replace(/\/+$/, "");
  const cache = getCache(metadataCache, fetchFn);
  const cached = cache.get(normalized);
  if (cached) return cached;

  const res = await fetchFn(`${normalized}/.well-known/openid-configuration`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`OIDC discovery failed (${res.status}) for ${normalized}`);
  const doc = (await res.json()) as Partial<OidcMetadata>;
  if (!doc.issuer || !doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
    throw new Error(`OIDC discovery document at ${normalized} is missing required endpoints`);
  }
  const meta: OidcMetadata = {
    issuer: doc.issuer,
    authorization_endpoint: doc.authorization_endpoint,
    token_endpoint: doc.token_endpoint,
    jwks_uri: doc.jwks_uri,
    ...(doc.userinfo_endpoint ? { userinfo_endpoint: doc.userinfo_endpoint } : {}),
  };
  cache.set(normalized, meta);
  return meta;
}

function getJwks(jwksUri: string, fetchFn: typeof globalThis.fetch) {
  const cache = getCache(jwksCache, fetchFn);
  let resolver = cache.get(jwksUri);
  if (!resolver) {
    resolver = createRemoteJWKSet(new URL(jwksUri), {
      [customFetch]: (url, options) => fetchFn(url, options),
    });
    cache.set(jwksUri, resolver);
  }
  return resolver;
}

export async function startOidcLogin(
  db: Db,
  config: OidcConfig,
  returnTo?: string,
  provider = "primary",
): Promise<string> {
  const fetchFn = config.fetch ?? globalThis.fetch;
  const meta = await discoverOidc(config.issuer, fetchFn);
  const now = Date.now();
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(24).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  const safeReturn = sanitizeReturnTo(returnTo);

  db.run("DELETE FROM oidc_states WHERE expires_at < ?", [now]);
  db.run(
    "INSERT INTO oidc_states (state, code_verifier, nonce, return_to, provider, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
    [state, codeVerifier, nonce, safeReturn, provider, now + STATE_TTL_MS],
  );

  const authUrl = new URL(meta.authorization_endpoint);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", config.clientId);
  authUrl.searchParams.set("redirect_uri", config.redirectUri);
  authUrl.searchParams.set("scope", config.scopes ?? "openid profile email");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("nonce", nonce);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  return authUrl.toString();
}

export async function finishOidcCallback(
  db: Db,
  config: OidcConfig,
  params: { code: string; state: string },
  expectedProvider = "primary",
): Promise<{ claims: OidcClaims; returnTo: string }> {
  const now = Date.now();
  const row = db.transaction(() => {
    const found = db.get<OidcStateRow>(
      "SELECT state, code_verifier, nonce, return_to, provider, expires_at FROM oidc_states WHERE state = ?",
      [params.state],
    );
    if (found) db.run("DELETE FROM oidc_states WHERE state = ?", [params.state]);
    return found;
  });
  if (!row || row.expires_at < now || row.provider !== expectedProvider) {
    throw new Error("Invalid or expired OIDC state.");
  }

  const fetchFn = config.fetch ?? globalThis.fetch;
  const meta = await discoverOidc(config.issuer, fetchFn);

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: config.redirectUri,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code_verifier: row.code_verifier,
  });

  const tokenRes = await fetchFn(meta.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: body.toString(),
  });
  if (!tokenRes.ok) {
    throw new Error(`OIDC token exchange failed (${tokenRes.status}).`);
  }
  const tokenJson = (await tokenRes.json()) as { id_token?: string; access_token?: string };
  if (!tokenJson.id_token) {
    throw new Error("OIDC token response did not include an id_token.");
  }

  const jwks = getJwks(meta.jwks_uri, fetchFn);
  const { payload } = await jwtVerify(tokenJson.id_token, jwks, {
    issuer: meta.issuer,
    audience: config.clientId,
  });
  if (payload.nonce !== row.nonce) {
    throw new Error("OIDC id_token nonce mismatch.");
  }
  const subject = typeof payload.sub === "string" ? payload.sub : "";
  if (!subject) throw new Error("OIDC id_token missing sub claim.");

  let email = typeof payload.email === "string" ? payload.email : "";
  let name = typeof payload.name === "string" ? payload.name : "";
  let picture = typeof payload.picture === "string" ? payload.picture : null;

  if (!email && meta.userinfo_endpoint && tokenJson.access_token) {
    const userRes = await fetchFn(meta.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${tokenJson.access_token}`, Accept: "application/json" },
    });
    if (userRes.ok) {
      const info = (await userRes.json()) as Record<string, unknown>;
      if (typeof info.email === "string") email = info.email;
      if (!name && typeof info.name === "string") name = info.name;
      if (!picture && typeof info.picture === "string") picture = info.picture;
    }
  }

  if (!email) throw new Error("OIDC account has no email claim.");
  const normalizedEmail = email.trim().toLowerCase();
  const displayName =
    name.trim() ||
    (typeof payload.preferred_username === "string" && payload.preferred_username.trim()) ||
    normalizedEmail.split("@")[0] ||
    "User";

  return {
    claims: {
      issuer: meta.issuer,
      subject,
      email: normalizedEmail,
      name: displayName,
      avatarUrl: picture,
    },
    returnTo: row.return_to,
  };
}
