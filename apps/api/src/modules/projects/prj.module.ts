import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { PrjController } from './prj.controller';
import { PrjService } from './prj.service';

@Module({ imports: [ArModule], controllers: [PrjController], providers: [PrjService], exports: [PrjService] })
export class PrjModule {}
