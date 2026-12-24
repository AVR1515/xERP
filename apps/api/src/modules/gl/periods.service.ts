import { closeBlockers } from './close-checks';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { currentContext } from '../../common/request-context';
import { generatePeriods, postable, transition, type PeriodAction, type PeriodStatus } from './period-rules';

const COLS = 'id, fiscal_year_id, number, name, start_date, end_date, is_adjustment, status, changed_at';
const day = (v: Date | string) => (typeof v === 'string' ? v : v.toISOString().slice(0, 10));

@Injectable()
export class PeriodsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  async listYears(companyId: string) {
    const years = await this.q('SELECT id, code, start_date, end_date, status FROM gl_fiscal_years WHERE company_id = $1 ORDER BY start_date', [companyId]);
    const periods = await this.q(`SELECT ${COLS}, COALESCE((SELECT json_object_agg(m.module, m.status) FROM gl_period_modules m WHERE m.period_id = gl_periods.id), '{}'::json) AS modules FROM gl_periods WHERE company_id = $1 ORDER BY start_date, number`, [companyId]);
    return years.map((y) => ({ ...y, periods: periods.filter((p) => p.fiscal_year_id === y.id) }));
  }

  /** Creates a fiscal year with its periods. The start follows the company's fiscal-year start month unless given. */
  async createYear(companyId: string, i: { startYear: number; startMonth?: number; adjustmentPeriod?: boolean }) {
    const company = (await this.q('SELECT fiscal_year_start_month FROM org_companies WHERE id = $1', [companyId]))[0];
    const g = generatePeriods(i.startYear, i.startMonth ?? company.fiscal_year_start_month, !!i.adjustmentPeriod);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`gl_years:${companyId}`]);
      if ((await c.query('SELECT 1 FROM gl_fiscal_years WHERE company_id = $1 AND start_date <= $3 AND end_date >= $2', [companyId, g.start, g.end])).rowCount) throw new ConflictException('The fiscal year overlaps an existing one');
      const id = uuidv7();
      try { await c.query('INSERT INTO gl_fiscal_years (id, company_id, code, start_date, end_date) VALUES ($1,$2,$3,$4,$5)', [id, companyId, g.code, g.start, g.end]); }
      catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException(`Fiscal year ${g.code} already exists`); throw e; }
      for (const p of g.periods) await c.query('INSERT INTO gl_periods (id, company_id, fiscal_year_id, number, name, start_date, end_date, is_adjustment) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [uuidv7(), companyId, id, p.number, p.name, p.start, p.end, p.isAdjustment]);
      await this.audit.record({ entity: 'gl_fiscal_year', entityId: id, action: 'create', after: { code: g.code, start: g.start, end: g.end, periods: g.periods.length }, companyId }, c);
      await c.query('COMMIT');
      return (await this.listYears(companyId)).find((y) => y.id === id);
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }

  private async getPeriod(companyId: string, id: string) {
    const p = (await this.q(`SELECT p.${COLS.split(', ').join(', p.')}, y.status AS year_status FROM gl_periods p JOIN gl_fiscal_years y ON y.id = p.fiscal_year_id WHERE p.id = $1 AND p.company_id = $2`, [id, companyId]))[0];
    if (!p) throw new NotFoundException('Period not found');
    return p;
  }

  async act(companyId: string, id: string, action: PeriodAction) {
    const p = await this.getPeriod(companyId, id);
    const t = transition(p.status as PeriodStatus, action);
    if ('error' in t) throw new ConflictException(t.error);
    if (action === 'reopen' && p.year_status === 'closed') throw new ConflictException('The fiscal year is closed; its periods cannot be reopened');
    if (action === 'close') { const blockers = await closeBlockers(this.pool, companyId, id); if (blockers.length) throw new ConflictException(`The close checklist is incomplete: ${blockers.join('; ')}`); }
    if (action === 'close' && !p.is_adjustment) {
      // Periods close in order: an earlier regular period still open blocks closing a later one.
      const earlier = await this.q(`SELECT name FROM gl_periods WHERE company_id = $1 AND is_adjustment = false AND start_date < $2 AND status IN ('open', 'future') LIMIT 1`, [companyId, day(p.start_date)]);
      if (earlier.length) throw new ConflictException(`Close ${earlier[0].name} first`);
    }
    const r = await this.pool.query('UPDATE gl_periods SET status = $3, changed_by = $4, changed_at = now() WHERE id = $1 AND company_id = $2 AND status = $5', [id, companyId, t.to, currentContext()?.actor?.id ?? null, p.status]);
    if (!r.rowCount) throw new ConflictException('The period changed concurrently; retry');
    await this.audit.record({ entity: 'gl_period', entityId: id, action: `period_${action}`, before: { status: p.status }, after: { status: t.to, name: p.name }, companyId });
    return this.getPeriod(companyId, id);
  }

  async lockYear(companyId: string, yearId: string) {
    const y = (await this.q('SELECT id, status FROM gl_fiscal_years WHERE id = $1 AND company_id = $2', [yearId, companyId]))[0];
    if (!y) throw new NotFoundException('Fiscal year not found');
    const open = await this.q(`SELECT name FROM gl_periods WHERE fiscal_year_id = $1 AND status IN ('open', 'future') LIMIT 1`, [yearId]);
    if (open.length) throw new ConflictException(`Close ${open[0].name} (and all earlier periods) before locking the year`);
    await this.pool.query(`UPDATE gl_periods SET status = 'locked', changed_by = $2, changed_at = now() WHERE fiscal_year_id = $1 AND status <> 'locked'`, [yearId, currentContext()?.actor?.id ?? null]);
    await this.audit.record({ entity: 'gl_fiscal_year', entityId: yearId, action: 'lock', companyId });
    return (await this.listYears(companyId)).find((x) => x.id === yearId);
  }

  async setModule(companyId: string, periodId: string, module: string, status: 'open' | 'closed') {
    const p = await this.getPeriod(companyId, periodId);
    if (p.status === 'locked') throw new ConflictException('The period is locked');
    await this.pool.query(`INSERT INTO gl_period_modules (period_id, module, status, changed_by) VALUES ($1,$2,$3,$4) ON CONFLICT (period_id, module) DO UPDATE SET status = EXCLUDED.status, changed_by = EXCLUDED.changed_by, changed_at = now()`, [periodId, module, status, currentContext()?.actor?.id ?? null]);
    await this.audit.record({ entity: 'gl_period', entityId: periodId, action: 'period_module', after: { module, status, name: p.name }, companyId });
    return { periodId, module, status };
  }

  /** Can `module` post on `date`? Pass `adjustment` to target the year-end adjustment period. */
  async check(companyId: string, date: string, module = 'gl', adjustment = false): Promise<{ ok: boolean; reason?: string; period?: { id: string; name: string } }> {
    const p = (await this.q(`SELECT id, name, status FROM gl_periods WHERE company_id = $1 AND start_date <= $2 AND end_date >= $2 AND is_adjustment = $3 ORDER BY number LIMIT 1`, [companyId, date, adjustment]))[0];
    if (!p) return { ok: false, reason: adjustment ? 'No adjustment period covers that date' : 'No fiscal period covers that date' };
    const m = (await this.q('SELECT status FROM gl_period_modules WHERE period_id = $1 AND module = $2', [p.id, module]))[0]?.status as 'open' | 'closed' | undefined;
    const reason = postable(p.status, m);
    return reason ? { ok: false, reason, period: { id: p.id, name: p.name } } : { ok: true, period: { id: p.id, name: p.name } };
  }

  /** For callers that must refuse: resolves the period or throws 400 with the reason. */
  async assertPostable(companyId: string, date: string, module = 'gl', adjustment = false) {
    const r = await this.check(companyId, date, module, adjustment);
    if (!r.ok) throw new BadRequestException(r.reason);
    return r.period!;
  }
}
