import { randomBytes } from "node:crypto";

/** Generates a URL-safe random id, optionally prefixed for debugging clarity. */
export function newId(prefix?: string): string {
  const token = randomBytes(12).toString("base64url");
  return prefix ? `${prefix}_${token}` : token;
}
