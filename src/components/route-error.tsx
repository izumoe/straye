import { buttonClass } from "@straye/ui";
import { type ErrorComponentProps, Link, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { isTransient } from "~/lib/transient";
import { AuthFrame } from "./auth-frame";

const RETRY_MS = 4_000;

/**
 * Router-wide fallback when a page fails to load. A loader that meets the backend mid restart (Convex answers
 * "Service temporarily unavailable") would otherwise leave TanStack's bare developer error with raw JSON; this says
 * what happened, retries a passing outage by itself, and offers a way back.
 */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const transient = isTransient(error);
  const retry = () => {
    reset();
    void router.invalidate();
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: retry is rebuilt every render; the timer only needs the error.
  useEffect(() => {
    if (!transient) return;
    const timer = setTimeout(retry, RETRY_MS);
    return () => clearTimeout(timer);
  }, [transient, error]);

  return (
    <AuthFrame
      title={transient ? "Reconnecting" : "Something went wrong"}
      subtitle={
        transient
          ? "Nollie can't reach its server for a moment. Trying again in a few seconds."
          : "This page didn't load. Try again, or go back to your files."
      }
      footer={error instanceof Error && !transient ? error.message.slice(0, 200) : undefined}
    >
      <div className="flex w-full flex-col gap-2">
        <button type="button" onClick={retry} className={buttonClass({ variant: "primary", size: "lg" })}>
          Try again
        </button>
        <Link to="/" className={buttonClass({ variant: "secondary", size: "lg", className: "w-full" })}>
          Go to Recents
        </Link>
      </div>
    </AuthFrame>
  );
}
