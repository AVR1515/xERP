import { Module } from '@nestjs/common';
import { InvModule } from '../inv/inv.module';
import { ProcModule } from '../proc/proc.module';
import { MfgController, MfgMrpController, MfgOrderController } from './mfg.controller';
import { MfgService } from './mfg.service';
import { MrpService } from './mrp.service';
import { OrderService } from './order.service';

@Module({ imports: [InvModule, ProcModule], controllers: [MfgController, MfgOrderController, MfgMrpController], providers: [MfgService, OrderService, MrpService], exports: [MfgService, OrderService, MrpService] })
export class MfgModule {}
