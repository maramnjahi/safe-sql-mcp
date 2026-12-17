import BetterSqlite3, { type Database } from "better-sqlite3";
import type { Config } from "./config.js";
import { QueryRejectedError, isSensitive, prepareReadOnly, referencedIdentifiers } from "./guard.js";

export const MASK = "***";

export interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  sensitive: boolean;
}

export interface ForeignKey {
  column: string;
  references: string;
}

export interface TableDescription {
  table: string;
  columns: ColumnInfo[];
  foreignKeys: ForeignKey[];
}

export interface QueryResult {
  columns: string[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
  maskedColumns: string[];
}

export class ReadOnlyDatabase {
  private readonly db: Database;
  private readonly sensitiveColumns: Set<string>;

  constructor(private readonly config: Config) {
    // Read-only at the connection level: even a statement that slipped past the
    // guard could not write, because SQLite refuses writes on this handle.
    this.db = new BetterSqlite3(config.databasePath, { readonly: true, fileMustExist: true });
    this.db.pragma("query_only = ON");
    this.sensitiveColumns = this.findSensitiveColumns();
  }

  close(): void {
    this.db.close();
  }

  listTables(): { name: string; type: string }[] {
    return this.db
      .prepare(
        `SELECT name, type FROM sqlite_schema
         WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
         ORDER BY name`,
      )
      .all() as { name: string; type: string }[];
  }

  describeTable(table: string): TableDescription {
    const exists = this.listTables().some((t) => t.name === table);
    if (!exists) {
      throw new QueryRejectedError(`Unknown table or view: ${table}`);
    }
    const columns = this.db
      .prepare(`SELECT name, type, "notnull" AS not_null, pk FROM pragma_table_info(?)`)
      .all(table) as { name: string; type: string; not_null: number; pk: number }[];
    const foreignKeys = this.db
      .prepare(`SELECT "from" AS column, "table" AS refTable, "to" AS refColumn FROM pragma_foreign_key_list(?)`)
      .all(table) as { column: string; refTable: string; refColumn: string }[];

    return {
      table,
      columns: columns.map((c) => ({
        name: c.name,
        type: c.type || "ANY",
        nullable: c.not_null === 0 && c.pk === 0,
        primaryKey: c.pk > 0,
        sensitive: isSensitive(c.name, this.config.maskPatterns),
      })),
      foreignKeys: foreignKeys.map((fk) => ({
        column: fk.column,
        references: `${fk.refTable}.${fk.refColumn}`,
      })),
    };
  }

  query(sql: string): QueryResult {
    const named = [...referencedIdentifiers(sql)].filter((id) => this.sensitiveColumns.has(id));
    if (named.length > 0) {
      // Naming a sensitive column would let a query filter, join or compute on it
      // (WHERE password LIKE 'a%'), which leaks it even if the output is masked.
      throw new QueryRejectedError(
        `Query references sensitive column(s): ${named.join(", ")}. ` +
          "They can only appear masked through SELECT *.",
      );
    }

    const statement = prepareReadOnly(this.db, sql, this.config.maxQueryLength);
    const columns = statement.columns();
    const masked = columns.map(
      (c) =>
        isSensitive(c.name, this.config.maskPatterns) ||
        (c.column !== null && isSensitive(c.column, this.config.maskPatterns)),
    );

    const rows: unknown[][] = [];
    let truncated = false;
    // iterate() streams rows, so a huge result is cut off without loading it all.
    for (const row of statement.raw(true).iterate() as Iterable<unknown[]>) {
      if (rows.length === this.config.maxRows) {
        truncated = true;
        break;
      }
      rows.push(row.map((value, i) => (masked[i] ? MASK : serialize(value))));
    }

    return {
      columns: columns.map((c) => c.name),
      rows,
      rowCount: rows.length,
      truncated,
      maskedColumns: columns.filter((_, i) => masked[i]).map((c) => c.name),
    };
  }

  private findSensitiveColumns(): Set<string> {
    const names = new Set<string>();
    for (const { name } of this.listTables()) {
      const columns = this.db.prepare(`SELECT name FROM pragma_table_info(?)`).all(name) as { name: string }[];
      for (const column of columns) {
        if (isSensitive(column.name, this.config.maskPatterns)) names.add(column.name.toLowerCase());
      }
    }
    return names;
  }
}

function serialize(value: unknown): unknown {
  if (Buffer.isBuffer(value)) return `<blob ${value.length} bytes>`;
  if (typeof value === "bigint") return value.toString();
  return value;
}
