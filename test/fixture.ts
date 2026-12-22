import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/config.js";
import { DEFAULT_MASK_PATTERNS } from "../src/config.js";

/** Creates a throw-away SQLite file and returns a config pointing at it. */
export function createFixture(overrides: Partial<Config> = {}): { config: Config; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "safe-sql-"));
  const databasePath = join(dir, "test.db");
  const db = new Database(databasePath);
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, password_hash TEXT, avatar BLOB);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), total REAL NOT NULL);
    CREATE VIEW user_totals AS SELECT u.name, SUM(o.total) AS spent FROM users u JOIN orders o ON o.user_id = u.id GROUP BY u.id;
  `);
  const insertUser = db.prepare("INSERT INTO users (name, email, password_hash, avatar) VALUES (?, ?, ?, ?)");
  const insertOrder = db.prepare("INSERT INTO orders (user_id, total) VALUES (?, ?)");
  for (let i = 1; i <= 5; i++) insertUser.run(`user${i}`, `u${i}@example.com`, `hash${i}`, Buffer.alloc(4));
  for (let i = 0; i < 30; i++) insertOrder.run((i % 5) + 1, 10 + i);
  db.close();

  return {
    config: { databasePath, maxRows: 10, maxQueryLength: 500, maxDatabaseMb: 64, maskPatterns: DEFAULT_MASK_PATTERNS, ...overrides },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
