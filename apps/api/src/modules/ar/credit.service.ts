import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';

const D = (v: unknown) => new Decimal(String(v ?? 0));

@Injectable()
export class CreditService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  async get(companyId: string, customerId: string) {
    const r = (await this.q('SELECT credit_limit, on_hold, hold_reason FROM ar_credit_limits WHERE company_id = $1 AND customer_id = $2', [companyId, customerId]))[0];
    return { customerId, creditLimit: r?.credit_limit === null || r === undefined ? null : D(r.credit_limit).toFixed(), onHold: r?.on_hold ?? false, holdReason: r?.hold_reason ?? null };
  }
  async set(companyId: string, userId: string, customerId: string, i: { creditLimit?: string | null; onHold?: boolean; holdReason?: string | null }) {
    const c = (await this.q('SELECT is_customer FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [customerId, companyId]))[0];
    if (!c) throw new NotFoundException('Customer not found');
    if (!c.is_customer) throw new BadRequestException('The party is not flagged as a customer');
    const cur = await this.get(companyId, customerId);
    const next = { creditLimit: i.creditLimit === undefined ? cur.creditLimit : i.creditLimit, onHold: i.onHold ?? cur.onHold, holdReason: i.holdReason === undefined ? cur.holdReason : i.holdReason };
    await this.pool.query(`INSERT INTO ar_credit_limits (company_id, customer_id, credit_limit, on_hold, hold_reason, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (company_id, customer_id) DO UPDATE SET credit_limit = $3, on_hold = $4, hold_reason = $5, updated_by = $6, updated_at = now()`, [companyId, customerId, next.creditLimit, next.onHold, next.onHold ? next.holdReason : null, userId]);
    await this.audit.record({ entity: 'ar_credit_limit', entityId: customerId, action: 'update', before: cur, after: next, companyId });
    return this.get(companyId, customerId);
  }
  /** Exposure in company base currency: open invoices/debit notes minus open credit notes and unapplied receipts. */
  async exposure(companyId: string, customerId: string) {
    const docs = (await this.q(`SELECT COALESCE(SUM(CASE WHEN kind = 'credit_note' THEN -(total - amount_applied) ELSE (total - amount_applied) END * exchange_rate), 0) AS v FROM ar_documents WHERE company_id = $1 AND customer_id = $2 AND status = 'posted' AND deleted_at IS NULL`, [companyId, customerId]))[0].v;
    const rc = (await this.q(`SELECT COALESCE(SUM((amount - amount_applied) * exchange_rate), 0) AS v FROM ar_receipts WHERE company_id = $1 AND customer_id = $2 AND status = 'posted'`, [companyId, customerId]))[0].v;
    return D(docs).minus(D(rc));
  }
  /** Would issuing `extra` (base currency) to this customer be allowed? */
  async check(companyId: string, customerId: string, extra: Decimal.Value = 0) {
    const lim = await this.get(companyId, customerId);
    const exposure = await this.exposure(companyId, customerId);
    const after = exposure.plus(extra);
    const enforce = ((await this.q('SELECT credit_enforcement FROM ar_collection_settings WHERE company_id = $1', [companyId]))[0]?.credit_enforcement ?? true) as boolean;
    const available = lim.creditLimit === null ? null : D(lim.creditLimit).minus(exposure);
    let reason: string | null = null;
    if (lim.onHold) reason = `The customer is on credit hold${lim.holdReason ? `: ${lim.holdReason}` : ''}`;
    else if (lim.creditLimit !== null && after.gt(lim.creditLimit)) reason = `Credit limit exceeded: exposure ${after.toFixed(2)} would exceed the limit of ${D(lim.creditLimit).toFixed(2)}`;
    return { ...lim, exposure: exposure.toFixed(), available: available?.toFixed() ?? null, enforced: enforce, allowed: !reason || !enforce, reason };
  }
}
