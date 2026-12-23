import { Module } from '@nestjs/common';
import { GlModule } from '../gl/gl.module';
import { FaController } from './fa.controller';
import { FaService } from './fa.service';

@Module({ imports: [GlModule], controllers: [FaController], providers: [FaService], exports: [FaService] })
export class FaModule {}
