import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createPool } from '../db/pool';
import { loadConfig } from '../config';
import { migrate } from '../db/migrate';

export const ADMIN_EMAIL = 'admin@test.local';
export const ADMIN_PASSWORD = 'Admin-Password-123';

/** Boots the whole API against a throw-away database created from DATABASE_URL's server. */
export async function createTestApp() {
  const base = loadConfig().DATABASE_URL;
  const name = `xerp_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = createPool(base);
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(base);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.toString();
  process.env.BOOTSTRAP_ADMIN_EMAIL = ADMIN_EMAIL;
  process.env.BOOTSTRAP_ADMIN_PASSWORD = ADMIN_PASSWORD;
  process.env.LOG_LEVEL = 'fatal';
  process.env.PUBLIC_URL = 'http://app.test';

  const pool = createPool(url.toString());
  await migrate(pool);

  const { AppModule } = await import('../app.module');
  const { configureApp } = await import('../setup');
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app: INestApplication = mod.createNestApplication();
  configureApp(app);
  await app.init();

  return {
    app,
    pool,
    async close() {
      await app.close();
      await pool.end();
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
