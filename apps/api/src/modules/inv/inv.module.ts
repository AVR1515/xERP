import { Module } from '@nestjs/common';
import { MasterdataModule } from '../masterdata/masterdata.module';
import { PlatformModule } from '../platform/platform.module';
import { InvController } from './inv.controller';
import { InvService } from './inv.service';

@Module({ imports: [MasterdataModule, PlatformModule], controllers: [InvController], providers: [InvService], exports: [InvService] })
export class InvModule {}
