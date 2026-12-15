import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { loadConfig } from './config';
import { DbModule } from './db/db.module';
import { AuditModule } from './modules/audit/audit.module';
import { LocaleModule } from './modules/locale/locale.module';
import { OrgModule } from './modules/org/org.module';
import { IamModule } from './modules/iam/iam.module';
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
    AuditModule,
    IamModule,
    OrgModule,
    LocaleModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
