import { Module } from '@nestjs/common';
import { PR_PACK } from './pr.pack';
import { PackReportsService } from './pack-reports.service';
import { PacksController } from './packs.controller';
import { PACKS, PacksService } from './packs.service';
import { US_PACK } from './us.pack';

/** Adding a country = writing one `CountryPack` file and listing it here. */
@Module({ controllers: [PacksController], providers: [{ provide: PACKS, useValue: [US_PACK, PR_PACK] }, PacksService, PackReportsService], exports: [PacksService, PackReportsService] })
export class PacksModule {}
