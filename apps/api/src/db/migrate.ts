import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { loadConfig } from '../config';
import { createPool } from './pool';

/**
 * Minimal forward-only SQL migration runner.
 * Files in ./migrations named NNNN_name.sql are applied in order, once, inside a transaction.
 * Each file may include a "-- down" marker; SQL after it is the reverse migration (used by tests/rollback).
 */
export async function migrate(pool: Pool, dir = join(__dirname, 'migrations')): Promise<string[]> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
  );
  const applied = new Set(
    (await pool.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map(
      (r) => r.name,
    ),
  );
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const up = readFileSync(join(dir, file), 'utf8').split(/^-- down\s*$/m)[0] ?? '';
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(up);
      await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      ran.push(file);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
  return ran;
}

export async function rollbackAll(pool: Pool, dir = join(__dirname, 'migrations')): Promise<void> {
  const reg = await pool.query("SELECT to_regclass('schema_migrations') AS t");
  const applied = new Set<string>(
    reg.rows[0].t
      ? (await pool.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map(
          (r) => r.name,
        )
      : [],
  );
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql') && applied.has(f))
    .sort()
    .reverse();
  for (const file of files) {
    const down = readFileSync(join(dir, file), 'utf8').split(/^-- down\s*$/m)[1];
    if (down) await pool.query(down);
  }
  await pool.query('DROP TABLE IF EXISTS schema_migrations');
}

if (require.main === module) {
  const pool = createPool(loadConfig().DATABASE_URL);
  migrate(pool)
    .then((ran) => console.log(ran.length ? `Applied: ${ran.join(', ')}` : 'Database up to date'))
    .then(() => pool.end())
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
