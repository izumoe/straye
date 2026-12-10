import { useQueryClient, useQuery as useTanStackQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useMemo } from "react";
import { callRpc, type RpcRef, rpcQueryOptions } from "./rpc";

/**
 * Whether live queries may run as the signed-in person yet. Set inside <SignedIn>;
 * true everywhere else so public routes read freely.
 */
export const LiveReady = createContext(true);

export function useLiveReady(): boolean {
  return useContext(LiveReady);
}

const RELATED_TOPICS: Record<string, string[]> = {
  files: ["files", "folders", "favorites", "docOpsData"],
  folders: ["folders", "files", "favorites"],
  favorites: ["favorites", "files"],
  guests: ["guests", "files", "invites"],
  invites: ["invites", "members", "guests", "workspaces"],
  members: ["members", "workspaces", "auth"],
  teams: ["teams", "workspaces", "auth"],
  workspaces: ["workspaces", "auth", "files", "folders", "favorites"],
  onboarding: ["onboarding", "workspaces", "invites", "members", "auth"],
  organisations: ["organisations", "teams", "workspaces", "members", "auth"],
  transfers: ["transfers", "files", "folders", "organisations"],
};

const SESSION_MODULES = new Set(["auth", "teams", "workspaces", "members", "invites", "onboarding", "organisations"]);

export function useQuery<Args, Result>(ref: RpcRef<Args, Result>, args?: Args | "skip"): Result | undefined {
  const ready = useContext(LiveReady);
  const skipped = args === "skip";
  const resolvedArgs = skipped ? undefined : args;
  const { data } = useTanStackQuery({
    ...rpcQueryOptions(ref, resolvedArgs),
    enabled: ready && !skipped,
  });
  return skipped ? undefined : data;
}

export type RpcMutationFn<Args, Result> = ((args?: Args) => Promise<Result>) & {
  withOptimisticUpdate: (updater: unknown) => RpcMutationFn<Args, Result>;
};

export function useMutation<Args, Result>(ref: RpcRef<Args, Result>): RpcMutationFn<Args, Result> {
  const queryClient = useQueryClient();
  const run = useCallback(
    async (args?: Args) => {
      const result = await callRpc(ref, args);
      const topics = RELATED_TOPICS[ref.module] ?? [ref.module];
      for (const topic of topics) {
        void queryClient.invalidateQueries({ queryKey: ["rpc", topic] });
      }
      if (SESSION_MODULES.has(ref.module)) {
        void queryClient.invalidateQueries({ queryKey: ["session"] });
      }
      return result;
    },
    [queryClient, ref],
  );

  return useMemo(() => {
    const fn = run as RpcMutationFn<Args, Result>;
    fn.withOptimisticUpdate = () => fn;
    return fn;
  }, [run]);
}

export function useAction<Args, Result>(ref: RpcRef<Args, Result>): (args?: Args) => Promise<Result> {
  return useMutation(ref);
}

export function useConvex() {
  return useMemo(
    () => ({
      query: callRpc,
      mutation: callRpc,
      action: callRpc,
    }),
    [],
  );
}

export function usePaginatedQuery<Args extends Record<string, unknown>, Item = unknown>(
  ref: RpcRef<Args, { page?: Item[]; isDone?: boolean } | Item[]>,
  args: Args | "skip",
  options: { initialNumItems: number },
) {
  const skipped = args === "skip";
  const data = useQuery(
    ref,
    skipped ? "skip" : ({ ...args, paginationOpts: { numItems: options.initialNumItems, cursor: null } } as Args),
  );
  const results = Array.isArray(data) ? data : (data?.page ?? []);
  return {
    results,
    status: data === undefined && !skipped ? ("LoadingFirstPage" as const) : ("Exhausted" as const),
    loadMore: (_numItems?: number) => {},
  };
}
