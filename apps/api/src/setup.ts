import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { raw } from 'express';
import { loadConfig } from './config';
import { contextMiddleware } from './common/request-context';
import { GlobalExceptionFilter } from './errors';

export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
  app.use(contextMiddleware);
  // File uploads arrive as the raw request body (any non-JSON content type).
  app.use('/api/v1/records', raw({ type: (req) => req.method === 'POST' && /\/attachments(\?|$)/.test(req.url ?? '') && !String(req.headers['content-type'] ?? '').includes('json'), limit: `${loadConfig().MAX_UPLOAD_MB}mb` }));
  // Bulk-import files (CSV/XLSX) are raw bodies too.
  app.use('/api/v1/data/imports', raw({ type: (req) => req.method === 'POST' && /\/preview(\?|$)/.test(req.url ?? ''), limit: `${loadConfig().MAX_UPLOAD_MB}mb` }));
  app.useGlobalFilters(new GlobalExceptionFilter());
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('xERP API').setVersion('0.0.1').build(),
  );
  SwaggerModule.setup('docs', app, doc);
}
