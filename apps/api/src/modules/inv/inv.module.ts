import { Module } from '@nestjs/common';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { InvController } from './inv.controller';
import { InvService } from './inv.service';
import { ValuationService } from './valuation.service';

@Module({ imports: [MasterdataModule, PlatformModule], controllers: [InvController], providers: [InvService, ValuationService], exports: [InvService, ValuationService] })
export class InvModule {}
