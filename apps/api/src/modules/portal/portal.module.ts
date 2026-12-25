import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module';
import { PortalController } from './portal.controller';
import { PortalService } from './portal.service';

@Module({ imports: [IamModule], controllers: [PortalController], providers: [PortalService] })
export class PortalHubModule {}
