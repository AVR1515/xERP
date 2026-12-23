import { Module } from '@nestjs/common';
import { SvcController } from './svc.controller';
import { SvcService } from './svc.service';

@Module({ controllers: [SvcController], providers: [SvcService], exports: [SvcService] })
export class SvcModule {}
