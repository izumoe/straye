import { isCancelledError, type QueryClient, queryOptions } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { forgetPrimedPasses } from "~/editor/room-pass";
import { api, type Session } from "./api";
import { forgetPersistedQueries } from "./query-persist";
import { callRpc, RpcError } from "./rpc";
import { clearSessionSnapshot } from "./session-snapshot";

export type { Session };

async function readSession(): Promise<{ me: Session | null }> {
  try {
    const me = await callRpc(api.auth.me, {});
    return { me };
  } catch (error) {
    if (error instanceof RpcError && (error.status === 401 || error.code === "forbidden")) {
      return { me: null };
    }
    throw error;
  }
}

export const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: readSession,
  staleTime: 5 * 60_000,
  gcTime: Number.POSITIVE_INFINITY,
});

export function seedSession(queryClient: QueryClient, me: Session) {
  queryClient.setQueryData(sessionQuery.queryKey, { me }, { updatedAt: 0 });
}

async function ensureSession(queryClient: QueryClient) {
  try {
    return await queryClient.ensureQueryData({ ...sessionQuery, revalidateIfStale: true });
  } catch (error) {
    if (!isCancelledError(error)) throw error;
    return queryClient.ensureQueryData({ ...sessionQuery, revalidateIfStale: true });
  }
}

export async function loadSession(queryClient: QueryClient): Promise<Session | null> {
  return (await ensureSession(queryClient)).me;
}

export async function requireSession(queryClient: QueryClient, href: string): Promise<Session> {
  const me = await loadSession(queryClient);
  if (!me) throw redirect({ to: "/sign-in", search: { redirect: href } });
  return me;
}

export function forgetSession(queryClient: QueryClient) {
  queryClient.removeQueries({ queryKey: sessionQuery.queryKey });
  forgetPersonalData(queryClient);
}

export function forgetPersonalData(queryClient: QueryClient) {
  void forgetPersistedQueries();
  clearSessionSnapshot();
  queryClient.removeQueries({ queryKey: ["rpc"] });
  forgetPrimedPasses();
}

export async function adoptLiveSession(queryClient: QueryClient) {
  try {
    const me = await callRpc(api.auth.me, {});
    if (!me) return forgetSession(queryClient);
    queryClient.setQueryData(sessionQuery.queryKey, { me });
  } catch {
    forgetSession(queryClient);
  }
}
