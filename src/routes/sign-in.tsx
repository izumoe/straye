import { Button, Field, Input } from "@straye/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { AuthFrame, FormError, OrDivider } from "~/components/auth-frame";
import { SignUpNote } from "~/components/sign-up-note";
import { type AuthConfig, authClient } from "~/lib/auth-client";
import { forgetSession, loadSession } from "~/lib/session";

type Search = { redirect?: string };

export const Route = createFileRoute("/sign-in")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    redirect: typeof search.redirect === "string" && search.redirect.startsWith("/") ? search.redirect : undefined,
  }),
  beforeLoad: async ({ context }) => {
    const me = await loadSession(context.queryClient);
    if (me) throw redirect({ to: "/" });
  },
  head: () => ({ meta: [{ title: "Sign in | Nollie" }] }),
  component: SignIn,
});

function SignIn() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { redirect: next } = Route.useSearch();
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void authClient.getConfig().then((cfg) => {
      if (active) setConfig(cfg);
    });
    return () => {
      active = false;
    };
  }, []);

  async function submitDevLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const name = String(form.get("name") ?? "").trim();
    if (!email) return;
    setBusy(true);
    setError(null);
    try {
      await authClient.devLogin(email, name || undefined);
      forgetSession(queryClient);
      await navigate({ href: next ?? "/" });
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "Sign in failed.");
    }
  }

  return (
    <AuthFrame title="Sign in to Nollie" subtitle="Access your team workspace." footer={<SignUpNote />}>
      <div className="flex w-full flex-col gap-4">
        {config === null ? (
          <p className="text-center text-[13px] text-text-2">Checking sign-in methods...</p>
        ) : (
          <>
            {config.oidc && (
              <Button
                variant="primary"
                size="lg"
                className="w-full"
                onClick={() => authClient.startOidcLogin(next ?? "/")}
              >
                Continue with SSO
              </Button>
            )}
            {config.externalOidc && (
              <Button
                variant={config.oidc ? "secondary" : "primary"}
                size="lg"
                className="w-full"
                onClick={() => authClient.startExternalOidcLogin(next ?? "/")}
              >
                Continue with {config.externalOidc.label}
              </Button>
            )}
            {(config.oidc || config.externalOidc) && config.devAuth && <OrDivider />}
            {config.devAuth && (
              <form method="post" onSubmit={submitDevLogin} className="flex w-full flex-col gap-4">
                <Field label="Email" htmlFor="dev-email">
                  <Input
                    id="dev-email"
                    name="email"
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="you@example.com"
                  />
                </Field>
                <Field label="Name" htmlFor="dev-name">
                  <Input id="dev-name" name="name" type="text" autoComplete="name" placeholder="Your name (optional)" />
                </Field>
                <Button
                  type="submit"
                  variant={config.oidc || config.externalOidc ? "secondary" : "primary"}
                  size="lg"
                  disabled={busy}
                >
                  {busy ? "Signing in..." : "Dev sign in"}
                </Button>
                {error && <FormError>{error}</FormError>}
              </form>
            )}
            {!config.oidc && !config.externalOidc && !config.devAuth && (
              <FormError>
                No authentication provider is configured. Set OIDC_* environment variables or DEV_AUTH=1 on the server.
              </FormError>
            )}
          </>
        )}
      </div>
    </AuthFrame>
  );
}
