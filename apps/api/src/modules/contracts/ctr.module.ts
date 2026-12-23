import { Module } from '@nestjs/common';
import { ArModule } from '../ar/ar.module';
import { CtrController } from './ctr.controller';
import { CtrService } from './ctr.service';

@Module({ imports: [ArModule], controllers: [CtrController], providers: [CtrService], exports: [CtrService] })
export class CtrModule {}
