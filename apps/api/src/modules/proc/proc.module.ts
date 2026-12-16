import { Module } from '@nestjs/common';
import { ApModule } from '../ap/ap.module';
import { GlModule } from '../gl/gl.module';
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
import { PortalService } from './portal.service';
import { VendorsService } from './vendors.service';
import { MatchingService } from './matching.service';
import { AgreementsController, MatchingController, PortalController, PurchaseOrdersController, ReceivingController, RfqController, VendorsController } from './sourcing.controller';

@Module({
  imports: [ApModule, GlModule, InvModule, MasterdataModule, PlatformModule, WorkflowModule],
  controllers: [RequisitionsController, RfqController, PurchaseOrdersController, AgreementsController, ReceivingController, MatchingController, PortalController, VendorsController],
  providers: [RequisitionsService, RfqService, PurchaseOrdersService, AgreementsService, ReceivingService, MatchingService, PortalService, VendorsService],
  exports: [RequisitionsService, RfqService, PurchaseOrdersService, AgreementsService],
})
export class ProcModule {}
