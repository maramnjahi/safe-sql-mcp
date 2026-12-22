export interface Config {
  databasePath: string;
  maxRows: number;
  maxQueryLength: number;
  /** The safe copy lives in memory, so larger databases are refused instead of exhausting it. */
  maxDatabaseMb: number;
  /** Lower-case substrings; a column whose name contains one is treated as sensitive. */
  maskPatterns: string[];
}

export const DEFAULT_MASK_PATTERNS = ["password", "passwd", "secret", "token", "api_key", "apikey", "email", "phone", "ssn"];

const USAGE = "Usage: safe-sql-mcp --db <path> [--max-rows 200] [--max-query-length 5000] [--max-db-mb 256] [--mask password,email,...]";

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = {}): Config {
  const options = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key?.startsWith("--")) throw new Error(`Unexpected argument "${key}". ${USAGE}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for ${key}. ${USAGE}`);
    options.set(key.slice(2), value);
    i++;
  }

  const databasePath = options.get("db") ?? env.SAFE_SQL_DB;
  if (!databasePath) throw new Error(`A database path is required. ${USAGE}`);

  const mask = options.get("mask") ?? env.SAFE_SQL_MASK;
  return {
    databasePath,
    maxRows: positiveInt(options.get("max-rows") ?? env.SAFE_SQL_MAX_ROWS, 200, "max-rows"),
    maxQueryLength: positiveInt(options.get("max-query-length"), 5000, "max-query-length"),
    maxDatabaseMb: positiveInt(options.get("max-db-mb"), 256, "max-db-mb"),
    maskPatterns: mask
      ? mask.split(",").map((p) => p.trim().toLowerCase()).filter(Boolean)
      : DEFAULT_MASK_PATTERNS,
  };
}

function positiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`--${name} must be a positive integer, got "${raw}".`);
  return value;
}
