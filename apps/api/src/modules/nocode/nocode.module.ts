import { Module } from '@nestjs/common';
import { WorkflowModule } from '../workflow/workflow.module';
import { NoCodeController } from './nocode.controller';
import { NoCodeService } from './nocode.service';

@Module({ imports: [WorkflowModule], controllers: [NoCodeController], providers: [NoCodeService], exports: [NoCodeService] })
export class NoCodeModule {}
