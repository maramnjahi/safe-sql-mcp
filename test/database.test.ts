import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MASK, ReadOnlyDatabase } from "../src/database.js";
import { QueryRejectedError } from "../src/guard.js";
import { createFixture } from "./fixture.js";

let fixture: ReturnType<typeof createFixture>;
let db: ReadOnlyDatabase;

beforeEach(() => {
  fixture = createFixture();
  db = new ReadOnlyDatabase(fixture.config);
});
afterEach(() => {
  db.close();
  fixture.cleanup();
});

describe("ReadOnlyDatabase", () => {
  it("lists tables and views", () => {
    expect(db.listTables()).toEqual([
      { name: "orders", type: "table" },
      { name: "user_totals", type: "view" },
      { name: "users", type: "table" },
    ]);
  });

  it("describes columns, keys and sensitive flags", () => {
    const users = db.describeTable("users");
    expect(users.columns.find((c) => c.name === "id")).toMatchObject({ primaryKey: true, nullable: false });
    expect(users.columns.filter((c) => c.sensitive).map((c) => c.name)).toEqual(["email", "password_hash"]);
    expect(db.describeTable("orders").foreignKeys).toEqual([{ column: "user_id", references: "users.id" }]);
  });

  it("rejects unknown tables instead of returning an empty description", () => {
    expect(() => db.describeTable("users; DROP TABLE users")).toThrow(QueryRejectedError);
  });

  it("caps results and reports truncation", () => {
    const result = db.query("SELECT id FROM orders ORDER BY id");
    expect(result.rowCount).toBe(10);
    expect(result.truncated).toBe(true);
    expect(db.query("SELECT id FROM users").truncated).toBe(false);
  });

  it("masks sensitive columns returned by SELECT *", () => {
    const result = db.query("SELECT * FROM users WHERE id = 1");
    expect(result.maskedColumns).toEqual(["email", "password_hash"]);
    expect(result.rows[0]).toEqual([1, "user1", MASK, MASK, "<blob 4 bytes>"]);
  });

  it.each([
    "SELECT password_hash FROM users",
    "SELECT name FROM users WHERE password_hash LIKE 'h%'",
    "SELECT upper(email) AS shout FROM users",
    `SELECT "EMAIL" FROM users`,
  ])("refuses to let a query name a sensitive column: %s", (sql) => {
    expect(() => db.query(sql)).toThrow(/sensitive column/);
  });

  it("allows aggregation through views and joins", () => {
    const result = db.query("SELECT name, spent FROM user_totals ORDER BY spent DESC LIMIT 1");
    expect(result.columns).toEqual(["name", "spent"]);
    expect(result.rows[0]?.[0]).toBe("user5");
  });

  it("cannot write even if a statement reached the connection", () => {
    const raw = new Database(fixture.config.databasePath, { readonly: true });
    expect(() => raw.exec("DELETE FROM users")).toThrow(/readonly/);
    raw.close();
    expect(() => db.query("DELETE FROM users")).toThrow(QueryRejectedError);
  });

  it("refuses to create a database that does not exist", () => {
    expect(() => new ReadOnlyDatabase({ ...fixture.config, databasePath: "missing.db" })).toThrow();
  });
});
