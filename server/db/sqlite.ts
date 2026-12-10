import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Db, RunResult, SqlParam } from "./types.ts";

const MIGRATIONS: { name: string; url: URL }[] = [
  { name: "001_initial.sql", url: new URL("./migrations/001_initial.sql", import.meta.url) },
  { name: "002_external_auth.sql", url: new URL("./migrations/002_external_auth.sql", import.meta.url) },
];

/**
 * Opens a SQLite database at `path` (or `:memory:`), enables WAL + foreign keys,
 * and applies any unrecorded SQL migrations in order.
 */
export function openSqlite(path: string): Db {
  if (path !== ":memory:" && !path.startsWith("file:")) {
    mkdirSync(dirname(path), { recursive: true });
  }
  const raw = new DatabaseSync(path);
  if (path !== ":memory:") raw.exec("PRAGMA journal_mode = WAL");
  raw.exec("PRAGMA foreign_keys = ON");
  raw.exec("PRAGMA busy_timeout = 5000");

  let txDepth = 0;

  const db: Db = {
    get<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T | undefined {
      return raw.prepare(sql).get(...(params as SQLInputValue[])) as T | undefined;
    },
    all<T = Record<string, unknown>>(sql: string, params: readonly SqlParam[] = []): T[] {
      return raw.prepare(sql).all(...(params as SQLInputValue[])) as T[];
    },
    run(sql: string, params: readonly SqlParam[] = []): RunResult {
      const res = raw.prepare(sql).run(...(params as SQLInputValue[]));
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    exec(sql: string): void {
      raw.exec(sql);
    },
    transaction<T>(fn: () => T): T {
      if (txDepth > 0) {
        const sp = `sp_${txDepth}`;
        txDepth += 1;
        raw.exec(`SAVEPOINT ${sp}`);
        try {
          const out = fn();
          raw.exec(`RELEASE SAVEPOINT ${sp}`);
          return out;
        } catch (error) {
          raw.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          raw.exec(`RELEASE SAVEPOINT ${sp}`);
          throw error;
        } finally {
          txDepth -= 1;
        }
      }
      txDepth += 1;
      raw.exec("BEGIN IMMEDIATE");
      try {
        const out = fn();
        raw.exec("COMMIT");
        return out;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      } finally {
        txDepth -= 1;
      }
    },
    close(): void {
      raw.close();
    },
  };

  runMigrations(db);
  return db;
}

function runMigrations(db: Db): void {
  db.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  for (const migration of MIGRATIONS) {
    const applied = db.get<{ name: string }>("SELECT name FROM _migrations WHERE name = ?", [migration.name]);
    if (applied) continue;
    const sql = readFileSync(migration.url, "utf8");
    db.transaction(() => {
      db.exec(sql);
      db.run("INSERT INTO _migrations (name, applied_at) VALUES (?, ?)", [migration.name, Date.now()]);
    });
  }
}
