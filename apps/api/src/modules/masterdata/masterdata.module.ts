import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { TermsController } from './terms.controller';
import { TermsService } from './terms.service';
import { PartiesController } from './parties.controller';
import { PartiesService } from './parties.service';

@Module({ controllers: [PartiesController, CatalogController, TermsController],
  providers: [PartiesService, CatalogService, TermsService],
  exports: [PartiesService, CatalogService, TermsService] })
export class MasterdataModule {}
