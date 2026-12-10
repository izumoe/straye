import { Button, cn } from "@straye/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AuthFrame } from "~/components/auth-frame";
import { Skeleton } from "~/components/empty-state";
import { ScreenErrorBoundary } from "~/components/error-boundary";
import { FileActionsProvider } from "~/components/files/file-actions";
import { GuestHome } from "~/components/guest-home";
import { MobileBar } from "~/components/mobile-bar";
import { Sidebar } from "~/components/sidebar";
import { isGuest, type Me, SignedIn, useMe, useSignOut } from "~/components/signed-in";
import { useSwitchWorkspace, useWorkspaceSwitching } from "~/components/workspace-switcher";
import { api, type Id } from "~/lib/api";
import { authClient } from "~/lib/auth-client";
import { errorMessage } from "~/lib/format";
import { useLiveReady, useMutation, useQuery } from "~/lib/live";
import { prefetchLive, readsTeamFiles } from "~/lib/prefetch";
import { forgetSession, requireSession } from "~/lib/session";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => ({
    me: await requireSession(context.queryClient, location.href),
  }),
  // The sidebar's own reads, beside the page's, started with the route instead of when the sidebar mounts
  // (lib/prefetch.ts). Once they are live, this does nothing.
  loader: ({ context, location }) => {
    if (!readsTeamFiles(context.me)) return;
    const activeId = location.pathname.startsWith("/files/") ? location.pathname.split("/")[2] : undefined;
    prefetchLive(context.queryClient, api.files.scratchpad, {});
    prefetchLive(context.queryClient, api.favorites.list, {});
    prefetchLive(context.queryClient, api.workspaces.mine, {});
    prefetchLive(
      context.queryClient,
      api.folders.projectShortlist,
      activeId ? { search: "", activeId } : { search: "" },
    );
  },
  component: AppLayout,
});

function AppLayout() {
  const { me } = Route.useRouteContext();
  if (!me.team) return <NoTeam email={me.email} />;
  return (
    <SignedIn me={me as Me} fallback={<ShellSkeleton />}>
      <ShellOrPaused />
    </SignedIn>
  );
}

/**
 * The live session decides: a workspace paused while someone is in it swaps the dashboard for the paused screen,
 * and a guest gets their own page of what was shared with them instead of the team's dashboard.
 */
function ShellOrPaused() {
  const me = useMe();
  if (me.team.paused) return <Paused />;
  if (isGuest(me)) return <GuestHome />;
  return <Shell />;
}

function Shell() {
  const { pathname } = useLocation();
  const touch = useMutation(api.members.touch);
  const switching = useWorkspaceSwitching();
  const ready = useLiveReady();

  // "Last seen" for the Members table, and a Scratchpad for anyone who somehow has none.
  useEffect(() => {
    if (ready) void touch({}).catch(() => {});
  }, [ready, touch]);

  return (
    <FileActionsProvider>
      <div className="flex min-h-dvh bg-page text-text">
        <Sidebar />
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col transition-opacity duration-150",
            switching && "pointer-events-none opacity-50",
          )}
          aria-busy={switching || undefined}
        >
          <MobileBar />
          <ScreenErrorBoundary resetKey={pathname}>
            <Outlet />
          </ScreenErrorBoundary>
        </div>
      </div>
    </FileActionsProvider>
  );
}

const SKELETON_CARDS = ["a", "b", "c", "d"];

function ShellSkeleton() {
  return (
    <div className="flex min-h-dvh bg-page" role="status" aria-busy aria-label="Loading">
      <div className="h-dvh w-[248px] shrink-0 bg-inset shadow-[inset_-1px_0_0_var(--color-border)] max-md:hidden" />
      <div className="flex flex-1 flex-col gap-7 px-12 py-9 max-md:px-4">
        <Skeleton className="h-8 w-40" />
        <div className="grid grid-cols-[repeat(auto-fill,minmax(236px,1fr))] gap-5">
          {SKELETON_CARDS.map((key) => (
            <Skeleton key={key} className="h-[218px] rounded-[18px]" />
          ))}
        </div>
      </div>
    </div>
  );
}

/** How long "Send it again" waits between sends. */
function NoTeam({ email }: { email: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const pending = useQuery(api.onboarding.pendingForMe, {});
  const accept = useMutation(api.onboarding.acceptPending);
  const [error, setError] = useState<string | null>(null);

  async function signOut() {
    await authClient.signOut();
    forgetSession(queryClient);
    await navigate({ to: "/sign-in" });
  }

  async function join(inviteId: Id<"invites">) {
    setError(null);
    try {
      await accept({ inviteId });
      forgetSession(queryClient);
      await navigate({ to: "/", reloadDocument: true });
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  if (pending && pending.length > 0) {
    const one = pending.length === 1 ? pending[0] : null;
    return (
      <AuthFrame
        title={one ? `Join ${one.teamName}` : "You've been invited"}
        subtitle={
          one
            ? `${one.inviterName ?? "An admin"} invited you to ${one.teamName}. Join to open its files.`
            : "Pick a workspace to join. The others stay here until you join them too."
        }
        narrow
        footer={`Signed in as ${email}.`}
      >
        <div className="flex w-full flex-col gap-2.5">
          {pending.map((invite) => (
            <Button
              key={invite.inviteId}
              variant="primary"
              size="lg"
              className="w-full"
              onClick={() => void join(invite.inviteId)}
            >
              Join {invite.teamName}
            </Button>
          ))}
        </div>
        {error && <p className="text-[13px] leading-[18px] text-danger-text">{error}</p>}
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title="You're not on a workspace"
      subtitle="This account isn't part of a Nollie workspace any more. Ask an admin to invite you again."
      narrow
      footer={`Signed in as ${email}.`}
    >
      <Button variant="secondary" size="lg" className="w-full" onClick={signOut}>
        Sign out
      </Button>
    </AuthFrame>
  );
}

/**
 * The workspace is paused by Straye (or waiting to be deleted). Its files and sites are untouched; its people wait.
 * Anyone also on another workspace can switch to it from here.
 */
function Paused() {
  const me = useMe();
  const mine = useQuery(api.workspaces.mine, {});
  const switchTo = useSwitchWorkspace();
  const signOut = useSignOut();
  const others = mine?.workspaces.filter((workspace) => !workspace.current && !workspace.paused) ?? [];
  return (
    <AuthFrame
      title={`${me.team.name} is paused`}
      subtitle="The team that manages this workspace has paused it. Its files are safe and nothing has been changed. Ask them to bring it back."
      narrow
      footer={`Signed in as ${me.email}.`}
    >
      <div className="flex w-full flex-col gap-2.5">
        {others.map((workspace) => (
          <Button
            key={workspace.teamId}
            variant="primary"
            size="lg"
            className="w-full"
            onClick={() => void switchTo(workspace.teamId)}
          >
            Open {workspace.name}
          </Button>
        ))}
        <Button variant="secondary" size="lg" className="w-full" onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    </AuthFrame>
  );
}
