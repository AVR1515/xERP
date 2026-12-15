import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { TermsController } from './terms.controller';
import { TermsService } from './terms.service';
import { DedupeController } from './dedupe.controller';
import { DedupeService } from './dedupe.service';
import { ImportController } from './import.controller';
import { ImportService } from './import.service';
import { PartiesController } from './parties.controller';
import { PartiesService } from './parties.service';

@Module({ controllers: [PartiesController, CatalogController, TermsController, ImportController, DedupeController],
  providers: [PartiesService, CatalogService, TermsService, ImportService, DedupeService],
  exports: [PartiesService, CatalogService, TermsService] })
export class MasterdataModule {}
