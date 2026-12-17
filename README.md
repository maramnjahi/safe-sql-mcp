# safe-sql-mcp

[![CI](https://github.com/maramnjahi/safe-sql-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/maramnjahi/safe-sql-mcp/actions/workflows/ci.yml)

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant (Claude Desktop, Claude Code, Cursor…) explore and query a SQLite database **without being able to change it or read sensitive columns**.

Giving an agent a database connection is useful ("which city ordered the most last month?") but risky: one bad statement can delete data, one large query can flood the context window, and a `SELECT *` on `users` sends emails and password hashes to the model. This server puts guardrails between the agent and the data.

## What it guarantees

| Risk | How it is handled |
|---|---|
| Writes (`INSERT`, `DROP`, a `DELETE` hidden in a CTE…) | Each statement is prepared and accepted only if **SQLite itself** reports it as read-only and row-returning (`sqlite3_stmt_readonly`). No keyword regex. |
| A statement slipping past that check | The connection is opened read-only with `query_only = ON`, so SQLite refuses writes anyway. |
| Several statements in one call | Rejected (`SELECT 1; DELETE …`). |
| Huge results | Rows are streamed and capped (`--max-rows`, default 200). The response says when it was truncated. |
| Sensitive data | Columns whose name matches a pattern (`password`, `email`, `token`…) are returned as `***`. Queries that **name** such a column are refused, so the agent cannot filter or compute on them (`WHERE password_hash LIKE 'a%'`). |
| Auditing | Every tool call is logged to stderr as JSON (tool, outcome, duration, rejection reason). |

## Tools

| Tool | Input | Returns |
|---|---|---|
| `list_tables` | | Tables and views |
| `describe_table` | `table` | Columns, types, primary/foreign keys, sensitive flags |
| `query` | `sql` | `columns`, `rows`, `rowCount`, `truncated`, `maskedColumns` |

All three are annotated `readOnlyHint: true`.

## Architecture

```mermaid
flowchart LR
  A[AI client] -- MCP over stdio --> S[server.ts<br/>tool definitions, zod input validation, audit log]
  S --> D[database.ts<br/>sensitive-column policy, row cap, masking]
  D --> G[guard.ts<br/>single read-only statement check]
  G --> Q[(SQLite<br/>read-only connection)]
```

- `guard.ts` has no MCP code: it can be tested and reused on its own.
- `database.ts` owns the policy. The server only maps tools to it and turns errors into MCP tool errors.
- `better-sqlite3` was chosen because it exposes `statement.readonly`, `statement.reader` and the **origin column** of each result column, which is what makes masking reliable even with aliases (`SELECT * FROM users` masks `email` because its origin column is `users.email`).

## Example

```text
> query: SELECT c.city, COUNT(*) AS orders FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY c.city
{ "columns": ["city", "orders"], "rows": [["Tunis", 75], ["Sousse", 75], ...], "truncated": false }

> query: SELECT * FROM customers LIMIT 1
{ "columns": ["id", "name", "email", "password_hash", "city"],
  "rows": [[1, "Customer 1", "***", "***", "Sfax"]], "maskedColumns": ["email", "password_hash"] }

> query: SELECT name FROM customers WHERE email LIKE '%@gmail.com'
Error: Query references sensitive column(s): email. They can only appear masked through SELECT *.

> query: WITH x AS (SELECT 1) DELETE FROM orders
Error: Only read-only statements are allowed.
```

## Getting started

Requires Node.js 22 or later.

```bash
npm install
npm run build
npm run demo:db          # creates demo.db (customers, products, orders)
```

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "shop-db": {
      "command": "node",
      "args": ["/absolute/path/to/safe-sql-mcp/dist/index.js", "--db", "/absolute/path/to/demo.db"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add shop-db -- node /absolute/path/to/safe-sql-mcp/dist/index.js --db /absolute/path/to/demo.db
```

### Options

| Flag | Env variable | Default |
|---|---|---|
| `--db <path>` | `SAFE_SQL_DB` | required |
| `--max-rows <n>` | `SAFE_SQL_MAX_ROWS` | `200` |
| `--max-query-length <n>` | | `5000` |
| `--mask a,b,c` | `SAFE_SQL_MASK` | `password,passwd,secret,token,api_key,apikey,email,phone,ssn` |

## Tests

```bash
npm test
```

39 tests in three layers:

- **guard:** accepted and rejected statements (writes, CTE tricks, ATTACH, multiple statements, syntax errors, length)
- **database:** truncation, masking through `SELECT *` and views, refusal of queries naming sensitive columns, connection-level read-only
- **server:** a real MCP `Client` talks to the server over an in-memory transport (tool listing, results, errors, input validation, audit log)

CI runs typecheck, tests and build on Linux (Node 22 and 24) and Windows (Node 24).

## Limitations

- SQLite only. The guard relies on SQLite-specific statement flags.
- Sensitive columns are matched by **name**. A column called `notes` that contains secrets is not detected. Use `--mask` to add patterns.
- There is no query timeout: better-sqlite3 runs synchronously. The row cap stops large results, but an expensive aggregate over a big table still runs to completion. For large databases, point the server at a replica or a reduced copy.

## License

MIT
