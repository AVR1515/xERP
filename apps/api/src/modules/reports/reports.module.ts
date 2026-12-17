import { Module } from '@nestjs/common';
import { DashboardsService } from './dashboards.service';
import { DashboardsController, ReportsController, SchedulesController, ReportInboxController } from './reports.controller';
import { SchedulesService } from './schedules.service';
import { IamModule } from '../iam/iam.module';
import { ReportsService } from './reports.service';

@Module({ imports: [IamModule], controllers: [ReportsController, DashboardsController, SchedulesController, ReportInboxController], providers: [ReportsService, DashboardsService, SchedulesService], exports: [ReportsService, DashboardsService] })
export class ReportsModule {}
