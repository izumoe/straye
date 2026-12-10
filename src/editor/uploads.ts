import { RpcError } from "~/lib/rpc";

/** An Error with a human-readable message for toasts. */
export function readable(error: unknown, fallback: string): Error {
  if (error instanceof RpcError) return new Error(error.message || fallback);
  return error instanceof Error ? error : new Error(fallback);
}

/** Uploads an image, video, Rive file, or thumbnail for a file, resolving to its asset URL. */
export async function uploadAsset(
  fileId: string,
  file: Blob,
  kind: "asset" | "thumbnail" = "asset",
  format?: number,
): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  form.append("fileId", fileId);
  form.append("kind", kind);
  if (format !== undefined) form.append("format", String(format));

  const response = await fetch("/api/uploads/asset", {
    method: "POST",
    credentials: "include",
    body: form,
  });
  const body = (await response.json().catch(() => null)) as
    | { ok: true; data: { url: string } }
    | { ok: false; error?: string }
    | null;

  if (!response.ok || !body?.ok) {
    throw new Error(
      (body && !body.ok ? body.error : undefined) ?? `The upload didn't go through (${response.status}).`,
    );
  }
  return body.data.url;
}
