import { Module } from '@nestjs/common';
import { AttendanceService } from './attendance.service';
import { HcmAttendanceController, HcmController, HcmLeaveController, HcmPayrollController } from './hcm.controller';
import { HcmService } from './hcm.service';
import { GlModule } from '../gl/gl.module';
import { PayrollAccountingService } from './payroll-accounting.service';
import { PayrollService } from './payroll.service';
import { LeaveService } from './leave.service';

@Module({ imports: [GlModule], controllers: [HcmController, HcmLeaveController, HcmAttendanceController, HcmPayrollController], providers: [HcmService, LeaveService, AttendanceService, PayrollService, PayrollAccountingService], exports: [HcmService, LeaveService, AttendanceService, PayrollService, PayrollAccountingService] })
export class HcmModule {}
