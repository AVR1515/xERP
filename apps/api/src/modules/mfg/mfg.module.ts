import { Module } from '@nestjs/common';
import { GlModule } from '../gl/gl.module';
import { InvModule } from '../inv/inv.module';
import { ProcModule } from '../proc/proc.module';
import { MfgController, MfgCostingController, MfgMrpController, MfgOrderController } from './mfg.controller';
import { MfgService } from './mfg.service';
import { CostingService } from './costing.service';
import { MrpService } from './mrp.service';
import { OrderService } from './order.service';

@Module({ imports: [InvModule, ProcModule, GlModule], controllers: [MfgController, MfgOrderController, MfgMrpController, MfgCostingController], providers: [MfgService, OrderService, MrpService, CostingService], exports: [MfgService, OrderService, MrpService, CostingService] })
export class MfgModule {}
