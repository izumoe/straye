export type RpcErrorCode = "forbidden" | "not_allowed" | "invalid" | "paused" | "not_found";

export class RpcError extends Error {
  readonly code: RpcErrorCode;
  readonly status: number;

  constructor(code: RpcErrorCode, message: string, status: number) {
    super(message);
    this.name = "RpcError";
    this.code = code;
    this.status = status;
  }
}

export function forbidden(message = "Sign in to Nollie to continue."): never {
  throw new RpcError("forbidden", message, 401);
}

export function notAllowed(message: string): never {
  throw new RpcError("not_allowed", message, 403);
}

export function refuse(message: string): never {
  throw new RpcError("invalid", message, 400);
}

export function paused(teamName: string): never {
  throw new RpcError("paused", `${teamName} is paused. The team that manages it can bring it back.`, 403);
}

export function notFound(message = "Not found."): never {
  throw new RpcError("not_found", message, 404);
}
