import { Module } from '@nestjs/common';
import { MfgController } from './mfg.controller';
import { MfgService } from './mfg.service';

@Module({ controllers: [MfgController], providers: [MfgService], exports: [MfgService] })
export class MfgModule {}
