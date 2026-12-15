import { Module } from '@nestjs/common';
import { LocaleModule } from '../locale/locale.module';
import { TaxController } from './tax.controller';
import { TaxProviderRegistry } from './tax-provider';
import { TaxService } from './tax.service';

@Module({ imports: [LocaleModule], controllers: [TaxController], providers: [TaxService, TaxProviderRegistry], exports: [TaxService, TaxProviderRegistry] })
export class TaxModule {}
