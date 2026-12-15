import { Pool } from 'pg';

export function createPool(connectionString: string): Pool {
  const pool = new Pool({ connectionString, max: 10 });
  // An idle client can be terminated by the server (restart, failover). Without a listener that would crash the process;
  // the pool discards the broken client and opens a new one on demand.
  pool.on('error', (err) => console.error(JSON.stringify({ level: 'warn', msg: 'idle database client error', err: err.message })));
  return pool;
}
