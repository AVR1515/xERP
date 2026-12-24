import { Module } from '@nestjs/common';
import { SalesModule } from '../sales/sales.module';
import { ConnectorsService } from './connectors.service';
import { ConnectionsController, InboundController, WebhooksController } from './integrations.controller';
import { WebhooksService } from './webhooks.service';

@Module({ imports: [SalesModule], controllers: [WebhooksController, ConnectionsController, InboundController], providers: [WebhooksService, ConnectorsService], exports: [WebhooksService, ConnectorsService] })
export class IntegrationsModule {}
