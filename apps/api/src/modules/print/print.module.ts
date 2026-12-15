import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { PrintController } from './print.controller';
import { PrintService } from './print.service';

@Module({ imports: [ArModule], controllers: [PrintController], providers: [PrintService], exports: [PrintService] })
export class PrintModule {}
