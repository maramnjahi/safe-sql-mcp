import { describe, expect, it } from "vitest";
import { DEFAULT_MASK_PATTERNS, parseArgs } from "../src/config.js";

describe("parseArgs", () => {
  it("applies defaults", () => {
    expect(parseArgs(["--db", "shop.db"])).toEqual({
      databasePath: "shop.db",
      maxRows: 200,
      maxDatabaseMb: 256,
      maxQueryLength: 5000,
      maskPatterns: DEFAULT_MASK_PATTERNS,
    });
  });

  it("reads flags and environment variables", () => {
    const config = parseArgs(["--max-rows", "50", "--mask", "Salary, iban"], { SAFE_SQL_DB: "hr.db" });
    expect(config).toMatchObject({ databasePath: "hr.db", maxRows: 50, maskPatterns: ["salary", "iban"] });
  });

  it.each([[[]], [["--db"]], [["--db", "a.db", "--max-rows", "0"]], [["shop.db"]]])("rejects %j", (argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });
});
