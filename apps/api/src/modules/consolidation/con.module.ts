import { Module } from '@nestjs/common';
import { LocaleModule } from '../locale/locale.module';
import { ConController } from './con.controller';
import { ConService } from './con.service';

@Module({ imports: [LocaleModule], controllers: [ConController], providers: [ConService], exports: [ConService] })
export class ConModule {}
