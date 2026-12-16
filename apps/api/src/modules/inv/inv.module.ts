import { Module } from '@nestjs/common';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { InvController } from './inv.controller';
import { AvailabilityService } from './availability.service';
import { CountsService } from './counts.service';
import { InvService } from './inv.service';
import { StockControlController } from './stockcontrol.controller';
import { ValuationService } from './valuation.service';

@Module({ imports: [MasterdataModule, PlatformModule], controllers: [InvController, StockControlController], providers: [InvService, ValuationService, AvailabilityService, CountsService], exports: [InvService, ValuationService] })
export class InvModule {}
