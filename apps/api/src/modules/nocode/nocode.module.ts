import { Module } from '@nestjs/common';
import { PluginsModule } from '../plugins/plugins.module';
import { WorkflowModule } from '../workflow/workflow.module';
import { NoCodeController } from './nocode.controller';
import { NoCodeService } from './nocode.service';

@Module({ imports: [WorkflowModule, PluginsModule], controllers: [NoCodeController], providers: [NoCodeService], exports: [NoCodeService] })
export class NoCodeModule {}
