import { Global, Module } from '@nestjs/common';
import { CustomFieldsController } from './custom-fields.controller';
import { CustomFieldsService } from './custom-fields.service';
import { NumberingController } from './numbering.controller';
import { NumberingService } from './numbering.service';
import { PlatformController } from './platform.controller';
import { PlatformService } from './platform.service';

@Global()
@Module({ controllers: [PlatformController, NumberingController, CustomFieldsController],
  providers: [PlatformService, NumberingService, CustomFieldsService],
  exports: [PlatformService, NumberingService, CustomFieldsService] })
export class PlatformModule {}
