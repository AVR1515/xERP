import { Module } from '@nestjs/common';
import { BudController } from './bud.controller';
import { BudService } from './bud.service';

@Module({ controllers: [BudController], providers: [BudService], exports: [BudService] })
export class BudModule {}
