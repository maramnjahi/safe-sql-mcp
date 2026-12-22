import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ReadOnlyDatabase } from "./database.js";
import { QueryRejectedError } from "./guard.js";

type Log = (entry: Record<string, unknown>) => void;

/** Logs go to stderr: stdout carries the MCP protocol. */
export const stderrLog: Log = (entry) => process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), ...entry })}\n`);

export function createServer(db: ReadOnlyDatabase, log: Log = stderrLog): McpServer {
  const server = new McpServer({ name: "safe-sql-mcp", version: "0.2.0" });
  const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

  const run = (tool: string, action: () => unknown) => {
    const started = performance.now();
    try {
      const result = action();
      log({ tool, outcome: "ok", ms: Math.round(performance.now() - started) });
      return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      const rejected = error instanceof QueryRejectedError;
      log({ tool, outcome: rejected ? "rejected" : "error", reason: (error as Error).message });
      return {
        isError: true,
        content: [{ type: "text" as const, text: rejected ? (error as Error).message : "Query failed: " + (error as Error).message }],
      };
    }
  };

  server.registerTool(
    "list_tables",
    { title: "List tables", description: "List the tables and views in the database.", annotations: readOnly },
    () => run("list_tables", () => db.listTables()),
  );

  server.registerTool(
    "describe_table",
    {
      title: "Describe table",
      description: "Columns, types, keys and foreign keys of one table. Sensitive columns are flagged.",
      inputSchema: { table: z.string().min(1).describe("Table or view name") },
      annotations: readOnly,
    },
    ({ table }) => run("describe_table", () => db.describeTable(table)),
  );

  server.registerTool(
    "query",
    {
      title: "Run a read-only query",
      description:
        "Run one read-only SQL statement (SELECT, WITH, read-only PRAGMA). Results are capped and sensitive " +
        "columns are masked. Sensitive columns cannot be named in the query.",
      inputSchema: { sql: z.string().min(1).describe("A single SQLite SELECT statement") },
      annotations: readOnly,
    },
    ({ sql }) => run("query", () => db.query(sql)),
  );

  return server;
}
