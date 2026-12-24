import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { raw } from 'express';
import { loadConfig } from './config';
import { contextMiddleware } from './common/request-context';
import { GlobalExceptionFilter } from './errors';

export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
  app.use(contextMiddleware);
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => { res.setHeader('X-API-Version', '1'); next(); });
  // File uploads arrive as the raw request body (any non-JSON content type).
  app.use('/api/v1/records', raw({ type: (req) => req.method === 'POST' && /\/attachments(\?|$)/.test(req.url ?? '') && !String(req.headers['content-type'] ?? '').includes('json'), limit: `${loadConfig().MAX_UPLOAD_MB}mb` }));
  // Shop webhooks are verified against their exact bytes.
  app.use('/api/v1/connectors/inbound', raw({ type: () => true, limit: '2mb' }));
  // Bulk-import files (CSV/XLSX) are raw bodies too.
  app.use('/api/v1/data/imports', raw({ type: (req) => req.method === 'POST' && /\/preview(\?|$)/.test(req.url ?? ''), limit: `${loadConfig().MAX_UPLOAD_MB}mb` }));
  app.useGlobalFilters(new GlobalExceptionFilter());
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('xERP API').setVersion('1.0.0').setDescription('Public REST API v1. Authenticate with an API key (Authorization: Bearer xs_…) or an OAuth2 client-credentials token from POST /api/v1/oauth/token.').addBearerAuth().build(),
  );
  SwaggerModule.setup('docs', app, doc);
}
