export interface AuthConfig {
  oidc: boolean;
  externalOidc?: { label: string } | null;
  devAuth: boolean;
}

export async function getAuthConfig(): Promise<AuthConfig> {
  const res = await fetch("/api/auth/config", { credentials: "include" });
  if (!res.ok) return { oidc: false, externalOidc: null, devAuth: false };
  return (await res.json()) as AuthConfig;
}

export function startOidcLogin(returnTo = "/"): void {
  const query = new URLSearchParams({ returnTo });
  window.location.assign(`/api/auth/login?${query}`);
}

export function startExternalOidcLogin(returnTo = "/"): void {
  const query = new URLSearchParams({ returnTo });
  window.location.assign(`/api/auth/external/login?${query}`);
}

export async function redeemMagicLink(token: string, name?: string): Promise<void> {
  const res = await fetch("/api/auth/magic-link", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, ...(name ? { name } : {}) }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Sign in failed (${res.status}).`);
  }
}

export async function devLogin(email: string, name?: string): Promise<void> {
  const res = await fetch("/api/auth/dev-login", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, ...(name ? { name } : {}) }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Sign in failed (${res.status}).`);
  }
}

export async function signOut(): Promise<void> {
  await fetch("/api/auth/logout", {
    method: "POST",
    credentials: "include",
  });
}

export const authClient = {
  getConfig: getAuthConfig,
  startOidcLogin,
  startExternalOidcLogin,
  redeemMagicLink,
  devLogin,
  signOut,
};
