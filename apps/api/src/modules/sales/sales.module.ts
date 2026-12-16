import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { InvModule } from '../inv/inv.module';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { CommissionsService } from './commissions.service';
import { SalesOrdersService } from './orders.service';
import { SalesPricingService } from './pricing.service';
import { SalesQuotesService } from './quotes.service';
import { QuotesController, SalesOrdersController, SalesPricingController } from './sales.controller';

@Module({
  imports: [ArModule, InvModule, MasterdataModule, PlatformModule, WorkflowModule],
  controllers: [QuotesController, SalesOrdersController, SalesPricingController],
  providers: [SalesPricingService, SalesQuotesService, SalesOrdersService, CommissionsService],
  exports: [SalesPricingService, SalesQuotesService, SalesOrdersService],
})
export class SalesModule {}
