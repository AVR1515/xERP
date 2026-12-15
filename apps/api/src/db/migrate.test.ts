import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { migrate, rollbackAll } from './migrate';

const name = `xerp_mig_${Date.now()}`;
const admin = new Pool({ connectionString: loadConfig().DATABASE_URL });
let pool: Pool;

describe('migrations', () => {
  beforeAll(async () => {
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(loadConfig().DATABASE_URL);
    url.pathname = `/${name}`;
    pool = new Pool({ connectionString: url.toString() });
  });
  afterAll(async () => {
    await pool.end();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  });

  it('applies up, is idempotent, and rolls back down to an empty schema', async () => {
    expect((await migrate(pool)).length).toBeGreaterThan(0);
    expect(await migrate(pool)).toEqual([]);
    expect((await pool.query('SELECT version FROM sys_instance')).rows[0].version).toBe('0.0.1');
    await rollbackAll(pool);
    const left = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
    expect(left.rows).toEqual([]);
  });
});
