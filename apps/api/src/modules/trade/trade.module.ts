import { Module } from '@nestjs/common';
import { InvModule } from '../inv/inv.module';
import { TradeController } from './trade.controller';
import { TradeService } from './trade.service';

@Module({ imports: [InvModule], controllers: [TradeController], providers: [TradeService], exports: [TradeService] })
export class TradeModule {}
