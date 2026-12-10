export type SqlParam = string | number | bigint | Uint8Array | null;

export interface RunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

/**
 * Minimal database interface over standard SQL so SQLite can later be swapped for Postgres
 * without touching domain queries.
 */
export interface Db {
  get<T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): T | undefined;
  all<T = Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): T[];
  run(sql: string, params?: readonly SqlParam[]): RunResult;
  exec(sql: string): void;
  transaction<T>(fn: () => T): T;
  close(): void;
}
