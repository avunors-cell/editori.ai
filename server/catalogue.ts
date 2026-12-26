import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { mode, root } from "./storage";

const {
  EDITORI_DATABASE_URL: databaseUrl,
  EDITORI_SUPABASE_URL: authUrl,
  EDITORI_SUPABASE_KEY: authKey,
} = process.env;
if (
  [databaseUrl, authUrl, authKey].some(Boolean) &&
  ![databaseUrl, authUrl, authKey].every(Boolean)
)
  throw Error(
    "Configure the Postgres URL, Supabase project URL and publishable key together.",
  );

export const managed = Boolean(databaseUrl);
export const supabaseSettings = managed
  ? { url: authUrl!, key: authKey! }
  : null;
mkdirSync(root, { recursive: true });
export const sqlite = managed
  ? null
  : new DatabaseSync(join(root, mode + ".sqlite"));
const pgClient = databaseUrl
  ? new pg.Client({
      connectionString: databaseUrl,
      ssl: {
        rejectUnauthorized: true,
        ca: process.env.EDITORI_DATABASE_CA_FILE
          ? readFileSync(process.env.EDITORI_DATABASE_CA_FILE)
          : undefined,
      },
      connectionTimeoutMillis: 10000,
      statement_timeout: 10000,
      query_timeout: 12000,
      keepAlive: true,
    })
  : null;
if (pgClient) {
  pgClient.on("error", () => {
    console.error(
      "Lost the catalogue connection. Restart the media coordinator.",
    );
    process.exit(1);
  });
  await pgClient.connect();
  try {
    await pgClient.query("SET search_path TO editori_runtime, pg_catalog");
    const { rows } = await pgClient.query(
      "SELECT pg_try_advisory_lock(1912331042, 1) AS acquired",
    );
    if (!rows[0]?.acquired)
      throw Error("A coordinator already owns this catalogue.");
  } catch (error) {
    await pgClient.end();
    throw error;
  }
}

export const db = {
  async query<T = any>(
    sql: string,
    ...args: (string | number | null | Uint8Array)[]
  ): Promise<T[]> {
    if (!pgClient) return sqlite!.prepare(sql).all(...args) as T[];
    let i = 0;
    return (
      await pgClient.query(
        sql.replaceAll("?", () => "$" + ++i),
        args,
      )
    ).rows;
  },
  async get<T = any>(
    sql: string,
    ...args: (string | number | null | Uint8Array)[]
  ) {
    return (await db.query<T>(sql, ...args))[0];
  },
  async run(sql: string, ...args: (string | number | null | Uint8Array)[]) {
    if (!pgClient) return Number(sqlite!.prepare(sql).run(...args).changes);
    let i = 0;
    return (
      await pgClient.query(
        sql.replaceAll("?", () => "$" + ++i),
        args,
      )
    ).rowCount;
  },
};

// A single Postgres session also holds the database-wide coordinator lock.
// Keep short catalogue mutations ordered across HTTP requests and broker events.
let pending: Promise<unknown> = Promise.resolve();
export function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation);
  pending = result.catch(() => {});
  return result;
}

export const json = (field: string, number = false) =>
  managed
    ? number
      ? "(body::jsonb ->> '" + field + "')::bigint"
      : "(body::jsonb ->> '" + field + "')"
    : "json_extract(body,'$." + field + "')";
