import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().default('postgres://xerp:xerp@localhost:5432/xerp'),
  JWT_SECRET: z.string().default('dev-only-secret-change-me-before-production-00'),
  SECRETS_KEY: z.string().min(16).optional(),
  PUBLIC_URL: z.string().url().default('http://localhost:5173'),
  LICENSE_PUBLIC_KEY: z.string().optional(),
  LICENSE_PUBLIC_KEY_FILE: z.string().optional(),
  STORAGE_DIR: z.string().default('./data/files'),
  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(500).default(25),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('xERP <no-reply@localhost>'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().default(30),
  BOOTSTRAP_ADMIN_EMAIL: z.string().email().optional(),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().optional(),
  /** Lets webhooks and connectors reach private/loopback addresses and plain http (on-premise targets, tests). Off by default (SSRF protection). */
  OUTBOUND_ALLOW_PRIVATE: z.enum(['true', 'false']).default('false'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

const refined = schema.superRefine((c, ctx) => {
  if (c.NODE_ENV === 'production' && (c.JWT_SECRET.length < 32 || c.JWT_SECRET.startsWith('dev-only'))) {
    ctx.addIssue({ code: 'custom', path: ['JWT_SECRET'], message: 'set a strong JWT_SECRET (>= 32 chars) in production' });
  }
});

export type AppConfig = z.infer<typeof schema>;

/** Validates environment variables once, at startup. Fails fast on invalid configuration. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return refined.parse(env);
}
