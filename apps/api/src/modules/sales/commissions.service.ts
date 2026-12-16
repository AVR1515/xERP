import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { type Plan, type Tier, commission, tierErrors } from './sales-rules';

export interface PlanIn { name: string; kind: 'flat' | 'tiered'; rate?: string; tiers?: Tier[]; active?: boolean }
const COUNTED = ['approved', 'partially_delivered', 'delivered', 'closed'];
const asPlan = (r: { kind: 'flat' | 'tiered'; rate: unknown; tiers: Tier[] }): Plan => ({ kind: r.kind, rate: String(r.rate), tiers: r.tiers });

/** Commissions: plans assigned to salespeople, earned on the net value of their approved orders in a period. */
@Injectable()
export class CommissionsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  listPlans(companyId: string) {
    return this.q(`SELECT p.id, p.name, p.kind, p.rate, p.tiers, p.active, (SELECT count(*)::int FROM sales_commission_assignments a WHERE a.plan_id = p.id) AS salespeople FROM sales_commission_plans p WHERE p.company_id = $1 ORDER BY p.name`, [companyId]);
  }
  private check(i: PlanIn) {
    if (i.kind === 'tiered') { const e = tierErrors(i.tiers ?? []); if (e.length) throw new BadRequestException(e.join('; ')); }
    else if (i.rate === undefined) throw new BadRequestException('A flat plan needs a rate');
  }
  async createPlan(companyId: string, user: AuthUser, i: PlanIn) {
    this.check(i);
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO sales_commission_plans (id, company_id, name, kind, rate, tiers, active) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.name, i.kind, i.kind === 'flat' ? i.rate : '0', JSON.stringify(i.kind === 'tiered' ? i.tiers : []), i.active ?? true]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A plan with that name already exists'); throw e; }
    await this.audit.record({ entity: 'sales_commission_plan', entityId: id, action: 'create', after: i, companyId, actor: { id: user.id, email: user.email } });
    return (await this.listPlans(companyId)).find((p) => p.id === id);
  }
  async updatePlan(companyId: string, user: AuthUser, id: string, i: Partial<PlanIn>) {
    const cur = (await this.q('SELECT name, kind, rate, tiers, active FROM sales_commission_plans WHERE id = $1 AND company_id = $2', [id, companyId]))[0];
    if (!cur) throw new NotFoundException('Commission plan not found');
    const n: PlanIn = { name: i.name ?? cur.name, kind: i.kind ?? cur.kind, rate: i.rate ?? String(cur.rate), tiers: i.tiers ?? cur.tiers, active: i.active ?? cur.active };
    this.check(n);
    await this.pool.query('UPDATE sales_commission_plans SET name = $2, kind = $3, rate = $4, tiers = $5, active = $6 WHERE id = $1', [id, n.name, n.kind, n.kind === 'flat' ? n.rate : '0', JSON.stringify(n.kind === 'tiered' ? n.tiers : []), n.active]);
    await this.audit.record({ entity: 'sales_commission_plan', entityId: id, action: 'update', before: cur, after: n, companyId, actor: { id: user.id, email: user.email } });
    return (await this.listPlans(companyId)).find((p) => p.id === id);
  }
  async assign(companyId: string, user: AuthUser, userId: string, planId: string | null) {
    if (planId === null) await this.pool.query('DELETE FROM sales_commission_assignments WHERE company_id = $1 AND user_id = $2', [companyId, userId]);
    else {
      if (!(await this.q('SELECT 1 FROM sales_commission_plans WHERE id = $1 AND company_id = $2 AND active', [planId, companyId])).length) throw new BadRequestException('Unknown or inactive plan');
      if (!(await this.q('SELECT 1 FROM iam_users WHERE id = $1 AND deleted_at IS NULL', [userId])).length) throw new BadRequestException('Unknown user');
      await this.pool.query('INSERT INTO sales_commission_assignments (company_id, user_id, plan_id) VALUES ($1,$2,$3) ON CONFLICT (company_id, user_id) DO UPDATE SET plan_id = EXCLUDED.plan_id', [companyId, userId, planId]);
    }
    await this.audit.record({ entity: 'sales_commission_assignment', entityId: userId, action: planId ? 'assign' : 'unassign', after: { planId }, companyId, actor: { id: user.id, email: user.email } });
    return this.assignments(companyId);
  }
  assignments(companyId: string) {
    return this.q(`SELECT a.user_id, u.email, a.plan_id, p.name AS plan_name FROM sales_commission_assignments a JOIN iam_users u ON u.id = a.user_id JOIN sales_commission_plans p ON p.id = a.plan_id WHERE a.company_id = $1 ORDER BY u.email`, [companyId]);
  }

  /** Statement for a period: net order value per salesperson (approved or later, not cancelled) and the commission their plan earns on it. */
  async statement(companyId: string, from: string, to: string) {
    const rows = await this.q(`SELECT o.salesperson_id, u.email, count(*)::int AS orders, COALESCE(sum(o.total), 0) AS base FROM sales_orders o JOIN iam_users u ON u.id = o.salesperson_id
      WHERE o.company_id = $1 AND o.deleted_at IS NULL AND o.status = ANY($4) AND o.order_date BETWEEN $2 AND $3 GROUP BY o.salesperson_id, u.email ORDER BY u.email`, [companyId, from, to, COUNTED]);
    const plans = new Map((await this.q(`SELECT a.user_id, p.id, p.name, p.kind, p.rate, p.tiers FROM sales_commission_assignments a JOIN sales_commission_plans p ON p.id = a.plan_id WHERE a.company_id = $1`, [companyId])).map((r) => [r.user_id as string, r]));
    const lines = rows.map((r) => {
      const p = plans.get(r.salesperson_id);
      const base = new Decimal(r.base).toFixed(2);
      return { salespersonId: r.salesperson_id as string, email: r.email as string, orders: r.orders as number, base, planId: p?.id ?? null, planName: p?.name ?? null, commission: p ? commission(asPlan(p), base) : '0.00' };
    });
    return { from, to, lines, totalBase: lines.reduce((a, l) => a.plus(l.base), new Decimal(0)).toFixed(2), totalCommission: lines.reduce((a, l) => a.plus(l.commission), new Decimal(0)).toFixed(2) };
  }
}
