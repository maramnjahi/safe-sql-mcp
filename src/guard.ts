import type { Database, Statement } from "better-sqlite3";

export class QueryRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueryRejectedError";
  }
}

/**
 * Prepares `sql` and accepts it only if SQLite itself reports that it is a
 * single, read-only statement that returns rows.
 *
 * Relying on `sqlite3_stmt_readonly` (exposed as `statement.readonly`) instead
 * of keyword matching means tricks like comments, CTEs wrapping a DELETE,
 * or `PRAGMA x = y` are judged by the database engine, not by a regex.
 * (SQLite reports ATTACH as read-only; it is still refused because it returns no rows.)
 */
export function prepareReadOnly(db: Database, sql: string, maxLength: number): Statement {
  const text = sql.trim();
  if (text.length === 0) {
    throw new QueryRejectedError("Query is empty.");
  }
  if (text.length > maxLength) {
    throw new QueryRejectedError(`Query is longer than ${maxLength} characters.`);
  }

  let statement: Statement;
  try {
    statement = db.prepare(text);
  } catch (error) {
    // better-sqlite3 throws a RangeError for multiple statements and a SqliteError for syntax errors.
    throw new QueryRejectedError(`Query could not be prepared: ${(error as Error).message}`);
  }

  if (!statement.readonly) {
    throw new QueryRejectedError("Only read-only statements are allowed.");
  }
  if (!statement.reader) {
    throw new QueryRejectedError("Statement does not return rows.");
  }
  return statement;
}

/** Identifiers referenced in the SQL text, lower-cased, with quotes removed. */
export function referencedIdentifiers(sql: string): Set<string> {
  const withoutStrings = sql.replace(/'(?:[^']|'')*'/g, " ");
  const identifiers = new Set<string>();
  const pattern = /"((?:[^"]|"")+)"|`([^`]+)`|\[([^\]]+)\]|\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
  for (const match of withoutStrings.matchAll(pattern)) {
    const name = match[1] ?? match[2] ?? match[3] ?? match[4];
    if (name) identifiers.add(name.replace(/""/g, '"').toLowerCase());
  }
  return identifiers;
}

export function isSensitive(name: string, patterns: readonly string[]): boolean {
  const lower = name.toLowerCase();
  return patterns.some((pattern) => lower.includes(pattern));
}
