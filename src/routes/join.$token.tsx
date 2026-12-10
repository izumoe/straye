import { Button } from "@straye/ui";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AuthFrame, FormError } from "~/components/auth-frame";
import { SignUpNote } from "~/components/sign-up-note";
import { api } from "~/lib/api";
import { authClient } from "~/lib/auth-client";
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
  const session = useQuery(api.auth.me, {});
  const accept = useMutation(api.invites.accept);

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

  if (invite.status !== "valid") {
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

  async function joinSignedIn() {
    setBusy(true);
    setError(null);
    try {
      await accept({ token });
      forgetSession(queryClient);
      await navigate({ to: "/", reloadDocument: true });
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  if (session && session.email.toLowerCase() === email.toLowerCase()) {
    return (
      <AuthFrame
        title={`Join ${invite.teamName}`}
        subtitle={
          invite.inviterName
            ? `${firstName(invite.inviterName)} invited you as ${roleName[role]}. You're signed in, so one click joins.`
            : `You're joining as ${roleName[role]}.`
        }
        narrow
        footer={`Signed in as ${session.email}.`}
      >
        <Button variant="primary" size="lg" className="w-full" disabled={busy} onClick={() => void joinSignedIn()}>
          {busy ? "Joining" : `Join ${invite.teamName}`}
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

  return (
    <AuthFrame
      title={`Join ${invite.teamName}`}
      subtitle={
        invite.inviterName
          ? `${firstName(invite.inviterName)} invited you to ${invite.teamName} as ${roleName[role]}. Sign in as ${email} to accept.`
          : `Sign in as ${email} to join ${invite.teamName}.`
      }
      narrow
      footer={invite.expiresAt ? `Invite expires in ${expiresIn(invite.expiresAt)}.` : undefined}
    >
      <Button
        variant="primary"
        size="lg"
        className="w-full"
        onClick={() => void navigate({ to: "/sign-in", search: { redirect: `/join/${token}` } })}
      >
        Sign in to join
      </Button>
    </AuthFrame>
  );
}
