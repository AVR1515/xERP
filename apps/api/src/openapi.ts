import 'reflect-metadata';
import { writeFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

/** Writes the OpenAPI document to the path given as argv[2] (used to generate the web client). */
async function main() {
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/ready'] });
  const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('xERP API').setVersion('0.0.1').build());
  writeFileSync(process.argv[2] ?? 'openapi.json', JSON.stringify(doc, null, 2));
  await app.close();
}
void main();
