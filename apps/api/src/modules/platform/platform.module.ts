import { Global, Module } from '@nestjs/common';
import { NumberingController } from './numbering.controller';
import { NumberingService } from './numbering.service';
import { PlatformController } from './platform.controller';
import { PlatformService } from './platform.service';

@Global()
@Module({ controllers: [PlatformController, NumberingController], providers: [PlatformService, NumberingService], exports: [PlatformService, NumberingService] })
export class PlatformModule {}
