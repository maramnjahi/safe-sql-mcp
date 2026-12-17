import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReadOnlyDatabase } from "../src/database.js";
import { createServer } from "../src/server.js";
import { createFixture } from "./fixture.js";

let fixture: ReturnType<typeof createFixture>;
let db: ReadOnlyDatabase;
let client: Client;
const logs: Record<string, unknown>[] = [];

beforeEach(async () => {
  fixture = createFixture();
  db = new ReadOnlyDatabase(fixture.config);
  const server = createServer(db, (entry) => logs.push(entry));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
});
afterEach(async () => {
  await client.close();
  db.close();
  fixture.cleanup();
  logs.length = 0;
});

const text = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  (result.content as { type: string; text: string }[])[0]!.text;

describe("MCP server (client ↔ server over an in-memory transport)", () => {
  it("exposes three read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["describe_table", "list_tables", "query"]);
    expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
  });

  it("returns query results as JSON", async () => {
    const result = await client.callTool({ name: "query", arguments: { sql: "SELECT COUNT(*) AS n FROM orders" } });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toMatchObject({ columns: ["n"], rows: [[30]] });
  });

  it("returns rejections as tool errors and logs them", async () => {
    const result = await client.callTool({ name: "query", arguments: { sql: "DROP TABLE users" } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/read-only/);
    expect(logs.at(-1)).toMatchObject({ tool: "query", outcome: "rejected" });
  });

  it("validates tool input", async () => {
    const result = await client.callTool({ name: "describe_table", arguments: { table: "" } });
    expect(result.isError).toBe(true);
  });
});
