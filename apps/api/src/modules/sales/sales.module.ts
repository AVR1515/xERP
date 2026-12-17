import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { InvModule } from '../inv/inv.module';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { CommissionsService } from './commissions.service';
import { FulfillmentService } from './fulfillment.service';
import { SalesPortalService } from './portal.service';
import { SalesInvoicingService } from './invoicing.service';
import { SalesOrdersService } from './orders.service';
import { SalesPricingService } from './pricing.service';
import { SalesQuotesService } from './quotes.service';
import { DeliveriesController, QuotesController, SalesOrdersController, SalesPricingController, SalesReturnsController, SalesPortalController } from './sales.controller';

@Module({
  imports: [ArModule, InvModule, MasterdataModule, PlatformModule, WorkflowModule],
  controllers: [QuotesController, SalesOrdersController, SalesPricingController, DeliveriesController, SalesReturnsController, SalesPortalController],
  providers: [SalesPricingService, SalesQuotesService, SalesOrdersService, CommissionsService, FulfillmentService, SalesInvoicingService, SalesPortalService],
  exports: [SalesPricingService, SalesQuotesService, SalesOrdersService, FulfillmentService, SalesInvoicingService],
})
export class SalesModule {}
