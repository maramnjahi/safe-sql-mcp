import BetterSqlite3, { type Database } from "better-sqlite3";
import { isSensitive } from "./guard.js";

export const MASK = "***";

export interface SourceColumn {
  name: string;
  type: string;
  notNull: boolean;
  primaryKey: boolean;
  /** True when the real value must never leave the source database. */
  sensitive: boolean;
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Ordinary tables only: internal, virtual (full-text) and shadow tables are never exposed. */
export function sourceTables(source: Database): string[] {
  return source
    .prepare(
      `SELECT name FROM pragma_table_list
       WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
    )
    .pluck()
    .all() as string[];
}

export function sourceColumns(source: Database, table: string, patterns: readonly string[]): SourceColumn[] {
  const columns = source
    .prepare(`SELECT name, type, "notnull" AS not_null, pk, hidden FROM pragma_table_xinfo(?) WHERE hidden <> 1`)
    .all(table) as { name: string; type: string; not_null: number; pk: number; hidden: number }[];
  const hasSensitive = columns.some((c) => isSensitive(c.name, patterns));
  return columns.map((c) => ({
    name: c.name,
    type: c.type,
    notNull: c.not_null === 1,
    primaryKey: c.pk > 0,
    // hidden 2 and 3 are generated columns. They may be computed from a sensitive one
    // (domain AS substr(email, ...)), so next to a sensitive column they are masked too.
    sensitive: isSensitive(c.name, patterns) || (hasSensitive && c.hidden >= 2),
  }));
}

/**
 * Builds an in-memory copy of `source` in which every sensitive value is already "***".
 *
 * Sensitive columns are not selected from the source, so their values never reach the copy.
 * Any query the agent writes runs on the copy: there is no SQL trick that can reveal,
 * filter on or sort by a value that is not there.
 */
export function buildSafeCopy(source: Database, patterns: readonly string[]): Database {
  const copy = new BetterSqlite3(":memory:");
  try {
    // One read transaction, so all tables come from the same moment.
    source.exec("BEGIN");
    copy.exec("BEGIN");
    for (const table of sourceTables(source)) copyTable(source, copy, table, patterns);
    // Views are recreated from their definition, so they compute on masked data.
    const views = source.prepare(`SELECT sql FROM sqlite_schema WHERE type = 'view' ORDER BY rowid`).pluck().all() as string[];
    for (const sql of views) copy.exec(sql);
    copy.exec("COMMIT");
    copy.pragma("query_only = ON");
    return copy;
  } catch (error) {
    copy.close();
    throw error;
  } finally {
    if (source.inTransaction) source.exec("COMMIT");
  }
}

function copyTable(source: Database, copy: Database, table: string, patterns: readonly string[]): void {
  const columns = sourceColumns(source, table, patterns);
  copy.exec(`CREATE TABLE ${quote(table)} (${columns.map((c) => `${quote(c.name)} ${c.type ? quote(c.type) : ""}`).join(", ")})`);

  const selected = columns.map((c) => (c.sensitive ? `'${MASK}'` : quote(c.name))).join(", ");
  // Safe integers keep 64-bit values exact on their way into the copy.
  const rows = source.prepare(`SELECT ${selected} FROM ${quote(table)}`).raw(true).safeIntegers(true);
  const insert = copy.prepare(`INSERT INTO ${quote(table)} VALUES (${columns.map(() => "?").join(", ")})`);
  for (const row of rows.iterate() as Iterable<unknown[]>) insert.run(row);
}
