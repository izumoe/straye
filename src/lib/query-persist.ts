import { type PersistedClient, type Persister, persistQueryClientSubscribe } from "@tanstack/query-persist-client-core";
import { hydrate, type Query, type QueryClient } from "@tanstack/react-query";
import { del, set } from "idb-keyval";
import { PERSIST_KEY, queryStore, readPersisted } from "./query-store";

// The dashboard's and sidebar's Convex results, kept in IndexedDB so the next load paints them before the socket
// has answered (TanStack Query's persister). lib/live.ts answers with React Query's copy until the live result
// arrives, and ConvexQueryClient subscribes every restored query, so the copy is replaced as soon as Convex sends it.
//
// Only small, list-shaped reads are kept (PERSISTED below), never a file's contents. The copy is stamped with the
// build and the signed-in person (the buster): a new deploy or another account never restores it, and signing out
// deletes it (lib/session.ts forgetPersonalData).

/** Set per build (vite.config.ts), so data shaped for an older build is never shown by a newer one. */
export const BUILD_ID = (import.meta.env.VITE_STRAYE_BUILD as string | undefined) ?? "dev";

/** The Convex queries kept, by function name: what the dashboard, the sidebar and Files read. */
export const PERSISTED = new Set([
  "files:recents",
  "files:inFolder",
  "files:scratchpad",
  "files:archived",
  "favorites:list",
  "folders:all",
  "folders:catalog",
  "folders:projectShortlist",
  "workspaces:mine",
]);

export const PERSIST_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const WRITE_EVERY_MS = 1_000;

export const busterFor = (userId: string) => `${BUILD_ID}:${userId}`;

export function shouldPersist(query: Query): boolean {
  const [kind, mod, fn] = query.queryKey as [unknown, unknown, unknown];
  return (
    kind === "rpc" &&
    typeof mod === "string" &&
    typeof fn === "string" &&
    PERSISTED.has(`${mod}:${fn}`) &&
    query.state.status === "success" &&
    query.state.data !== undefined
  );
}

/** Keeps the persisted queries in memory as long as their copy is good. */
export function keepPersistedQueries(queryClient: QueryClient) {
  for (const name of PERSISTED) {
    const [mod, fn] = name.split(":");
    if (mod && fn) queryClient.setQueryDefaults(["rpc", mod, fn], { gcTime: PERSIST_MAX_AGE_MS });
  }
}

function persister(initial?: Promise<PersistedClient | undefined>): Persister & { cancel(): void } {
  let first = initial;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let latest: PersistedClient | null = null;
  const write = () => {
    timer = null;
    if (!latest) return;
    const client = latest;
    latest = null;
    void set(PERSIST_KEY, client, queryStore()).catch(() => {});
  };
  return {
    persistClient: (client) => {
      latest = client;
      timer ??= setTimeout(write, WRITE_EVERY_MS);
    },
    restoreClient: () => {
      const read = first ?? readPersisted();
      first = undefined;
      return read;
    },
    removeClient: () => del(PERSIST_KEY, queryStore()).catch(() => {}),
    cancel: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      latest = null;
    },
  };
}

/**
 * Moves on whenever the cache stops belonging to the person who started a restore (signed out, or someone else
 * signed in): a restore still reading IndexedDB then lands nowhere.
 */
let generation = 0;

/**
 * Puts the kept copy (read ahead by boot.ts, when given) into the cache, if it is this build's and this person's,
 * and only if nobody signed out or switched account while it was being read.
 */
export async function restoreQueries(
  queryClient: QueryClient,
  userId: string,
  initial?: Promise<PersistedClient | undefined>,
): Promise<void> {
  const started = generation;
  let client: PersistedClient | undefined;
  try {
    client = await persister(initial).restoreClient();
  } catch {
    return;
  }
  if (!client || started !== generation) return;
  if (client.buster !== busterFor(userId) || Date.now() - client.timestamp > PERSIST_MAX_AGE_MS) return;
  hydrate(queryClient, client.clientState);
}

let persisting: { userId: string; stop: () => void } | null = null;

/** Keeps the cache's persisted queries in IndexedDB, for `userId`, from now on. */
export function persistQueries(queryClient: QueryClient, userId: string) {
  if (persisting?.userId === userId) return;
  persisting?.stop();
  const writer = persister();
  const unsubscribe = persistQueryClientSubscribe({
    queryClient,
    persister: writer,
    buster: busterFor(userId),
    dehydrateOptions: { shouldDehydrateQuery: shouldPersist },
  });
  persisting = {
    userId,
    stop: () => {
      unsubscribe();
      writer.cancel();
    },
  };
}

/** Stops keeping the cache and deletes the copy (signed out, or someone else signed in). */
export function forgetPersistedQueries(): Promise<void> {
  // A restore still reading the old copy must not land after this.
  generation += 1;
  persisting?.stop();
  persisting = null;
  try {
    return del(PERSIST_KEY, queryStore()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}
