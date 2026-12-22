import Database from "better-sqlite3";
import { existsSync, rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ReadOnlyDatabase } from "../src/database.js";
import { QueryRejectedError } from "../src/guard.js";
import { createFixture } from "./fixture.js";

/**
 * Attacks on the masking. Every test plants recognisable secrets, then tries to get them back.
 * In id order the names are ann, bob, cid; in secret order they are bob, cid, ann,
 * so an answer that sorts or filters by the real value is visible too.
 */
let fixture: ReturnType<typeof createFixture>;
let db: ReadOnlyDatabase;
const SECRETS = ["zzz-secret", "aaa-secret", "mmm-secret"];

beforeAll(() => {
  fixture = createFixture();
  const raw = new Database(fixture.config.databasePath);
  raw.exec(`
    CREATE TABLE accounts (
      id INTEGER PRIMARY KEY, name TEXT, password TEXT UNIQUE NOT NULL,
      hint TEXT AS (substr(password, 1, 3)) VIRTUAL,
      shout TEXT AS (upper(password)) STORED
    );
    INSERT INTO accounts (name, password) VALUES ('ann', 'zzz-secret'), ('bob', 'aaa-secret'), ('cid', 'mmm-secret');
    CREATE INDEX by_password ON accounts (password);
    CREATE VIEW contacts AS SELECT id, password AS contact, substr(password, 1, 3) AS start FROM accounts;
    CREATE TABLE lines (phone INTEGER PRIMARY KEY, owner TEXT);
    INSERT INTO lines VALUES (98765432, 'ann');
    CREATE TABLE big (id INTEGER);
    INSERT INTO big VALUES (9007199254740993);
    CREATE VIRTUAL TABLE notes USING fts5(title, password);
    INSERT INTO notes VALUES ('first', 'zzz-secret');
    ANALYZE;
  `);
  raw.close();
  db = new ReadOnlyDatabase({ ...fixture.config, maxRows: 50 });
});
afterAll(() => {
  db.close();
  fixture.cleanup();
});

const ALIASED = "WITH t(a, b, c, d, e) AS (SELECT * FROM accounts)";

describe("secrets never appear in a result, whatever the query shape", () => {
  it.each([
    ["select star", "SELECT * FROM accounts"],
    ["CTE with renamed columns", `${ALIASED} SELECT c FROM t`],
    ["CTE and an expression", `${ALIASED} SELECT c || '' FROM t`],
    ["CTE and functions", `${ALIASED} SELECT hex(c), substr(c, 1, 3), length(c), unicode(c) FROM t`],
    ["nested CTEs", `${ALIASED}, u(x) AS (SELECT c FROM t) SELECT max(x), group_concat(x) FROM u`],
    ["recursive CTE", `${ALIASED}, r(n, x) AS (SELECT 1, c FROM t UNION ALL SELECT n + 1, x || 'x' FROM r WHERE n < 3) SELECT x FROM r`],
    ["UNION ALL", "SELECT 0, 0, 0, 0, 0 UNION ALL SELECT * FROM accounts"],
    ["UNION with a real first column", "SELECT id, name, id, id, id FROM accounts UNION SELECT * FROM accounts"],
    ["VALUES then UNION", "VALUES (1, 2, 3, 4, 5) UNION ALL SELECT * FROM accounts"],
    ["subquery", "SELECT * FROM (SELECT * FROM (SELECT * FROM accounts))"],
    ["scalar subquery", `${ALIASED} SELECT (SELECT c FROM t LIMIT 1) AS x`],
    ["table alias and join", "SELECT * FROM accounts x JOIN accounts y ON x.id = y.id"],
    ["left join", "SELECT * FROM big LEFT JOIN accounts ON 1 = 1"],
    ["JSON functions", `${ALIASED} SELECT json_group_array(c), json_object('v', c) FROM t`],
    ["window function", `${ALIASED} SELECT first_value(c) OVER (ORDER BY a) FROM t`],
    ["view that renames the column", "SELECT contact, start FROM contacts"],
    ["generated columns", "SELECT * FROM accounts WHERE id = 1"],
    ["quoted schema name", `SELECT * FROM "main"."accounts"`],
  ])("%s", (_name, sql) => {
    const output = JSON.stringify(db.query(sql).rows).toLowerCase();
    for (const secret of SECRETS) {
      expect(output).not.toContain(secret);
      expect(output).not.toContain(secret.slice(0, 3));
      expect(output).not.toContain(Buffer.from(secret).toString("hex"));
    }
  });

  it("hides an integer primary key that is sensitive, even through rowid", () => {
    expect(JSON.stringify(db.query("SELECT rowid, * FROM lines").rows)).not.toContain("98765432");
  });
});

