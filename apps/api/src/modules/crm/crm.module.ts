import { Module } from '@nestjs/common';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { CrmController } from './crm.controller';
import { CrmService } from './crm.service';

@Module({ imports: [MasterdataModule], controllers: [CrmController], providers: [CrmService], exports: [CrmService] })
export class CrmModule {}
