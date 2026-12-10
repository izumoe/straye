import type { PersistedClient } from "@tanstack/query-persist-client-core";
import { MARKS, markOnce } from "./lib/perf";
import { readPersisted } from "./lib/query-store";
import type { Session } from "./lib/session";
import { readSessionSnapshot } from "./lib/session-snapshot";

markOnce(MARKS.boot);

/** Who was signed in when this browser last read the session, if cached. */
export const bootSession: Session | null = readSessionSnapshot<Session>();

declare global {
  interface Window {
    __strayeCache?: Promise<PersistedClient | undefined>;
  }
}

export const persistedQueries: Promise<PersistedClient | undefined> = bootSession
  ? (window.__strayeCache ?? readPersisted())
  : Promise.resolve(undefined);