describe("secrets cannot be guessed by filtering, joining or sorting", () => {
  it.each([
    ["filter in a CTE", `${ALIASED} SELECT b FROM t WHERE c LIKE 'aaa%'`],
    ["comparison", `${ALIASED} SELECT b FROM t WHERE c = 'aaa-secret'`],
    ["NATURAL JOIN on a string alias", "WITH g AS (SELECT 'aaa-secret' AS 'password') SELECT accounts.name FROM accounts NATURAL JOIN g"],
    ["NATURAL JOIN, tables swapped", "WITH g AS (SELECT 'aaa-secret' AS 'password') SELECT accounts.name FROM g NATURAL JOIN accounts"],
    ["INTERSECT", "SELECT * FROM accounts INTERSECT SELECT 2, 'bob', 'aaa-secret', 'aaa', 'AAA-SECRET'"],
    ["row value IN", "SELECT name FROM accounts WHERE (2, 'bob', 'aaa-secret', 'aaa', 'AAA-SECRET') IN (SELECT * FROM accounts)"],
    ["generated column", `${ALIASED} SELECT b FROM t WHERE d = 'aaa' OR e = 'AAA-SECRET'`],
    ["view", "SELECT id FROM contacts WHERE contact = 'aaa-secret' OR start = 'aaa'"],
  ])("%s finds nothing", (_name, sql) => {
    expect(db.query(sql).rows).toEqual([]);
  });

  it.each([
    ["ORDER BY alias", `${ALIASED} SELECT b FROM t ORDER BY c, a`],
    ["ORDER BY position", "SELECT b FROM (SELECT name AS b, x.* FROM accounts x ORDER BY 4, 2)"],
    ["window ORDER BY", `${ALIASED} SELECT b FROM t ORDER BY rank() OVER (ORDER BY c), a`],
  ])("%s does not reveal the real order", (_name, sql) => {
    expect(db.query(sql).rows.flat()).toEqual(["ann", "bob", "cid"]);
  });
});

describe("side doors", () => {
  it.each([
    "SELECT * FROM notes",
    "SELECT title FROM notes WHERE notes MATCH 'zzz*'",
    "SELECT c0, c1 FROM notes_content",
    "SELECT * FROM sqlite_stat1",
    "SELECT * FROM sqlite_stat4",
    "SELECT data FROM sqlite_dbpage",
    "SELECT load_extension('x')",
    "ATTACH DATABASE 'other.db' AS other",
  ])("refuses %s", (sql) => {
    expect(() => db.query(sql)).toThrow();
  });

  it("does not list full-text tables or their internal tables", () => {
    expect(db.listTables().filter((t) => t.name.startsWith("notes"))).toEqual([]);
  });

  it("refuses VACUUM INTO, which would write a copy of the database", () => {
    rmSync("leak.db", { force: true });
    expect(() => db.query("VACUUM INTO 'leak.db'")).toThrow(QueryRejectedError);
    expect(existsSync("leak.db")).toBe(false);
  });

  it("shows no secret in the schema or the query plan", () => {
    const output = ["SELECT * FROM sqlite_schema", "EXPLAIN SELECT * FROM accounts", "PRAGMA database_list"]
      .map((sql) => JSON.stringify(db.query(sql).rows))
      .join();
    for (const secret of SECRETS) expect(output).not.toContain(secret);
    expect(output).not.toContain("test.db");
  });
});

describe("the safe copy stays faithful and current", () => {
  it("flags generated columns next to a sensitive one", () => {
    const flagged = db.describeTable("accounts").columns.filter((c) => c.sensitive).map((c) => c.name);
    expect(flagged).toEqual(["password", "hint", "shout"]);
  });

  it("keeps 64-bit integers exact", () => {
    expect(db.query("SELECT CAST(id AS TEXT) FROM big").rows).toEqual([["9007199254740993"]]);
  });

  it("sees new rows, and masks tables and columns added later", () => {
    const raw = new Database(fixture.config.databasePath);
    raw.exec(`CREATE TABLE later (id INTEGER, api_key TEXT); INSERT INTO later VALUES (7, 'zzz-secret')`);
    raw.exec(`ALTER TABLE big ADD COLUMN token TEXT DEFAULT 'zzz-secret'`);
    raw.close();
    expect(db.query("SELECT * FROM later").rows).toEqual([[7, "***"]]);
    expect(JSON.stringify(db.query("SELECT 0, 0 UNION ALL SELECT * FROM big").rows)).not.toContain("zzz");
  });

  it("refuses a database too large for the in-memory copy", () => {
    expect(() => new ReadOnlyDatabase({ ...fixture.config, maxDatabaseMb: 0.001 })).toThrow(/limit/);
  });
});
