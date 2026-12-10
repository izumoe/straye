import { buttonClass } from "@straye/ui";
import { type ErrorComponentProps, Link, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { isTransient } from "~/lib/transient";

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
    <div className="flex flex-col items-center justify-center min-h-screen gap-4">
      <h1 className="text-3xl">Hoppla, da haben wir den Salat!</h1>
      <p>
        {transient
          ? "You got disconnected somehow. Trying again in a few seconds."
          : "This page didn't load. Try again, or go back to your files."}
      </p>
      <div className="flex w-full flex-col gap-2 max-w-md">
        <button type="button" onClick={retry} className={buttonClass({ variant: "primary", size: "lg" })}>
          Try again
        </button>
        <Link to="/" className={buttonClass({ variant: "secondary", size: "lg", className: "w-full" })}>
          Go to Recents
        </Link>
      </div>

      {error instanceof Error && !transient && (
        <div className="max-w-md w-full text-center flex flex-col gap-2">
          <p>Here is some information that may (or may not) help:</p>
          <div className="text-left max-w-md text-sm text-text-2 font-mono bg-canvas-dot p-4 rounded-lg">
            {error.message ?? JSON.stringify(error, null, 2)}
          </div>
        </div>
      )}
    </div>
  );
}
