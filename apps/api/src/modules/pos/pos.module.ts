import { Module } from '@nestjs/common';
import { GlModule } from '../gl/gl.module';
import { InvModule } from '../inv/inv.module';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { SalesModule } from '../sales/sales.module';
import { PosController } from './pos.controller';
import { PosService } from './pos.service';

@Module({ imports: [GlModule, InvModule, MasterdataModule, PlatformModule, SalesModule], controllers: [PosController], providers: [PosService], exports: [PosService] })
export class PosModule {}
