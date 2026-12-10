import type { QueryClient } from "@tanstack/react-query";
import { type RpcRef, rpcQueryOptions } from "./rpc";
import type { Session } from "./session";

export function prefetchLive<Args, Result>(queryClient: QueryClient, query: RpcRef<Args, Result>, args: Args): void {
  void queryClient.prefetchQuery(rpcQueryOptions(query, args));
}

export function readsTeamFiles(me: Session | undefined) {
  return !!me?.team && me.team.role !== "guest" && !me.team.paused;
}
