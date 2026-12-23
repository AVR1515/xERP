import { Module } from '@nestjs/common';
import { InvModule } from '../inv/inv.module';
import { WmsController } from './wms.controller';
import { WmsService } from './wms.service';

@Module({ imports: [InvModule], controllers: [WmsController], providers: [WmsService], exports: [WmsService] })
export class WmsModule {}
