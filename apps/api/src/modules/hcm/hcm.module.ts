import { Module } from '@nestjs/common';
import { AttendanceService } from './attendance.service';
import { HcmAttendanceController, HcmController, HcmLeaveController } from './hcm.controller';
import { HcmService } from './hcm.service';
import { LeaveService } from './leave.service';

@Module({ controllers: [HcmController, HcmLeaveController, HcmAttendanceController], providers: [HcmService, LeaveService, AttendanceService], exports: [HcmService, LeaveService, AttendanceService] })
export class HcmModule {}
