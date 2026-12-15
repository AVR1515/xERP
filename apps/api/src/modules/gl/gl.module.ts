import { LocaleModule } from '../locale/locale.module';
import { PlatformModule } from '../platform/platform.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { Module } from '@nestjs/common';
import { GlController } from './gl.controller';
import { RecurringController } from './recurring.controller';
import { RecurringService } from './recurring.service';
import { RevaluationController } from './revaluation.controller';
import { RevaluationService } from './revaluation.service';
import { PostingController } from './posting.controller';
import { PostingService } from './posting.service';
import { JournalsController } from './journals.controller';
import { JournalsService } from './journals.service';
import { PeriodsController } from './periods.controller';
import { PeriodsService } from './periods.service';
import { GlService } from './gl.service';

@Module({ imports: [LocaleModule, PlatformModule, WorkflowModule], controllers: [GlController, PeriodsController, JournalsController, PostingController, RecurringController, RevaluationController], providers: [GlService, PeriodsService, JournalsService, PostingService, RecurringService, RevaluationService], exports: [GlService, PeriodsService, JournalsService, PostingService] })
export class GlModule {}
