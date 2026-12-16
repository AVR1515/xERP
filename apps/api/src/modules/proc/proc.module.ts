import { Module } from '@nestjs/common';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { RequisitionsController } from './requisitions.controller';
import { RequisitionsService } from './requisitions.service';

@Module({ imports: [MasterdataModule, PlatformModule, WorkflowModule], controllers: [RequisitionsController], providers: [RequisitionsService], exports: [RequisitionsService] })
export class ProcModule {}
