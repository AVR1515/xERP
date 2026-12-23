import { Module } from '@nestjs/common';
import { AttendanceService } from './attendance.service';
import { HcmAttendanceController, HcmController, HcmLeaveController, HcmPayrollController, HcmTalentController } from './hcm.controller';
import { HcmService } from './hcm.service';
import { GlModule } from '../gl/gl.module';
import { PayrollAccountingService } from './payroll-accounting.service';
import { TalentService } from './talent.service';
import { PayrollService } from './payroll.service';
import { LeaveService } from './leave.service';

@Module({ imports: [GlModule], controllers: [HcmController, HcmLeaveController, HcmAttendanceController, HcmPayrollController, HcmTalentController], providers: [HcmService, LeaveService, AttendanceService, PayrollService, PayrollAccountingService, TalentService], exports: [HcmService, LeaveService, AttendanceService, PayrollService, PayrollAccountingService, TalentService] })
export class HcmModule {}
