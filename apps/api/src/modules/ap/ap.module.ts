import { Module } from '@nestjs/common';
import { GlModule } from '../gl/gl.module';
import { LocaleModule } from '../locale/locale.module';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { TaxModule } from '../tax/tax.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { ApController } from './ap.controller';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { ApService } from './ap.service';

@Module({ imports: [GlModule, LocaleModule, MasterdataModule, PlatformModule, TaxModule, WorkflowModule], controllers: [ApController, PaymentsController], providers: [ApService, PaymentsService], exports: [ApService, PaymentsService] })
export class ApModule {}
