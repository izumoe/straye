import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { api, type Session } from "~/lib/api";
import { authClient } from "~/lib/auth-client";
import { LiveReady, useMutation, useQuery } from "~/lib/live";
import { forgetSession } from "~/lib/session";
import { SignedOutBoundary } from "./error-boundary";

export type Me = Session & { team: NonNullable<Session["team"]> };

const MeContext = createContext<Me | null>(null);

const SEEN_BEAT_MS = 2 * 60_000;

export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe() needs <SignedIn> above it.");
  return me;
}

export const canEdit = (me: Me) => me.team.role === "admin" || me.team.role === "editor";
export const isAdmin = (me: Me) => me.team.role === "admin";
export const isGuest = (me: Me) => me.team.role === "guest";

const SignOutContext = createContext<(() => Promise<void>) | null>(null);

export function useSignOut(): () => Promise<void> {
  const signOut = useContext(SignOutContext);
  if (!signOut) throw new Error("useSignOut() needs <SignedIn> above it.");
  return signOut;
}

export function SignedIn({ me, fallback, children }: { me: Me; fallback: ReactNode; children: ReactNode }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const live = useQuery(api.auth.me, {});
  const current = useMemo<Me>(() => (live?.team ? { ...me, ...live, team: live.team } : me), [me, live]);

  const signOut = async () => {
    flushSync(() => setLeaving(true));
    await authClient.signOut();
    forgetSession(queryClient);
    await navigate({ to: "/sign-in" });
  };

  const leave = () => {
    forgetSession(queryClient);
    void navigate({ to: "/sign-in" });
  };

  const seen = useMutation(api.members.seen);
  const paused = current.team.paused;
  useEffect(() => {
    if (leaving || paused) return;
    const beat = () => {
      if (document.visibilityState === "visible") void seen({}).catch(() => {});
    };
    beat();
    const timer = setInterval(beat, SEEN_BEAT_MS);
    document.addEventListener("visibilitychange", beat);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", beat);
    };
  }, [leaving, paused, seen]);

  useEffect(() => {
    if (live !== null) return;
    forgetSession(queryClient);
    void navigate({ to: "/sign-in" });
  }, [live, navigate, queryClient]);

  const signedOut = leaving || live === null;
  return (
    <MeContext.Provider value={current}>
      <SignOutContext.Provider value={signOut}>
        <SignedOutBoundary onSignedOut={leave} fallback={fallback}>
          <LiveReady.Provider value={!signedOut}>{signedOut ? fallback : children}</LiveReady.Provider>
        </SignedOutBoundary>
      </SignOutContext.Provider>
    </MeContext.Provider>
  );
}
