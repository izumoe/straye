import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { readSessionTokenFromHeaders } from "../auth/routes.ts";
import { getSession, SESSION_COOKIE } from "../auth/session.ts";
import type { Db } from "../db/types.ts";

type Listener = (topics: string[]) => void;

/**
 * In-process pub/sub keyed by `teamId` for pushing cache invalidation events
 * to connected browser tabs over SSE.
 */
export class EventBus {
  private readonly listeners = new Map<string, Set<Listener>>();

  subscribe(teamId: string, listener: Listener): () => void {
    let set = this.listeners.get(teamId);
    if (!set) {
      set = new Set();
      this.listeners.set(teamId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(teamId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(teamId);
    };
  }

  emit(teamId: string, ...topics: string[]): void {
    if (!topics.length) return;
    const set = this.listeners.get(teamId);
    if (!set) return;
    const unique = Array.from(new Set(topics));
    for (const listener of [...set]) {
      try {
        listener(unique);
      } catch {
        // Ignore broken stream listeners; cleanup runs on abort.
      }
    }
  }
}

export function createEventsRoute(db: Db, events: EventBus): Hono {
  const app = new Hono();

  app.get("/", (c) => {
    const token =
      getCookie(c, SESSION_COOKIE) ??
      readSessionTokenFromHeaders(c.req.header("cookie"), c.req.header("authorization"));
    const session = token ? getSession(db, token) : null;
    if (!session) return c.json({ ok: false, error: "Not signed in." }, 401);

    const encoder = new TextEncoder();
    const teamId = session.team.id;
    let cleanup = () => {};

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const send = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            cleanup();
          }
        };

        const unsubscribe = events.subscribe(teamId, (topics) => {
          send(`event: invalidate\ndata: ${JSON.stringify({ topics })}\n\n`);
        });

        const heartbeat = setInterval(() => {
          send(": ping\n\n");
        }, 25_000);

        cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          unsubscribe();
          try {
            controller.close();
          } catch {
            // Already closed.
          }
        };

        c.req.raw.signal.addEventListener("abort", cleanup, { once: true });
        send("event: ready\ndata: {}\n\n");
      },
      cancel() {
        cleanup();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  });

  return app;
}
