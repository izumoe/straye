import type { WarmState } from "./paged-room";
import type { Pass } from "./room-pass";

export function warmFile(_fileId: string, _client?: unknown, _mint?: () => Promise<Pass>): Promise<void> {
  return Promise.resolve();
}

export function takeWarmFile(_fileId: string): WarmState | null {
  return null;
}
