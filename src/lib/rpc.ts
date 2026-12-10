import { type QueryClient, queryOptions } from "@tanstack/react-query";

export class RpcError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code = "error", status = 400) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.status = status;
  }
}

export type RpcRef<Args = Record<string, unknown>, Result = unknown> = {
  readonly module: string;
  readonly fn: string;
  readonly _args?: Args;
  readonly _result?: Result;
};

export function rpcRef<Args = Record<string, unknown>, Result = unknown>(
  module: string,
  fn: string,
): RpcRef<Args, Result> {
  return { module, fn };
}

export async function callRpc<Args, Result>(
  ref: RpcRef<Args, Result>,
  args?: Args,
  signal?: AbortSignal,
): Promise<Result> {
  const response = await fetch(`/api/rpc/${encodeURIComponent(ref.module)}/${encodeURIComponent(ref.fn)}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ args: args ?? {} }),
    ...(signal ? { signal } : {}),
  });

  const body = (await response.json().catch(() => null)) as
    | { ok: true; data: Result }
    | { ok: false; code?: string; message?: string }
    | null;

  if (!response.ok || !body?.ok) {
    throw new RpcError(
      body && "message" in body && typeof body.message === "string"
        ? body.message
        : `Request failed (${response.status}).`,
      body && "code" in body && typeof body.code === "string" ? body.code : "error",
      response.status,
    );
  }
  return body.data;
}

export function rpcQueryKey<Args, Result>(
  ref: RpcRef<Args, Result>,
  args?: Args,
): readonly ["rpc", string, string, unknown] {
  return ["rpc", ref.module, ref.fn, args ?? {}];
}

export function rpcQueryOptions<Args, Result>(ref: RpcRef<Args, Result>, args?: Args) {
  return queryOptions({
    queryKey: rpcQueryKey(ref, args),
    queryFn: ({ signal }) => callRpc(ref, args, signal),
  });
}

const SESSION_TOPICS = new Set(["auth", "teams", "workspaces", "members"]);

export function connectEventStream(queryClient: QueryClient): () => void {
  if (typeof EventSource === "undefined") return () => {};

  const source = new EventSource("/api/events", { withCredentials: true });
  const invalidateTopics = (topics: string[]) => {
    for (const topic of topics) {
      if (!topic) continue;
      void queryClient.invalidateQueries({ queryKey: ["rpc", topic] });
      if (SESSION_TOPICS.has(topic)) {
        void queryClient.invalidateQueries({ queryKey: ["session"] });
      }
      if (topic === "files") {
        void queryClient.invalidateQueries({ queryKey: ["rpc", "docOpsData"] });
      }
    }
  };

  const handlePayload = (raw: string) => {
    try {
      const parsed = JSON.parse(raw) as { topics?: unknown; channels?: unknown } | string;
      if (typeof parsed === "string") {
        invalidateTopics([parsed]);
        return;
      }
      const list = Array.isArray(parsed.topics) ? parsed.topics : Array.isArray(parsed.channels) ? parsed.channels : [];
      invalidateTopics(list.filter((item): item is string => typeof item === "string"));
    } catch {
      if (raw.trim()) invalidateTopics([raw.trim()]);
    }
  };

  source.addEventListener("invalidate", (event) => {
    if (event instanceof MessageEvent && typeof event.data === "string") {
      handlePayload(event.data);
    }
  });
  source.addEventListener("message", (event) => {
    if (typeof event.data === "string") {
      handlePayload(event.data);
    }
  });

  return () => {
    source.close();
  };
}
