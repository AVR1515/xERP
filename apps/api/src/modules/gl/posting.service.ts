import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { LocaleService } from '../locale/locale.service';
import { GlService } from './gl.service';
import { round, toBase, type LineIn } from './journal-rules';
import { JournalsService, type JournalInput } from './journals.service';
import { PeriodsService } from './periods.service';
import { evaluate, getPath, matches, renderTemplate, RuleError, validateRule, type Condition, type Payload, type RuleLine } from './posting-rules';

export interface RuleInput { eventType: string; name: string; priority?: number; active?: boolean; conditions?: Condition[]; description?: string; lines: RuleLine[] }
export interface EventInput { eventType: string; sourceModule: string; sourceRef: string; date: string; currency?: string; exchangeRate?: string; payload: Payload }
const RULE_COLS = 'id, event_type, name, priority, active, conditions, description, lines, version';
const EVENT_COLS = 'id, event_type, source_module, source_ref, entry_date, currency, exchange_rate, status, rule_id, journal_id, error, attempts, received_at, processed_at';
const canonical = (v: unknown): string => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(v));

@Injectable()
export class PostingService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly gl: GlService, private readonly journals: JournalsService,
    private readonly periods: PeriodsService, private readonly locale: LocaleService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  // ---- rules -----------------------------------------------------------------------
  listRules(companyId: string, eventType?: string) {
    return this.q(`SELECT ${RULE_COLS} FROM gl_posting_rules WHERE company_id = $1 AND deleted_at IS NULL ${eventType ? 'AND event_type = $2' : ''} ORDER BY event_type, priority, created_at`, eventType ? [companyId, eventType] : [companyId]);
  }
  private async checkRule(companyId: string, i: RuleInput) {
    const errors = validateRule(i.lines, i.conditions ?? []);
    const ids = [...new Set(i.lines.flatMap((l) => [l.accountId].filter(Boolean) as string[]))];
    if (ids.length) {
      const found = new Map((await this.q('SELECT id, is_postable FROM gl_accounts WHERE company_id = $1 AND id = ANY($2) AND deleted_at IS NULL', [companyId, ids])).map((r) => [r.id as string, r.is_postable as boolean]));
      for (const id of ids) { if (!found.has(id)) errors.push(`Unknown account ${id}`); else if (!found.get(id)) errors.push(`Account ${id} is a header account`); }
    }
    if (errors.length) throw new BadRequestException(errors);
  }
  async createRule(companyId: string, i: RuleInput) {
    await this.checkRule(companyId, i);
    const id = uuidv7();
    await this.pool.query('INSERT INTO gl_posting_rules (id, company_id, event_type, name, priority, active, conditions, description, lines) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [id, companyId, i.eventType, i.name, i.priority ?? 100, i.active ?? true, JSON.stringify(i.conditions ?? []), i.description ?? '', JSON.stringify(i.lines)]);
    await this.audit.record({ entity: 'gl_posting_rule', entityId: id, action: 'create', after: i, companyId });
    return (await this.listRules(companyId)).find((r) => r.id === id);
  }
  async updateRule(companyId: string, id: string, i: Partial<RuleInput> & { version: number }) {
    const cur = (await this.q(`SELECT ${RULE_COLS} FROM gl_posting_rules WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [id, companyId]))[0];
    if (!cur) throw new NotFoundException('Rule not found');
    const next: RuleInput = { eventType: i.eventType ?? cur.event_type, name: i.name ?? cur.name, priority: i.priority ?? cur.priority, active: i.active ?? cur.active, conditions: i.conditions ?? cur.conditions, description: i.description ?? cur.description, lines: i.lines ?? cur.lines };
    await this.checkRule(companyId, next);
    const r = await this.pool.query(`UPDATE gl_posting_rules SET event_type = $3, name = $4, priority = $5, active = $6, conditions = $7, description = $8, lines = $9, version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND version = $10 AND deleted_at IS NULL`,
      [id, companyId, next.eventType, next.name, next.priority, next.active, JSON.stringify(next.conditions), next.description, JSON.stringify(next.lines), i.version]);
    if (!r.rowCount) throw new ConflictException('The rule was modified by someone else; reload and retry');
    await this.audit.record({ entity: 'gl_posting_rule', entityId: id, action: 'update', before: cur, after: next, companyId });
    return (await this.listRules(companyId)).find((x) => x.id === id);
  }
  async deleteRule(companyId: string, id: string) {
    const r = await this.pool.query('UPDATE gl_posting_rules SET deleted_at = now() WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('Rule not found');
    await this.audit.record({ entity: 'gl_posting_rule', entityId: id, action: 'delete', companyId });
  }

  // ---- building a journal from an event --------------------------------------------------
  /**
   * Sub-ledger modules (AP, AR, banks…) post events that already carry their journal lines in `payload._journal`
   * ({ description, lines }): the line count depends on the document, so no configurable rule can express it.
   * They still travel through the engine: recorded, idempotent, auditable and retryable like any other event.
   */
  private async direct(companyId: string, ev: EventInput, dj: { description?: string; lines?: LineIn[]; adjustmentPeriod?: boolean }): Promise<{ rule: { id: string | null; name: string }; input: JournalInput }> {
    if (!Array.isArray(dj.lines) || dj.lines.length < 2) throw new BadRequestException('The event carries fewer than two journal lines');
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    return { rule: { id: null, name: 'direct' }, input: { entryDate: ev.date, description: (dj.description || `${ev.eventType} ${ev.sourceRef}`).slice(0, 500), currency: ev.currency ?? base, exchangeRate: ev.exchangeRate, adjustmentPeriod: dj.adjustmentPeriod, lines: dj.lines } };
  }

  private async build(companyId: string, ev: EventInput): Promise<{ rule: { id: string | null; name: string }; input: JournalInput }> {
    const dj = (ev.payload as { _journal?: { description?: string; lines?: LineIn[]; adjustmentPeriod?: boolean } })._journal;
    if (dj) return this.direct(companyId, ev, dj);
    const rules = await this.q(`SELECT ${RULE_COLS} FROM gl_posting_rules WHERE company_id = $1 AND event_type = $2 AND active AND deleted_at IS NULL ORDER BY priority, created_at`, [companyId, ev.eventType]);
    if (!rules.length) throw new BadRequestException(`No posting rule exists for event ${ev.eventType}`);
    const rule = rules.find((r) => matches(r.conditions as Condition[], ev.payload));
    if (!rule) throw new BadRequestException(`No posting rule for ${ev.eventType} matches this event`);
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    const currency = ev.currency ?? base;
    const dec = (await this.locale.listCurrencies()).find((c) => c.code === currency)?.decimals;
    if (dec === undefined) throw new BadRequestException(`Unknown currency ${currency}`);
    const lines: LineIn[] = [];
    try {
      for (const [n, l] of (rule.lines as RuleLine[]).entries()) {
        const amount = round(evaluate(l.amount, ev.payload), dec);
        if (amount.isNeg()) throw new RuleError(`Line ${n + 1}: the amount is negative (${amount.toFixed()}); use the opposite side instead`);
        if (amount.isZero()) continue;
        const out: LineIn = { accountId: l.accountId ?? '', description: l.memo ? renderTemplate(l.memo, ev.payload) : null, [l.side]: amount.toFixed(dec), costCenterId: l.costCenterId ?? null, fundId: l.fundId ?? null, dimensions: {} };
        if (l.accountPath) {
          const code = String(getPath(ev.payload, l.accountPath) ?? '');
          const a = (await this.q('SELECT id FROM gl_accounts WHERE company_id = $1 AND lower(code) = lower($2) AND deleted_at IS NULL', [companyId, code]))[0];
          if (!a) throw new RuleError(`Line ${n + 1}: account "${code}" (from ${l.accountPath}) does not exist`);
          out.accountId = a.id;
        }
        if (l.costCenterPath) {
          const code = String(getPath(ev.payload, l.costCenterPath) ?? '');
          const cc = code ? (await this.q('SELECT id FROM gl_cost_centers WHERE company_id = $1 AND lower(code) = lower($2) AND deleted_at IS NULL', [companyId, code]))[0] : null;
          if (code && !cc) throw new RuleError(`Line ${n + 1}: cost center "${code}" does not exist`);
          out.costCenterId = cc?.id ?? out.costCenterId;
        }
        if (l.fundPath) {
          const code = String(getPath(ev.payload, l.fundPath) ?? '');
          const f = code ? (await this.q('SELECT id FROM gl_funds WHERE company_id = $1 AND lower(code) = lower($2)', [companyId, code]))[0] : null;
          if (code && !f) throw new RuleError(`Line ${n + 1}: fund "${code}" does not exist`);
          out.fundId = f?.id ?? out.fundId;
        }
        for (const [dim, path] of Object.entries(l.dimensions ?? {})) { const v = getPath(ev.payload, path); if (v !== undefined && v !== null && v !== '') out.dimensions![dim] = String(v); }
        lines.push(out);
      }
    } catch (e) { if (e instanceof RuleError) throw new BadRequestException(e.message); throw e; }
    if (lines.length < 2) throw new BadRequestException('The rule produced fewer than two non-zero lines');
    const debit = lines.reduce((a, l) => a.plus(l.debit ?? 0), new Decimal(0)), credit = lines.reduce((a, l) => a.plus(l.credit ?? 0), new Decimal(0));
    if (!debit.eq(credit)) throw new BadRequestException(`The rule does not balance for this event (debits ${debit.toFixed()} vs credits ${credit.toFixed()})`);
    const description = renderTemplate(rule.description || `${ev.eventType} {ref}`, { ...ev.payload, ref: ev.sourceRef }) || `${ev.eventType} ${ev.sourceRef}`;
    return { rule: { id: rule.id, name: rule.name }, input: { entryDate: ev.date, description, currency, exchangeRate: ev.exchangeRate, lines } };
  }

  /** Dry run: what the engine would post, and whether it would be accepted today. Writes nothing. */
  async preview(companyId: string, ev: EventInput) {
    const { rule, input } = await this.build(companyId, ev);
    const errors: string[] = [];
    const p = await this.periods.check(companyId, ev.date, 'gl'); if (!p.ok) errors.push(p.reason!);
    for (const [n, l] of input.lines.entries()) errors.push(...(await this.gl.validateLine(companyId, l.accountId, { costCenterId: l.costCenterId, fundId: l.fundId, dimensions: l.dimensions }, ev.date)).map((m) => `Line ${n + 1}: ${m}`));
    const t = toBase(input.lines, '1', 6, 6);
    return { rule, journal: input, balanced: t.transactionBalanced, wouldPost: !errors.length, errors };
  }

  // ---- the engine --------------------------------------------------------------------
  /**
   * Turns a business event into a posted journal. Idempotent per (company, eventType, sourceRef): re-sending the same
   * event returns the journal already posted; a different payload under the same reference is rejected.
   */
  async emit(companyId: string, ev: EventInput) {
    const hash = createHash('sha256').update(canonical({ d: ev.date, c: ev.currency ?? null, r: ev.exchangeRate ?? null, p: ev.payload })).digest('hex');
    const key = `${companyId}:${ev.eventType}:${ev.sourceRef}`;
    const lock = await this.pool.connect();
    try {
      await lock.query('SELECT pg_advisory_lock(hashtext($1))', [key]);
      const ins = await this.pool.query(
        `INSERT INTO gl_events (id, company_id, event_type, source_module, source_ref, entry_date, currency, exchange_rate, payload, payload_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (company_id, event_type, source_ref) DO NOTHING RETURNING id`,
        [uuidv7(), companyId, ev.eventType, ev.sourceModule, ev.sourceRef, ev.date, ev.currency ?? null, ev.exchangeRate ?? null, JSON.stringify(ev.payload), hash]);
      const row = (await this.q('SELECT id, status, payload_hash, journal_id FROM gl_events WHERE company_id = $1 AND event_type = $2 AND source_ref = $3', [companyId, ev.eventType, ev.sourceRef]))[0];
      if (!ins.rowCount) {
        if (row.payload_hash !== hash) throw new ConflictException('An event with this reference was already received with different content');
        if (row.status === 'posted' || row.status === 'skipped') return { ...(await this.getEvent(companyId, row.id)), duplicate: true };
      }
      await this.pool.query('UPDATE gl_events SET attempts = attempts + 1 WHERE id = $1', [row.id]);
      try {
        const { rule, input } = await this.build(companyId, ev);
        const j = await this.journals.postSystem(companyId, input, { source: `event:${ev.eventType}`, sourceRef: ev.sourceRef });
        await this.pool.query(`UPDATE gl_events SET status = 'posted', rule_id = $2, journal_id = $3, error = NULL, processed_at = now() WHERE id = $1`, [row.id, rule.id, j.id]);
        await this.audit.record({ entity: 'gl_event', entityId: row.id, action: 'posted', after: { eventType: ev.eventType, sourceRef: ev.sourceRef, journalId: j.id, number: j.number }, companyId });
      } catch (e) {
        if (!(e instanceof BadRequestException || e instanceof ConflictException)) throw e;
        const msg = [(e.getResponse() as { message?: string | string[] }).message ?? e.message].flat().join('; ').slice(0, 1000);
        await this.pool.query(`UPDATE gl_events SET status = 'failed', error = $2, processed_at = now() WHERE id = $1`, [row.id, msg]);
        await this.audit.record({ entity: 'gl_event', entityId: row.id, action: 'failed', after: { eventType: ev.eventType, sourceRef: ev.sourceRef, error: msg }, companyId });
      }
      return { ...(await this.getEvent(companyId, row.id)), duplicate: !ins.rowCount };
    } finally { await lock.query('SELECT pg_advisory_unlock(hashtext($1))', [key]).catch(() => undefined); lock.release(); }
  }

  async getEvent(companyId: string, id: string) {
    const e = (await this.q(`SELECT ${EVENT_COLS}, payload FROM gl_events WHERE id = $1 AND company_id = $2`, [id, companyId]))[0];
    if (!e) throw new NotFoundException('Event not found');
    return e;
  }
  listEvents(companyId: string, f: { status?: string; eventType?: string }) {
    const where = ['company_id = $1']; const p: unknown[] = [companyId];
    if (f.status) { p.push(f.status); where.push(`status = $${p.length}`); }
    if (f.eventType) { p.push(f.eventType); where.push(`event_type = $${p.length}`); }
    return this.q(`SELECT ${EVENT_COLS} FROM gl_events WHERE ${where.join(' AND ')} ORDER BY received_at DESC LIMIT 500`, p);
  }
  /** Re-runs a failed event with its stored content (after fixing a rule, opening a period, creating an account…). */
  async retry(companyId: string, id: string) {
    const e = await this.getEvent(companyId, id);
    if (e.status !== 'failed') throw new ConflictException(`Only failed events can be retried (this one is ${e.status})`);
    return this.emit(companyId, { eventType: e.event_type, sourceModule: e.source_module, sourceRef: e.source_ref, date: (e.entry_date as Date).toISOString().slice(0, 10), currency: e.currency?.trim() || undefined, exchangeRate: e.exchange_rate ?? undefined, payload: e.payload });
  }
  async retryFailed(companyId: string) {
    const failed = await this.q(`SELECT id FROM gl_events WHERE company_id = $1 AND status = 'failed' ORDER BY received_at LIMIT 200`, [companyId]);
    let posted = 0, stillFailing = 0;
    for (const f of failed) { const r = await this.retry(companyId, f.id); if (r.status === 'posted') posted++; else stillFailing++; }
    return { retried: failed.length, posted, stillFailing };
  }
}
