import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { QueryRejectedError, prepareReadOnly, referencedIdentifiers } from "../src/guard.js";

const db = new Database(":memory:");
db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
const prepare = (sql: string) => prepareReadOnly(db, sql, 200);

describe("prepareReadOnly", () => {
  it.each([
    "SELECT * FROM t",
    "  select name from t where id = 1  ",
    "WITH x AS (SELECT id FROM t) SELECT * FROM x",
    "PRAGMA table_info(t)",
    "SELECT 1 -- trailing comment",
  ])("accepts %s", (sql) => {
    expect(() => prepare(sql)).not.toThrow();
  });

  it.each([
    ["INSERT INTO t (name) VALUES ('x')", /read-only/],
    ["UPDATE t SET name = 'x'", /read-only/],
    ["DELETE FROM t", /read-only/],
    ["DROP TABLE t", /read-only/],
    ["WITH x AS (SELECT 1) DELETE FROM t", /read-only/],
    ["ATTACH DATABASE 'other.db' AS other", /rows/],
    ["PRAGMA writable_schema = 1", /read-only|rows/],
    ["SELECT 1; DELETE FROM t", /more than one statement/],
    ["SELEC * FROM t", /could not be prepared/],
    ["   ", /empty/],
    ["SELECT " + "1,".repeat(150) + "1", /longer than/],
  ])("rejects %s", (sql, message) => {
    expect(() => prepare(sql)).toThrow(QueryRejectedError);
    expect(() => prepare(sql)).toThrow(message);
  });
});

describe("referencedIdentifiers", () => {
  it("finds bare and quoted identifiers but ignores string literals", () => {
    const ids = referencedIdentifiers(`SELECT "Password", [api_key], \`token\` FROM t WHERE name = 'password'`);
    expect(ids).toContain("password");
    expect(ids).toContain("api_key");
    expect(ids).toContain("token");
    expect([...ids].filter((id) => id === "password")).toHaveLength(1);
  });
});
