import { Module } from '@nestjs/common';
import { GlModule } from '../gl/gl.module';
import { BankController } from './bank.controller';
import { BankService } from './bank.service';

@Module({ imports: [GlModule], controllers: [BankController], providers: [BankService], exports: [BankService] })
export class BankModule {}
