// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { newId } from "./db/ids.ts";
import { openSqlite } from "./db/sqlite.ts";

describe("SQLite database layer", () => {
  it("applies migrations cleanly and idempotently on reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "straye-db-"));
    const dbPath = join(dir, "straye.db");
    try {
      const db1 = openSqlite(dbPath);
      const migrations1 = db1.all<{ name: string }>("SELECT name FROM _migrations ORDER BY name");
      expect(migrations1.map((m) => m.name)).toEqual(["001_initial.sql", "002_external_auth.sql"]);
      db1.close();

      const db2 = openSqlite(dbPath);
      const migrations2 = db2.all<{ name: string }>("SELECT name FROM _migrations ORDER BY name");
      expect(migrations2.map((m) => m.name)).toEqual(["001_initial.sql", "002_external_auth.sql"]);
      db2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces foreign keys and rolls back failed transactions", () => {
    const db = openSqlite(":memory:");
    try {
      expect(() =>
        db.run(
          "INSERT INTO members (id, team_id, user_id, email, name, role, pinned, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)",
          [newId("mem"), "missing_team", "missing_user", "a@example.com", "A", "editor", 1, 1],
        ),
      ).toThrow(/FOREIGN KEY/);

      const now = Date.now();
      const teamId = newId("team");
      db.run(
        "INSERT INTO teams (id, name, default_file_access, kind, is_default, created_at) VALUES (?, ?, 'team', 'controller', 1, ?)",
        [teamId, "Acme", now],
      );

      expect(() =>
        db.transaction(() => {
          db.run("UPDATE teams SET name = ? WHERE id = ?", ["Changed", teamId]);
          throw new Error("abort");
        }),
      ).toThrow("abort");

      const row = db.get<{ name: string }>("SELECT name FROM teams WHERE id = ?", [teamId]);
      expect(row?.name).toBe("Acme");
    } finally {
      db.close();
    }
  });
});
