import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { closeBlockers, DEFAULT_TASKS, evaluateCheck } from './close-checks';
import { PeriodsService } from './periods.service';

type Row = Record<string, unknown>;
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

@Injectable()
export class CloseService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly periods: PeriodsService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }
  private async period(companyId: string, id: string) { const p = (await this.q('SELECT id, name, start_date, end_date, status FROM gl_periods WHERE id = $1 AND company_id = $2', [id, companyId]))[0]; if (!p) throw new NotFoundException('Period not found'); return p; }

  async get(companyId: string, periodId: string) {
    const p = await this.period(companyId, periodId);
    const tasks = await this.q(`SELECT id, seq, title, check_code, status, note, done_at FROM gl_close_tasks WHERE company_id = $1 AND period_id = $2 ORDER BY seq`, [companyId, periodId]);
    const out: Row[] = [];
    for (const t of tasks) { const auto = t.check_code ? await evaluateCheck(this.pool, companyId, t.check_code as string, { start_date: day(p.start_date), end_date: day(p.end_date) }) : null;
      out.push({ ...t, auto: !!t.check_code, done: auto ? auto.passed : t.status === 'done', detail: auto?.detail ?? (t.note as string | null) ?? null }); }
    const blockers = out.filter((t) => !t.done).map((t) => `${t.title as string}${t.detail ? `: ${t.detail as string}` : ''}`);
    return { period: { id: p.id, name: p.name, start: day(p.start_date), end: day(p.end_date), status: p.status }, initialized: out.length > 0, tasks: out, blockers, ready: out.length > 0 && blockers.length === 0 };
  }
  async init(companyId: string, periodId: string, actor: { id: string; email: string }) {
    await this.period(companyId, periodId);
    if ((await this.q('SELECT 1 FROM gl_close_tasks WHERE period_id = $1 LIMIT 1', [periodId])).length) throw new ConflictException('The checklist already exists');
    let seq = 1; for (const t of DEFAULT_TASKS) await this.q('INSERT INTO gl_close_tasks (id, company_id, period_id, seq, title, check_code) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), companyId, periodId, seq++, t.title, t.check]);
    await this.audit.record({ entity: 'gl_period', entityId: periodId, action: 'close_checklist_init', after: { tasks: DEFAULT_TASKS.length }, companyId, actor }); return this.get(companyId, periodId);
  }
  private async task(companyId: string, periodId: string, taskId: string) {
    const t = (await this.q('SELECT id, title, check_code, status FROM gl_close_tasks WHERE id = $1 AND period_id = $2 AND company_id = $3', [taskId, periodId, companyId]))[0]; if (!t) throw new NotFoundException('Task not found');
    if (t.check_code) throw new ConflictException('Automatic checks are evaluated live and cannot be signed off by hand'); return t;
  }
  async complete(companyId: string, periodId: string, taskId: string, userId: string, actor: { id: string; email: string }, note?: string) {
    const p = await this.period(companyId, periodId); if (p.status !== 'open') throw new ConflictException('Only an open period has an active checklist'); const t = await this.task(companyId, periodId, taskId);
    await this.q(`UPDATE gl_close_tasks SET status = 'done', note = $2, done_by = $3, done_at = now() WHERE id = $1`, [taskId, note ?? null, userId]);
    await this.audit.record({ entity: 'gl_period', entityId: periodId, action: 'close_task_done', after: { task: t.title, note }, companyId, actor }); return this.get(companyId, periodId);
  }
  async reopenTask(companyId: string, periodId: string, taskId: string, actor: { id: string; email: string }) {
    const p = await this.period(companyId, periodId); if (p.status !== 'open') throw new ConflictException('Only an open period has an active checklist'); const t = await this.task(companyId, periodId, taskId);
    await this.q(`UPDATE gl_close_tasks SET status = 'open', done_by = NULL, done_at = NULL WHERE id = $1`, [taskId]);
    await this.audit.record({ entity: 'gl_period', entityId: periodId, action: 'close_task_reopen', after: { task: t.title }, companyId, actor }); return this.get(companyId, periodId);
  }
  /** Closes the period when the checklist is complete (the period service enforces the same blockers on a direct close). */
  async close(companyId: string, periodId: string) {
    const s = await this.get(companyId, periodId); if (!s.initialized) throw new ConflictException('Create the close checklist first');
    const b = await closeBlockers(this.pool, companyId, periodId); if (b.length) throw new ConflictException(`The close checklist is incomplete: ${b.join('; ')}`);
    await this.periods.act(companyId, periodId, 'close'); return this.get(companyId, periodId);
  }
}
