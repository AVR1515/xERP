import createClient from 'openapi-fetch';
import type { paths } from './schema';

/** Typed API client generated from the backend OpenAPI document (`pnpm --filter @xerp/web gen:api`). */
export const api = createClient<paths>({ baseUrl: '' });
