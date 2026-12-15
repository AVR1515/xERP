import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { loadConfig } from '../../config';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { lineShapeErrors, type LineIn } from './journal-rules';
import { JournalsService } from './journals.service';
import { addDays, dueOccurrences, nextOccurrence, type Frequency } from './recurrence-rules';

export interface TemplateInput { name: string; frequency: Frequency; startDate: string; endDate?: string | null; autoPost?: boolean; autoReverse?: boolean; description: string; currency?: string; lines: LineIn[] }
const COLS = 'id, name, active, frequency, anchor_day, next_run, end_date, auto_post, auto_reverse, description, currency, lines, runs_count, last_run_at, last_journal_id, last_error, version';
const day = (v: Date | string) => (typeof v === 'string' ? v : v.toISOString().slice(0, 10));
const monthEnd = (d: string) => { const x = new Date(`${d}T00:00:00Z`); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); };

@Injectable()
export class RecurringService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly journals: JournalsService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  onModuleInit() {
    if (loadConfig().NODE_ENV !== 'test') {
      this.timer = setInterval(() => { const today = new Date().toISOString().slice(0, 10); void this.runDue(today).then(() => this.journals.processAutoReversals(today)).catch(() => undefined); }, 15 * 60_000);
      this.timer.unref();
    }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  list(companyId: string) { return this.q(`SELECT ${COLS} FROM gl_recurring_templates WHERE company_id = $1 AND deleted_at IS NULL ORDER BY name`, [companyId]); }

  async create(companyId: string, userId: string, i: TemplateInput) {
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    const currency = i.currency ?? base;
    const errors = lineShapeErrors(i.lines, 6);
    const dr = i.lines.reduce((a, l) => a.plus(l.debit || 0), new Decimal(0)), cr = i.lines.reduce((a, l) => a.plus(l.credit || 0), new Decimal(0));
    if (!dr.eq(cr) || dr.isZero()) errors.push('The template must balance (debits equal credits, greater than zero)');
    if (i.lines.length < 2) errors.push('A template needs at least two lines');
    if (i.endDate && i.endDate < i.startDate) errors.push('endDate cannot be before startDate');
    if (errors.length) throw new BadRequestException(errors);
    const ids = [...new Set(i.lines.map((l) => l.accountId))];
    if ((await this.q('SELECT 1 FROM gl_accounts WHERE company_id = $1 AND id = ANY($2) AND deleted_at IS NULL', [companyId, ids])).length !== ids.length) throw new BadRequestException('A line references an unknown account');
    const id = uuidv7();
    await this.pool.query(`INSERT INTO gl_recurring_templates (id, company_id, name, frequency, anchor_day, next_run, end_date, auto_post, auto_reverse, description, currency, lines, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [id, companyId, i.name, i.frequency, Number(i.startDate.slice(8, 10)), i.startDate, i.endDate ?? null, i.autoPost ?? true, i.autoReverse ?? false, i.description, currency, JSON.stringify(i.lines), userId]);
    await this.audit.record({ entity: 'gl_recurring', entityId: id, action: 'create', after: { name: i.name, frequency: i.frequency, startDate: i.startDate }, companyId });
    return (await this.list(companyId)).find((t) => t.id === id);
  }

  async setActive(companyId: string, id: string, active: boolean) {
    const r = await this.pool.query('UPDATE gl_recurring_templates SET active = $3, version = version + 1 WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId, active]);
    if (!r.rowCount) throw new NotFoundException('Template not found');
    await this.audit.record({ entity: 'gl_recurring', entityId: id, action: active ? 'resume' : 'pause', companyId });
    return (await this.list(companyId)).find((t) => t.id === id);
  }
  async remove(companyId: string, id: string) {
    const r = await this.pool.query('UPDATE gl_recurring_templates SET deleted_at = now(), active = false WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('Template not found');
    await this.audit.record({ entity: 'gl_recurring', entityId: id, action: 'delete', companyId });
  }

  /**
   * Generates every occurrence that has come due (catching up on missed ones, oldest first). Each occurrence is idempotent
   * (`recurring` + `<template>:<date>`), so running twice never duplicates. A failing occurrence stops that template and is retried next run.
   */
  async runDue(asOf: string, companyId?: string) {
    const templates = await this.q(`SELECT company_id, ${COLS} FROM gl_recurring_templates WHERE active AND deleted_at IS NULL AND next_run <= $1 ${companyId ? 'AND company_id = $2' : ''} ORDER BY next_run`, companyId ? [asOf, companyId] : [asOf]);
    const out: { templateId: string; generated: string[]; error?: string }[] = [];
    for (const t of templates) {
      const gen: string[] = []; let error: string | undefined;
      const occurrences = dueOccurrences(day(t.next_run), t.frequency, t.anchor_day, asOf, t.end_date ? day(t.end_date) : null);
      for (const date of occurrences) {
        try {
          const input = { entryDate: date, description: t.description, currency: t.currency.trim(), kind: 'recurring' as const, autoReverseOn: t.auto_reverse ? addDays(monthEnd(date), 1) : null, lines: t.lines as LineIn[] };
          const ref = `${t.id}:${date}`;
          let journalId: string;
          if (t.auto_post) journalId = (await this.journals.postSystem(t.company_id, input, { source: 'recurring', sourceRef: ref })).id;
          else {
            try { journalId = (await this.journals.createDraft(t.company_id, null, input, { source: 'recurring', sourceRef: ref })).id; }
            catch (e) { if (!(e instanceof ConflictException)) throw e; journalId = (await this.q(`SELECT id FROM gl_journals WHERE company_id = $1 AND source = 'recurring' AND source_ref = $2`, [t.company_id, ref]))[0].id; }
          }
          const nxt = nextOccurrence(date, t.frequency, t.anchor_day);
          const finished = t.end_date && nxt > day(t.end_date);
          await this.pool.query(`UPDATE gl_recurring_templates SET next_run = $2, runs_count = runs_count + 1, last_run_at = now(), last_journal_id = $3, last_error = NULL, active = $4, version = version + 1 WHERE id = $1`, [t.id, nxt, journalId, !finished]);
          gen.push(date);
        } catch (e) {
          error = [(e as { getResponse?: () => { message?: unknown } }).getResponse?.()?.message ?? (e as Error).message].flat().join('; ').slice(0, 1000);
          await this.pool.query('UPDATE gl_recurring_templates SET last_error = $2 WHERE id = $1', [t.id, error]);
          break;
        }
      }
      if (gen.length || error) await this.audit.record({ entity: 'gl_recurring', entityId: t.id, action: 'run', after: { generated: gen, error }, companyId: t.company_id });
      out.push({ templateId: t.id, generated: gen, ...(error ? { error } : {}) });
    }
    return out;
  }
}
