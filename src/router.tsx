import { QueryClient, QueryClientProvider, useQuery as useTanStackQuery } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { Fragment, type ReactNode, useEffect } from "react";
import { NotFound } from "~/components/not-found";
import { PendingBar } from "~/components/pending-bar";
import { RouteError } from "~/components/route-error";
import { keepPersistedQueries, persistQueries } from "~/lib/query-persist";
import { connectEventStream } from "~/lib/rpc";
import { type Session, seedSession, sessionQuery } from "~/lib/session";
import { writeSessionSnapshot } from "~/lib/session-snapshot";
import { routeTree } from "./routeTree.gen";

export type Boot = {
  session: Session | null;
};

function AppWrap({ queryClient, children }: { queryClient: QueryClient; children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <EventStreamBridge queryClient={queryClient}>{children}</EventStreamBridge>
    </QueryClientProvider>
  );
}

export function createAppRouter(boot: Boot) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 10 * 60_000,
      },
    },
  });
  keepPersistedQueries(queryClient);
  if (boot.session) seedSession(queryClient, boot.session);

  const router = createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: "intent",
    scrollRestoration: true,
    defaultNotFoundComponent: NotFound,
    defaultErrorComponent: RouteError,
    defaultPendingComponent: PendingBar,
    defaultPendingMs: 150,
    defaultPendingMinMs: 200,
    // biome-ignore lint/correctness/noComponentHookFactories: TanStack Router's Wrap binds the per-router QueryClient
    Wrap: (props: { children: ReactNode }) => <AppWrap queryClient={queryClient}>{props.children}</AppWrap>,
  });
  followSession(queryClient, router);
  return router;
}

function EventStreamSubscription({ queryClient }: { queryClient: QueryClient }) {
  useEffect(() => connectEventStream(queryClient), [queryClient]);
  return null;
}

function EventStreamBridge({ queryClient, children }: { queryClient: QueryClient; children: ReactNode }) {
  const { data } = useTanStackQuery(sessionQuery);
  const userId = data?.me?.userId ?? null;
  const teamId = data?.me?.team?.id ?? null;

  return (
    <Fragment key={userId ?? "signed-out"}>
      {userId && <EventStreamSubscription key={`${userId}:${teamId ?? ""}`} queryClient={queryClient} />}
      {children}
    </Fragment>
  );
}

const sessionHash = JSON.stringify(sessionQuery.queryKey);

function followSession(queryClient: QueryClient, router: { invalidate(): Promise<unknown> }) {
  let last: Session | null | undefined;
  const follow = () => {
    const data = queryClient.getQueryData(sessionQuery.queryKey);
    if (!data) return;
    const me = data.me;
    if (me === last) return;
    const before = last;
    last = me;
    writeSessionSnapshot(me);
    if (me?.team) persistQueries(queryClient, `${me.userId}:${me.team.id}`);
    if (before !== undefined && (before?.userId !== me?.userId || before?.team?.id !== me?.team?.id)) {
      void router.invalidate();
    }
  };
  follow();
  queryClient.getQueryCache().subscribe((event) => {
    if (event.query.queryHash === sessionHash) follow();
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
