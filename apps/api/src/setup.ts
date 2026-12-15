import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { contextMiddleware } from './common/request-context';
import { GlobalExceptionFilter } from './errors';

export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
  app.use(contextMiddleware);
  app.useGlobalFilters(new GlobalExceptionFilter());
  const doc = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('xERP API').setVersion('0.0.1').build(),
  );
  SwaggerModule.setup('docs', app, doc);
}
