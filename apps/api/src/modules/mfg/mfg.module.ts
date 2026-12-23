import { Module } from '@nestjs/common';
import { InvModule } from '../inv/inv.module';
import { MfgController, MfgOrderController } from './mfg.controller';
import { MfgService } from './mfg.service';
import { OrderService } from './order.service';

@Module({ imports: [InvModule], controllers: [MfgController, MfgOrderController], providers: [MfgService, OrderService], exports: [MfgService, OrderService] })
export class MfgModule {}
