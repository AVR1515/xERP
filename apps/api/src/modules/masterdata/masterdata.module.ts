import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { PartiesController } from './parties.controller';
import { PartiesService } from './parties.service';

@Module({ controllers: [PartiesController, CatalogController], providers: [PartiesService, CatalogService], exports: [PartiesService, CatalogService] })
export class MasterdataModule {}
