import { LocaleModule } from '../locale/locale.module';
import { PlatformModule } from '../platform/platform.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { Module } from '@nestjs/common';
import { GlController } from './gl.controller';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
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
import { YearCloseController } from './year-close.controller';
import { YearCloseService } from './year-close.service';
import { GlService } from './gl.service';
import { BooksService } from './books.service';
import { CloseService } from './close.service';
import { CloseController } from './close.controller';

@Module({ imports: [LocaleModule, PlatformModule, WorkflowModule], controllers: [GlController, PeriodsController, JournalsController, PostingController, RecurringController, RevaluationController, ReportsController, YearCloseController, CloseController], providers: [BooksService, CloseService, GlService, PeriodsService, JournalsService, PostingService, RecurringService, RevaluationService, ReportsService, YearCloseService], exports: [GlService, PeriodsService, JournalsService, PostingService] })
export class GlModule {}
