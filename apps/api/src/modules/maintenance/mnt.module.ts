import { Module } from '@nestjs/common';
import { GlModule } from '../gl/gl.module';
import { InvModule } from '../inv/inv.module';
import { MntController } from './mnt.controller';
import { MntService } from './mnt.service';

@Module({ imports: [InvModule, GlModule], controllers: [MntController], providers: [MntService], exports: [MntService] })
export class MntModule {}
