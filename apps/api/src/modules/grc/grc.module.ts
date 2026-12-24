import { Module } from '@nestjs/common';
import { GrcController } from './grc.controller';
import { GrcService } from './grc.service';

@Module({ controllers: [GrcController], providers: [GrcService], exports: [GrcService] })
export class GrcModule {}
