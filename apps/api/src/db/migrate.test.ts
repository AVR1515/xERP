import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { migrate, rollbackAll } from './migrate';
import { createPool } from './pool';

const pool = createPool(loadConfig().DATABASE_URL);

describe('migrations', () => {
  beforeAll(async () => rollbackAll(pool));
  afterAll(async () => pool.end());

  it('applies up, is idempotent, and rolls back down', async () => {
    expect((await migrate(pool)).length).toBeGreaterThan(0);
    expect(await migrate(pool)).toEqual([]);
    const { rows } = await pool.query('SELECT version FROM sys_instance');
    expect(rows[0].version).toBe('0.0.1');
    await rollbackAll(pool);
    const t = await pool.query("SELECT to_regclass('sys_instance') AS t");
    expect(t.rows[0].t).toBeNull();
  });
});
