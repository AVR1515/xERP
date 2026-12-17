import { Module } from '@nestjs/common';
import { DashboardsService } from './dashboards.service';
import { DashboardsController, ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({ controllers: [ReportsController, DashboardsController], providers: [ReportsService, DashboardsService], exports: [ReportsService, DashboardsService] })
export class ReportsModule {}
