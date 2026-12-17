#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseArgs } from "./config.js";
import { ReadOnlyDatabase } from "./database.js";
import { createServer, stderrLog } from "./server.js";

async function main(): Promise<void> {
  const config = parseArgs(process.argv.slice(2), process.env);
  const db = new ReadOnlyDatabase(config);
  const server = createServer(db);

  const shutdown = async () => {
    await server.close();
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await server.connect(new StdioServerTransport());
  stderrLog({ event: "started", database: config.databasePath, maxRows: config.maxRows });
}

main().catch((error: Error) => {
  process.stderr.write(`safe-sql-mcp: ${error.message}\n`);
  process.exit(1);
});
