import { LocaleModule } from '../locale/locale.module';
import { PlatformModule } from '../platform/platform.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { Module } from '@nestjs/common';
import { GlController } from './gl.controller';
import { JournalsController } from './journals.controller';
import { JournalsService } from './journals.service';
import { PeriodsController } from './periods.controller';
import { PeriodsService } from './periods.service';
import { GlService } from './gl.service';

@Module({ imports: [LocaleModule, PlatformModule, WorkflowModule], controllers: [GlController, PeriodsController, JournalsController], providers: [GlService, PeriodsService, JournalsService], exports: [GlService, PeriodsService, JournalsService] })
export class GlModule {}
