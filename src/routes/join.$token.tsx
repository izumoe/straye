import { Button, Field, Input } from "@straye/ui";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { AuthFrame, FormError } from "~/components/auth-frame";
import { SignUpNote } from "~/components/sign-up-note";
import { api } from "~/lib/api";
import { type AuthConfig, authClient } from "~/lib/auth-client";
import { errorMessage, expiresIn, shortDate } from "~/lib/format";
import { useMutation, useQuery } from "~/lib/live";
import { rpcQueryOptions } from "~/lib/rpc";
import { forgetSession } from "~/lib/session";

const lookup = (token: string) => rpcQueryOptions(api.invites.lookup, { token });

export const Route = createFileRoute("/join/$token")({
  loader: ({ context, params }) => context.queryClient.ensureQueryData(lookup(params.token)),
  head: () => ({ meta: [{ title: "Join | Nollie" }] }),
  component: Join,
});

const roleName = { admin: "an Admin", editor: "an Editor", viewer: "a Viewer", guest: "a Guest" } as const;
const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;

function Join() {
  const { token } = Route.useParams();
  const { data: invite } = useSuspenseQuery(lookup(token));
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const session = useQuery(api.auth.me, {});
  const accept = useMutation(api.invites.accept);

  useEffect(() => {
    let active = true;
    void authClient.getConfig().then((cfg) => {
      if (active) setConfig(cfg);
    });
    return () => {
      active = false;
    };
  }, []);

  if (invite.status === "used") {
    return (
      <AuthFrame
        title="You've already joined"
        subtitle="This invite already made your account. Sign in to open the team's files."
        narrow
        footer={`Invite for ${invite.email}.`}
      >
        <Button variant="primary" size="lg" className="w-full" onClick={() => navigate({ to: "/sign-in" })}>
          Sign in
        </Button>
      </AuthFrame>
    );
  }

  if (invite.status !== "valid" && invite.status !== "reusable") {
    const who = invite.inviterName ? firstName(invite.inviterName) : "an admin";
    return (
      <AuthFrame
        title="This invite has expired"
        subtitle={`Invites last 7 days. Ask ${who} to send you a new one.`}
        narrow
        footer={
          invite.email && invite.sentAt ? `Sent to ${invite.email} on ${shortDate(invite.sentAt)}.` : <SignUpNote />
        }
      >
        <Button variant="secondary" size="lg" className="w-full" onClick={() => navigate({ to: "/sign-in" })}>
          Back to sign in
        </Button>
      </AuthFrame>
    );
  }

  const email = invite.email as string;
  const role = invite.role as keyof typeof roleName;
  const isReusableReturn = invite.status === "reusable";
  const hasSso = Boolean(config?.oidc || config?.externalOidc || config?.devAuth);

  async function joinSignedIn() {
    setBusy(true);
    setError(null);
    try {
      if (isReusableReturn) {
        await authClient.redeemMagicLink(token);
      } else {
        await accept({ token });
      }
      forgetSession(queryClient);
      await navigate({ to: "/", reloadDocument: true });
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  async function submitMagicLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await authClient.redeemMagicLink(token, name.trim() || undefined);
      forgetSession(queryClient);
      await navigate({ to: "/", reloadDocument: true });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not sign in with this link.");
      setBusy(false);
    }
  }

  if (session && session.email.toLowerCase() === email.toLowerCase()) {
    return (
      <AuthFrame
        title={isReusableReturn ? `Open ${invite.teamName}` : `Join ${invite.teamName}`}
        subtitle={
          isReusableReturn
            ? `You're signed in as ${session.email}.`
            : invite.inviterName
              ? `${firstName(invite.inviterName)} invited you as ${roleName[role]}. You're signed in, so one click joins.`
              : `You're joining as ${roleName[role]}.`
        }
        narrow
        footer={`Signed in as ${session.email}.`}
      >
        <Button variant="primary" size="lg" className="w-full" disabled={busy} onClick={() => void joinSignedIn()}>
          {busy ? "Opening..." : isReusableReturn ? `Open ${invite.teamName}` : `Join ${invite.teamName}`}
        </Button>
        {error && <FormError>{error}</FormError>}
      </AuthFrame>
    );
  }

  if (session) {
    return (
      <AuthFrame
        title="This invite is for someone else"
        subtitle={`It was sent to ${email}, and you're signed in as ${session.email}. Sign out to use it.`}
        narrow
        footer={`Signed in as ${session.email}.`}
      >
        <Button
          variant="secondary"
          size="lg"
          className="w-full"
          onClick={() => void authClient.signOut().then(() => forgetSession(queryClient))}
        >
          Sign out
        </Button>
      </AuthFrame>
    );
  }

  const expiryFooter = invite.expiresAt
    ? `Link ${expiresIn(invite.expiresAt)}.`
    : invite.reusable
      ? "No expiration"
      : undefined;

  return (
    <AuthFrame
      title={isReusableReturn ? `Sign in to ${invite.teamName}` : `Join ${invite.teamName}`}
      subtitle={
        isReusableReturn
          ? `Sign in as ${email} to access your shared work in ${invite.teamName}.`
          : invite.inviterName
            ? `${firstName(invite.inviterName)} invited you to ${invite.teamName} as ${roleName[role]}.`
            : `Continue as ${email} to join ${invite.teamName}.`
      }
      narrow
      footer={expiryFooter}
    >
      <form onSubmit={submitMagicLink} className="flex w-full flex-col gap-3">
        {!isReusableReturn && (
          <Field label="Name" htmlFor="magic-name">
            <Input
              id="magic-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="name"
              placeholder={email.split("@")[0] || "Your name"}
            />
          </Field>
        )}
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy}>
          {busy ? "Signing in..." : isReusableReturn ? `Sign in as ${email}` : `Continue as ${email}`}
        </Button>
        {hasSso && (
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="w-full"
            onClick={() => void navigate({ to: "/sign-in", search: { redirect: `/join/${token}` } })}
          >
            Sign in with SSO instead
          </Button>
        )}
        {error && <FormError>{error}</FormError>}
      </form>
    </AuthFrame>
  );
}
