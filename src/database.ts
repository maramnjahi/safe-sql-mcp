import BetterSqlite3, { type Database } from "better-sqlite3";
import { statSync } from "node:fs";
import type { Config } from "./config.js";
import { QueryRejectedError, isSensitive, prepareReadOnly, referencedIdentifiers } from "./guard.js";
import { MASK, buildSafeCopy, sourceColumns, sourceTables } from "./safe-copy.js";

export { MASK };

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
  /** The real database. Only fixed, internal statements run here, never the agent's SQL. */
  private readonly source: Database;
  /** What the agent queries: same tables, sensitive values already replaced. */
  private copy: Database;
  private copyVersion: number;
  private sensitiveColumns: Set<string>;

  constructor(private readonly config: Config) {
    this.source = new BetterSqlite3(config.databasePath, { readonly: true, fileMustExist: true });
    try {
      this.copyVersion = this.dataVersion();
      this.copy = this.build();
      this.sensitiveColumns = this.findSensitiveColumns();
    } catch (error) {
      this.source.close();
      throw error;
    }
  }

  close(): void {
    this.copy.close();
    this.source.close();
  }

  listTables(): { name: string; type: string }[] {
    this.refresh();
    return this.copy
      .prepare(`SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') ORDER BY name`)
      .all() as { name: string; type: string }[];
  }

  describeTable(table: string): TableDescription {
    const exists = this.listTables().some((t) => t.name === table);
    if (!exists) {
      throw new QueryRejectedError(`Unknown table or view: ${table}`);
    }
    const foreignKeys = this.source
      .prepare(`SELECT "from" AS column, "table" AS refTable, "to" AS refColumn FROM pragma_foreign_key_list(?)`)
      .all(table) as { column: string; refTable: string; refColumn: string }[];

    return {
      table,
      columns: sourceColumns(this.source, table, this.config.maskPatterns).map((c) => ({
        name: c.name,
        type: c.type || "ANY",
        nullable: !c.notNull && !c.primaryKey,
        primaryKey: c.primaryKey,
        sensitive: c.sensitive,
      })),
      foreignKeys: foreignKeys.map((fk) => ({
        column: fk.column,
        references: `${fk.refTable}.${fk.refColumn}`,
      })),
    };
  }

  query(sql: string): QueryResult {
    this.refresh();
    const named = [...referencedIdentifiers(sql)].filter((id) => this.sensitiveColumns.has(id));
    if (named.length > 0) {
      // This is a clear message for the agent, not the protection: filtering on "***" would
      // silently give a wrong answer. The protection is that the copy holds no secret.
      throw new QueryRejectedError(
        `Query references sensitive column(s): ${named.join(", ")}. ` +
          "They can only appear masked through SELECT *.",
      );
    }

    const statement = prepareReadOnly(this.copy, sql, this.config.maxQueryLength);
    const columns = statement.columns();
    const masked = columns.map(
      (c) => isSensitive(c.name, this.config.maskPatterns) || (c.column !== null && this.sensitiveColumns.has(c.column.toLowerCase())),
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

  /** Rebuilds the copy when another process has committed to the source since the last build. */
  private refresh(): void {
    const version = this.dataVersion();
    if (version === this.copyVersion) return;
    const next = this.build();
    this.copy.close();
    this.copy = next;
    this.copyVersion = version;
    this.sensitiveColumns = this.findSensitiveColumns();
  }

  /** SQLite changes this number whenever another connection modifies the database file. */
  private dataVersion(): number {
    return this.source.pragma("data_version", { simple: true }) as number;
  }

  private build(): Database {
    const megabytes = statSync(this.config.databasePath).size / 1024 / 1024;
    if (megabytes > this.config.maxDatabaseMb) {
      throw new Error(
        `Database is ${Math.ceil(megabytes)} MB, above the ${this.config.maxDatabaseMb} MB limit for the in-memory safe copy. ` +
          "Raise --max-db-mb or point the server at a reduced copy.",
      );
    }
    return buildSafeCopy(this.source, this.config.maskPatterns);
  }

  private findSensitiveColumns(): Set<string> {
    const names = sourceTables(this.source)
      .flatMap((table) => sourceColumns(this.source, table, this.config.maskPatterns))
      .filter((column) => column.sensitive)
      .map((column) => column.name.toLowerCase());
    return new Set(names);
  }
}

function serialize(value: unknown): unknown {
  if (Buffer.isBuffer(value)) return `<blob ${value.length} bytes>`;
  if (typeof value === "bigint") return value.toString();
  return value;
}
