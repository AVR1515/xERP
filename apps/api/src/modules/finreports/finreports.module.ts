import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { FinReportsController } from './finreports.controller';
import { FinReportsService } from './finreports.service';

@Module({ imports: [ArModule], controllers: [FinReportsController], providers: [FinReportsService] })
export class FinReportsModule {}
