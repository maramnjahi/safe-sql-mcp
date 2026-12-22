# safe-sql-mcp

[![CI](https://github.com/maramnjahi/safe-sql-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/maramnjahi/safe-sql-mcp/actions/workflows/ci.yml)

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant (Claude Desktop, Claude Code, Cursor…) explore and query a SQLite database **without being able to change it or read sensitive columns**.

Giving an agent a database connection is useful ("which city ordered the most last month?") but risky: one bad statement can delete data, one large query can flood the context window, and a `SELECT *` on `users` sends emails and password hashes to the model. This server puts guardrails between the agent and the data.

## What it guarantees

| Risk | How it is handled |
|---|---|
| Writes (`INSERT`, `DROP`, a `DELETE` hidden in a CTE…) | Each statement is prepared and accepted only if **SQLite itself** reports it as read-only and row-returning (`sqlite3_stmt_readonly`). No keyword regex. |
| A statement slipping past that check | Agent SQL never runs on the real database. It runs on an in-memory copy, itself set to `query_only`, and the source file is opened read-only. |
| Several statements in one call | Rejected (`SELECT 1; DELETE …`). |
| Huge results | Rows are streamed and capped (`--max-rows`, default 200). The response says when it was truncated. |
| Sensitive data | Columns whose name matches a pattern (`password`, `email`, `token`…) are **never copied**: the copy holds `***` instead, so no alias, `UNION`, join or sort can bring the value back. Queries that name such a column are refused with a clear message, because filtering on `***` would give a wrong answer. |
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
  S --> D[database.ts<br/>row cap, refresh, clear refusals]
  D --> G[guard.ts<br/>single read-only statement check]
  G --> C[(In-memory copy<br/>secrets already ***)]
  F[(SQLite file<br/>opened read-only)] -- safe-copy.ts<br/>non-sensitive columns only --> C
```

- `guard.ts` has no MCP code: it can be tested and reused on its own.
- `database.ts` owns the policy. The server only maps tools to it and turns errors into MCP tool errors.
- `safe-copy.ts` builds the copy. It only selects non-sensitive columns from the source.

### Why a copy, and not masking the output

Version 0.1 masked results by looking at the origin column of each output column. That missed anything computed from a sensitive column:

```sql
WITH t(a, b, c, d, e) AS (SELECT * FROM users) SELECT d || '' FROM t   -- returned password_hash
SELECT 0, 0, 0, 0, 0 UNION ALL SELECT * FROM users                     -- returned every column
```

Neither query names a sensitive column, and SQLite reports no origin column for an expression. **Upgrade if you use 0.1.**

SQLite's authorizer callback (`setAuthorizer` in `node:sqlite`) was tested as an alternative and rejected. It needs Node 24.10 or later, and `NATURAL JOIN` and `ORDER BY` still compared or sorted by the real value. Not copying the secret is simpler to verify: every query shape is safe for the same reason.

The cost is memory and a build step. The copy is rebuilt when another process changes the database (`PRAGMA data_version`), and databases above `--max-db-mb` are refused.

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
| `--max-db-mb <n>` | | `256` |
| `--mask a,b,c` | `SAFE_SQL_MASK` | `password,passwd,secret,token,api_key,apikey,email,phone,ssn` |

## Tests

```bash
npm test
```

84 tests in four layers:

- **guard:** accepted and rejected statements (writes, CTE tricks, ATTACH, multiple statements, syntax errors, length)
- **database:** truncation, masking through `SELECT *` and views, refusal of queries naming sensitive columns, connection-level read-only
- **masking:** attacks with planted secrets: CTEs, recursive CTEs, `UNION`, subqueries, joins, `NATURAL JOIN`, `INTERSECT`, window functions, sorting, views, generated columns, full-text tables, `VACUUM INTO`
- **server:** a real MCP `Client` talks to the server over an in-memory transport (tool listing, results, errors, input validation, audit log)

CI runs typecheck, tests and build on Linux (Node 22 and 24) and Windows (Node 24).

## Limitations

- SQLite only. The guard relies on SQLite-specific statement flags.
- Sensitive columns are matched by **name**. A column called `notes` that contains secrets is not detected. Use `--mask` to add patterns.
- The number of rows stays visible, and views return whatever literal text their author wrote in them.
- Virtual tables (such as FTS5 full-text search) and their internal tables are not exposed.
- The copy keeps values and declared types, not indexes, primary keys or column collations. A `COLLATE NOCASE` column compares case-sensitively unless the query says otherwise.
- The whole database is held in memory and copied again after each change. 67 MB (500,000 rows) took about 7.5 s on a laptop. For large or busy databases, point the server at a reduced copy.
- There is no query timeout: better-sqlite3 runs synchronously, so an expensive query runs to completion.

## License

MIT
