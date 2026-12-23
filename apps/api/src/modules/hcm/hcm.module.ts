import { Module } from '@nestjs/common';
import { AttendanceService } from './attendance.service';
import { HcmAttendanceController, HcmController, HcmLeaveController, HcmPayrollController, HcmTalentController, HcmExpenseController, HcmPortalController } from './hcm.controller';
import { HcmService } from './hcm.service';
import { GlModule } from '../gl/gl.module';
import { PayrollAccountingService } from './payroll-accounting.service';
import { ExpenseService } from './expense.service';
import { PortalService } from './portal.service';
import { TalentService } from './talent.service';
import { PayrollService } from './payroll.service';
import { LeaveService } from './leave.service';

@Module({ imports: [GlModule], controllers: [HcmController, HcmLeaveController, HcmAttendanceController, HcmPayrollController, HcmTalentController, HcmExpenseController, HcmPortalController], providers: [HcmService, LeaveService, AttendanceService, PayrollService, PayrollAccountingService, TalentService, ExpenseService, PortalService], exports: [HcmService, LeaveService, AttendanceService, PayrollService, PayrollAccountingService, TalentService, ExpenseService, PortalService] })
export class HcmModule {}
