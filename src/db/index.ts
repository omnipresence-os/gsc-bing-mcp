import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";
import { log } from "../log.js";

export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number | null }>;
  end?(): Promise<void>;
}

export function createPool(databaseUrl: string, opts: { max?: number; connectTimeoutMs?: number } = {}): Db {
  const ssl = /sslmode=require/.test(databaseUrl) ? { rejectUnauthorized: false } : undefined;
  const pool = new pg.Pool({ connectionString: databaseUrl, max: opts.max ?? 10, ssl, connectionTimeoutMillis: opts.connectTimeoutMs ?? 10000 });
  pool.on("error", (e) => log("error", "db_pool_error", { error: e.name, message: e.message }));
  return pool as unknown as Db;
}

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

export function loadMigrations(dir = MIGRATIONS_DIR): { id: string; sql: string }[] {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => ({ id: f.replace(/\.sql$/, ""), sql: fs.readFileSync(path.join(dir, f), "utf8") }));
}

/** Apply pending migrations in order. Idempotent. */
export async function migrate(db: Db): Promise<string[]> {
  await db.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  );
  const done = new Set((await db.query<{ id: string }>("SELECT id FROM schema_migrations")).rows.map((r) => r.id));
  const applied: string[] = [];
  for (const m of loadMigrations()) {
    if (done.has(m.id)) continue;
    const statements = m.sql
      .split(/;\s*(?:\r?\n|$)/)
      .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
      .filter(Boolean);
    for (const s of statements) await db.query(s);
    await db.query("INSERT INTO schema_migrations (id) VALUES ($1)", [m.id]);
    applied.push(m.id);
    log("info", "migration_applied", { id: m.id });
  }
  return applied;
}
