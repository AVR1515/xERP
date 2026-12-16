import { Module } from '@nestjs/common';
import { GlModule } from '../gl/gl.module';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { InvController } from './inv.controller';
import { AvailabilityService } from './availability.service';
import { CountsService } from './counts.service';
import { InvGlController } from './inv-gl.controller';
import { InvGlService } from './inv-gl.service';
import { InvService } from './inv.service';
import { StockControlController } from './stockcontrol.controller';
import { ValuationService } from './valuation.service';

@Module({ imports: [MasterdataModule, PlatformModule, GlModule], controllers: [InvController, StockControlController, InvGlController], providers: [InvService, ValuationService, AvailabilityService, CountsService, InvGlService], exports: [InvService, ValuationService, InvGlService, AvailabilityService] })
export class InvModule {}
