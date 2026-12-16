import { Module } from '@nestjs/common';
import { InvModule } from '../inv/inv.module';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { AgreementsService } from './agreements.service';
import { PurchaseOrdersService } from './orders.service';
import { RequisitionsController } from './requisitions.controller';
import { RequisitionsService } from './requisitions.service';
import { RfqService } from './rfq.service';
import { ReceivingService } from './receiving.service';
import { AgreementsController, PurchaseOrdersController, ReceivingController, RfqController } from './sourcing.controller';

@Module({
  imports: [InvModule, MasterdataModule, PlatformModule, WorkflowModule],
  controllers: [RequisitionsController, RfqController, PurchaseOrdersController, AgreementsController, ReceivingController],
  providers: [RequisitionsService, RfqService, PurchaseOrdersService, AgreementsService, ReceivingService],
  exports: [RequisitionsService, RfqService, PurchaseOrdersService, AgreementsService],
})
export class ProcModule {}
