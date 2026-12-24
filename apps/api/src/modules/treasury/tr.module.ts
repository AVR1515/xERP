import { Module } from '@nestjs/common';
import { GlModule } from '../gl/gl.module';
import { TrController } from './tr.controller';
import { TrService } from './tr.service';

@Module({ imports: [GlModule], controllers: [TrController], providers: [TrService], exports: [TrService] })
export class TrModule {}
