import { Module } from '@nestjs/common';
import { GlModule } from '../gl/gl.module';
import { LocaleModule } from '../locale/locale.module';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { TaxModule } from '../tax/tax.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { ArController } from './ar.controller';
import { ArService } from './ar.service';
import { CollectionsController } from './collections.controller';
import { CollectionsService } from './collections.service';
import { CreditService } from './credit.service';

@Module({ imports: [GlModule, LocaleModule, MasterdataModule, PlatformModule, TaxModule, WorkflowModule], controllers: [ArController, CollectionsController], providers: [ArService, CreditService, CollectionsService], exports: [ArService, CreditService, CollectionsService] })
export class ArModule {}
