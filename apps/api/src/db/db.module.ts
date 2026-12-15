import { Global, Module, OnApplicationShutdown, Inject } from '@nestjs/common';
import type { Pool } from 'pg';
import { loadConfig } from '../config';
import { createPool } from './pool';

export const PG_POOL = Symbol('PG_POOL');

@Global()
@Module({
  providers: [{ provide: PG_POOL, useFactory: () => createPool(loadConfig().DATABASE_URL) }],
  exports: [PG_POOL],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}
  async onApplicationShutdown() {
    await this.pool.end();
  }
}
