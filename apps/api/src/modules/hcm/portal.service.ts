import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../../db/db.module';
import type { AuthUser } from '../iam/iam.service';
import { maskSsn } from './hcm-rules';
import { HcmService } from './hcm.service';
import { LeaveService } from './leave.service';

type Row = Record<string, unknown>;
const CONTACT_KEYS = ['phone', 'personalEmail', 'addressLine1', 'addressLine2', 'city', 'state', 'postalCode'] as const;

/** Self-service view of the signed-in employee: everything returned here belongs to that employee only. */
@Injectable()
export class PortalService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly leave: LeaveService, private readonly hcm: HcmService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private async me(companyId: string, user: AuthUser) {
    const m = await this.leave.myEmployee(companyId, user.id);
    return m ? m.id : null;
  }
  async overview(companyId: string, user: AuthUser) {
    const id = await this.me(companyId, user);
    if (!id) return { linked: false as const };
    const e = (await this.q(`SELECT e.id, e.employee_number, e.first_name, e.last_name, e.preferred_name, e.work_email, e.personal_email, e.phone, e.address_line1, e.address_line2, e.city, e.state, e.postal_code, e.hire_date::text AS hire_date, e.status, e.ssn_last4, e.version,
      p.title AS position_title, d.name AS department_name, (m.first_name || ' ' || m.last_name) AS manager_name FROM hcm_employees e LEFT JOIN hcm_positions p ON p.id = e.position_id LEFT JOIN org_departments d ON d.id = e.department_id LEFT JOIN hcm_employees m ON m.id = e.manager_id WHERE e.id = $1`, [id]))[0]!;
    const { ssn_last4, ...rest } = e;
    const contract = (await this.q(`SELECT pay_type, base_amount::text AS base_amount, pay_frequency, weekly_hours::text AS weekly_hours FROM hcm_contracts WHERE employee_id = $1 AND status = 'active'`, [id]))[0] ?? null;
    const [balances, leaveReqs, tasks, reviews, training, expenses, stub] = await Promise.all([
      this.leave.balances(companyId, id),
      this.q(`SELECT count(*) FILTER (WHERE status = 'pending')::int AS pending, count(*) FILTER (WHERE status = 'approved' AND end_date >= current_date)::int AS upcoming FROM hcm_leave_requests WHERE employee_id = $1`, [id]),
      this.q(`SELECT id, title, due_date::text AS due_date, (due_date < current_date) AS overdue FROM hcm_onboarding_tasks WHERE employee_id = $1 AND status = 'pending' AND assignee_role = 'employee' ORDER BY due_date`, [id]),
      this.q(`SELECT r.id, c.name AS cycle_name, r.status FROM hcm_reviews r JOIN hcm_review_cycles c ON c.id = r.cycle_id WHERE r.employee_id = $1 AND c.status = 'open' AND r.status = 'pending'`, [id]),
      this.q(`SELECT c.code, c.name, t.expires_on::text AS expires_on FROM hcm_training_records t JOIN hcm_courses c ON c.id = t.course_id WHERE t.employee_id = $1 AND t.expires_on <= current_date + 60 AND NOT EXISTS (SELECT 1 FROM hcm_training_records n WHERE n.employee_id = t.employee_id AND n.course_id = t.course_id AND n.expires_on > t.expires_on) ORDER BY t.expires_on`, [id]),
      this.q(`SELECT count(*) FILTER (WHERE status IN ('draft', 'rejected'))::int AS open, count(*) FILTER (WHERE status = 'submitted')::int AS submitted, COALESCE(sum(total) FILTER (WHERE status = 'approved'), 0)::text AS awaiting_payment FROM hcm_expense_reports WHERE employee_id = $1`, [id]),
      this.paystubs(companyId, user).then((s) => s[0] ?? null),
    ]);
    return { linked: true as const, employee: { ...rest, ssn_masked: maskSsn(ssn_last4 as string | null) }, contract, leaveBalances: balances, leave: leaveReqs[0], onboardingTasks: tasks, pendingReviews: reviews, training, expenses: expenses[0], latestPayStub: stub };
  }
  /** Contact details only: name, pay, position, SSN and manager stay under HR control. */
  async updateContact(companyId: string, user: AuthUser, i: Partial<Record<(typeof CONTACT_KEYS)[number], string | null>> & { version: number }) {
    const id = await this.me(companyId, user);
    if (!id) throw new BadRequestException('Your user is not linked to an employee record');
    const patch: Record<string, unknown> & { version: number } = { version: i.version };
    for (const k of CONTACT_KEYS) if (i[k] !== undefined) patch[k] = i[k];
    await this.hcm.update(companyId, user, id, patch);
    return this.overview(companyId, user);
  }
  paystubs(companyId: string, user: AuthUser) {
    return this.me(companyId, user).then((id) => (!id ? [] : this.q(`SELECT l.id, r.run_number, r.pay_date::text AS pay_date, r.period_start::text AS period_start, r.period_end::text AS period_end, l.gross::text AS gross, l.net::text AS net, l.deductions_total::text AS deductions_total FROM hcm_pay_lines l JOIN hcm_pay_runs r ON r.id = l.run_id
      WHERE l.employee_id = $1 AND l.company_id = $2 AND r.status IN ('approved', 'paid') ORDER BY r.pay_date DESC LIMIT 60`, [id, companyId])));
  }
  async paystub(companyId: string, user: AuthUser, lineId: string) {
    const id = await this.me(companyId, user);
    const l = id ? (await this.q(`SELECT l.id, r.run_number, r.pay_date::text AS pay_date, r.period_start::text AS period_start, r.period_end::text AS period_end, l.regular_hours::text AS regular_hours, l.overtime_hours::text AS overtime_hours, l.other_earnings::text AS other_earnings, l.gross::text AS gross, l.net::text AS net, l.employee_taxes, l.deductions_total::text AS deductions_total,
      (SELECT COALESCE(sum(x.gross), 0)::text FROM hcm_pay_lines x JOIN hcm_pay_runs xr ON xr.id = x.run_id WHERE x.employee_id = l.employee_id AND xr.status IN ('approved', 'paid') AND to_char(xr.pay_date, 'YYYY') = to_char(r.pay_date, 'YYYY') AND xr.pay_date <= r.pay_date) AS ytd_gross
      FROM hcm_pay_lines l JOIN hcm_pay_runs r ON r.id = l.run_id WHERE l.id = $1 AND l.employee_id = $2 AND l.company_id = $3 AND r.status IN ('approved', 'paid')`, [lineId, id, companyId]))[0] : null;
    if (!l) throw new NotFoundException('Pay stub not found');
    const deductions = await this.q('SELECT code, name, tax_treatment, amount::text AS amount FROM hcm_pay_line_deductions WHERE line_id = $1 ORDER BY code', [lineId]);
    return { ...l, deductions };
  }
}
