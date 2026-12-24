import { Module } from '@nestjs/common';
import { SalesModule } from '../sales/sales.module';
import { EdiController } from './edi.controller';
import { EdiService } from './edi.service';

@Module({ imports: [SalesModule], controllers: [EdiController], providers: [EdiService], exports: [EdiService] })
export class EdiModule {}
