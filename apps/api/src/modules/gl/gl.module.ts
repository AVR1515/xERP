import { Module } from '@nestjs/common';
import { GlController } from './gl.controller';
import { PeriodsController } from './periods.controller';
import { PeriodsService } from './periods.service';
import { GlService } from './gl.service';

@Module({ controllers: [GlController, PeriodsController], providers: [GlService, PeriodsService], exports: [GlService, PeriodsService] })
export class GlModule {}
