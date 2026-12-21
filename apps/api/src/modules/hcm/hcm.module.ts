import { Module } from '@nestjs/common';
import { AttendanceService } from './attendance.service';
import { HcmAttendanceController, HcmController, HcmLeaveController, HcmPayrollController } from './hcm.controller';
import { HcmService } from './hcm.service';
import { PayrollService } from './payroll.service';
import { LeaveService } from './leave.service';

@Module({ controllers: [HcmController, HcmLeaveController, HcmAttendanceController, HcmPayrollController], providers: [HcmService, LeaveService, AttendanceService, PayrollService], exports: [HcmService, LeaveService, AttendanceService, PayrollService] })
export class HcmModule {}
