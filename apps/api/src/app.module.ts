import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { loadConfig } from './config';
import { DbModule } from './db/db.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: loadConfig().LOG_LEVEL,
        redact: ['req.headers.authorization', 'req.headers.cookie'],
      },
    }),
    DbModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
