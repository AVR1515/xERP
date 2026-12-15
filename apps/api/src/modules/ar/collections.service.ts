import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { LocaleService } from '../locale/locale.service';
import { aging, BUCKETS, type Bucket } from './ar-rules';
import { ArService } from './ar.service';
import { lateFee, reminderLevel, renderReminder, validSchedule, type ReminderStep } from './collections-rules';
import { CreditService } from './credit.service';

const day = (v: Date | string) => (typeof v === 'string' ? v : v.toISOString().slice(0, 10));
const D = (v: unknown) => new Decimal(String(v ?? 0));
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export interface CollectionSettings { reminderSchedule: ReminderStep[]; creditEnforcement: boolean; lateFeeEnabled: boolean; lateFeePercent: string; lateFeeFlat: string; lateFeeMax: string | null; graceDays: number; lateFeeAccountId: string | null }

@Injectable()
export class CollectionsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly ar: ArService, private readonly credit: CreditService, private readonly locale: LocaleService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  async getSettings(companyId: string): Promise<CollectionSettings> {
    const r = (await this.q('SELECT * FROM ar_collection_settings WHERE company_id = $1', [companyId]))[0];
    return {
      reminderSchedule: r?.reminder_schedule ?? [{ level: 1, days: 1 }, { level: 2, days: 15 }, { level: 3, days: 30 }, { level: 4, days: 60 }],
      creditEnforcement: r?.credit_enforcement ?? true, lateFeeEnabled: r?.late_fee_enabled ?? false, lateFeePercent: D(r?.late_fee_percent ?? 0).toFixed(), lateFeeFlat: D(r?.late_fee_flat ?? 0).toFixed(),
      lateFeeMax: r?.late_fee_max === null || r === undefined ? null : D(r.late_fee_max).toFixed(), graceDays: r?.grace_days ?? 0, lateFeeAccountId: r?.late_fee_account_id ?? null,
    };
  }
  async setSettings(companyId: string, i: Partial<CollectionSettings>) {
    const cur = await this.getSettings(companyId); const n = { ...cur, ...i };
    const errors = i.reminderSchedule ? validSchedule(i.reminderSchedule) : [];
    if (n.lateFeeEnabled) {
      if (!n.lateFeeAccountId) errors.push('Choose the revenue account for late fees');
      if (D(n.lateFeePercent).isZero() && D(n.lateFeeFlat).isZero()) errors.push('Late fees need a percentage or a flat amount');
    }
    if (n.lateFeeAccountId) {
      const a = (await this.q(`SELECT type, is_postable, status FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [n.lateFeeAccountId, companyId]))[0];
      if (!a) errors.push('Late fee account not found'); else if (!a.is_postable) errors.push('The late fee account must be a posting account');
      else if (a.type !== 'revenue') errors.push('The late fee account must be a revenue account');
    }
    if (errors.length) throw new BadRequestException(errors);
    await this.pool.query(`INSERT INTO ar_collection_settings (company_id, reminder_schedule, credit_enforcement, late_fee_enabled, late_fee_percent, late_fee_flat, late_fee_max, grace_days, late_fee_account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (company_id) DO UPDATE SET reminder_schedule = $2, credit_enforcement = $3, late_fee_enabled = $4, late_fee_percent = $5, late_fee_flat = $6, late_fee_max = $7, grace_days = $8, late_fee_account_id = $9, updated_at = now()`,
      [companyId, JSON.stringify(n.reminderSchedule), n.creditEnforcement, n.lateFeeEnabled, n.lateFeePercent, n.lateFeeFlat, n.lateFeeMax, n.graceDays, n.lateFeeAccountId]);
    await this.audit.record({ entity: 'ar_collection_settings', entityId: companyId, action: 'update', before: cur, after: n, companyId });
    return this.getSettings(companyId);
  }

  private async openInvoices(companyId: string, asOf: string, customerId?: string) {
    return this.q(`SELECT d.id, d.customer_id, d.number, d.kind, d.doc_date, d.due_date, d.currency, d.exchange_rate, d.total, d.amount_applied, p.code AS customer_code, p.legal_name AS customer_name
      FROM ar_documents d JOIN md_parties p ON p.id = d.customer_id
      WHERE d.company_id = $1 AND d.status = 'posted' AND d.deleted_at IS NULL AND d.kind IN ('invoice', 'debit_note') AND d.doc_date <= $2 AND d.total > d.amount_applied AND ($3::uuid IS NULL OR d.customer_id = $3)
      ORDER BY p.legal_name, d.due_date, d.number`, [companyId, asOf, customerId ?? null]);
  }

  /** Aged receivables by customer and currency. */
  async agingReport(companyId: string, asOf: string, customerId?: string) {
    const rows = await this.openInvoices(companyId, asOf, customerId);
    const unapplied = await this.q(`SELECT customer_id, currency, SUM(v) AS v FROM (
      SELECT customer_id, currency, (amount - amount_applied) AS v FROM ar_receipts WHERE company_id = $1 AND status = 'posted' AND receipt_date <= $2 AND amount > amount_applied
      UNION ALL SELECT customer_id, currency, (total - amount_applied) FROM ar_documents WHERE company_id = $1 AND status = 'posted' AND kind = 'credit_note' AND doc_date <= $2 AND total > amount_applied) x GROUP BY customer_id, currency`, [companyId, asOf]);
    const zero = () => Object.fromEntries(BUCKETS.map((b) => [b, new Decimal(0)])) as Record<Bucket, Decimal>;
    const lines = new Map<string, { customerId: string; code: string; name: string; currency: string; buckets: Record<Bucket, Decimal>; invoices: number }>();
    const totals = new Map<string, Record<Bucket, Decimal>>();
    for (const r of rows) {
      const cur = String(r.currency).trim(); const key = `${r.customer_id}|${cur}`;
      const l = lines.get(key) ?? { customerId: r.customer_id, code: r.customer_code, name: r.customer_name, currency: cur, buckets: zero(), invoices: 0 };
      const open = D(r.total).minus(r.amount_applied); const { bucket } = aging(day(r.due_date), asOf);
      l.buckets[bucket] = l.buckets[bucket].plus(open); l.invoices++; lines.set(key, l);
      const t = totals.get(cur) ?? zero(); t[bucket] = t[bucket].plus(open); totals.set(cur, t);
    }
    const fmt = (b: Record<Bucket, Decimal>) => ({ ...Object.fromEntries(BUCKETS.map((k) => [k, b[k].toFixed()])) as Record<Bucket, string>, total: BUCKETS.reduce((t, k) => t.plus(b[k]), new Decimal(0)).toFixed() });
    return {
      asOf,
      customers: [...lines.values()].map((l) => ({ customerId: l.customerId, code: l.code, name: l.name, currency: l.currency, invoices: l.invoices, ...fmt(l.buckets), unapplied: D(unapplied.find((u) => u.customer_id === l.customerId && String(u.currency).trim() === l.currency)?.v ?? 0).toFixed() })),
      totals: [...totals.entries()].map(([currency, b]) => ({ currency, ...fmt(b) })),
    };
  }

  /** Customers with overdue balances, worst first, with dunning level and credit status. */
  async worklist(companyId: string, asOf: string) {
    const s = await this.getSettings(companyId);
    const rows = await this.openInvoices(companyId, asOf);
    const by = new Map<string, { customerId: string; code: string; name: string; overdue: Decimal; maxDays: number; invoices: number; currency: Set<string> }>();
    for (const r of rows) {
      const a = aging(day(r.due_date), asOf); if (a.daysPastDue < 1) continue;
      const w = by.get(r.customer_id) ?? { customerId: r.customer_id, code: r.customer_code, name: r.customer_name, overdue: new Decimal(0), maxDays: 0, invoices: 0, currency: new Set() };
      w.overdue = w.overdue.plus(D(r.total).minus(r.amount_applied).times(r.exchange_rate)); w.maxDays = Math.max(w.maxDays, a.daysPastDue); w.invoices++; w.currency.add(String(r.currency).trim()); by.set(r.customer_id, w);
    }
    const out = [];
    for (const w of by.values()) {
      const last = (await this.q(`SELECT MAX(level) AS l FROM ar_reminders WHERE company_id = $1 AND customer_id = $2 AND status <> 'cancelled'`, [companyId, w.customerId]))[0].l as number | null;
      const cr = await this.credit.check(companyId, w.customerId);
      out.push({ customerId: w.customerId, code: w.code, name: w.name, overdueBase: w.overdue.toFixed(), maxDaysPastDue: w.maxDays, overdueInvoices: w.invoices, dunningLevel: reminderLevel(w.maxDays, s.reminderSchedule), lastReminderLevel: last ?? 0, onHold: cr.onHold, creditLimit: cr.creditLimit, exposure: cr.exposure });
    }
    return out.sort((a, b) => b.maxDaysPastDue - a.maxDaysPastDue || Number(b.overdueBase) - Number(a.overdueBase));
  }

  // ---- reminders ---------------------------------------------------------------------------
  async runReminders(companyId: string, userId: string, o: { asOf: string; dryRun?: boolean; locale?: 'en' | 'es' }) {
    const s = await this.getSettings(companyId);
    const company = (await this.q('SELECT name FROM org_companies WHERE id = $1', [companyId]))[0].name as string;
    const created: { invoiceId: string; number: string; customer: string; level: number; daysPastDue: number; open: string }[] = [];
    for (const r of await this.openInvoices(companyId, o.asOf)) {
      const a = aging(day(r.due_date), o.asOf); if (a.daysPastDue < 1) continue;
      const level = reminderLevel(a.daysPastDue, s.reminderSchedule); if (!level) continue;
      const exists = (await this.q('SELECT 1 FROM ar_reminders WHERE invoice_id = $1 AND level >= $2 AND status <> $3 LIMIT 1', [r.id, level, 'cancelled']))[0];
      if (exists) continue;
      const open = D(r.total).minus(r.amount_applied).toFixed(2);
      const item = { invoiceId: r.id as string, number: r.number as string, customer: r.customer_name as string, level, daysPastDue: a.daysPastDue, open };
      if (!o.dryRun) {
        const t = renderReminder(level, { locale: o.locale ?? 'en', customer: item.customer, number: item.number, dueDate: day(r.due_date), open, currency: String(r.currency).trim(), days: a.daysPastDue, company });
        await this.pool.query(`INSERT INTO ar_reminders (id, company_id, customer_id, invoice_id, level, days_past_due, open_amount, subject, body) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [uuidv7(), companyId, r.customer_id, r.id, level, a.daysPastDue, open, t.subject, t.body]);
      }
      created.push(item);
    }
    if (!o.dryRun && created.length) await this.audit.record({ entity: 'ar_reminder', entityId: companyId, action: 'run', after: { asOf: o.asOf, count: created.length }, companyId, actor: { id: userId, email: '' } });
    return { dryRun: !!o.dryRun, asOf: o.asOf, count: created.length, reminders: created };
  }
  async listReminders(companyId: string, f: { status?: string; customerId?: string }) {
    return this.q(`SELECT r.id, r.customer_id, p.legal_name AS customer_name, r.invoice_id, d.number AS invoice_number, r.level, r.days_past_due, r.open_amount, r.subject, r.body, r.status, r.created_at, r.sent_at
      FROM ar_reminders r JOIN md_parties p ON p.id = r.customer_id JOIN ar_documents d ON d.id = r.invoice_id
      WHERE r.company_id = $1 AND ($2::text IS NULL OR r.status = $2) AND ($3::uuid IS NULL OR r.customer_id = $3) ORDER BY r.created_at DESC, r.level DESC LIMIT 500`, [companyId, f.status ?? null, f.customerId ?? null]);
  }
  async markReminder(companyId: string, id: string, status: 'sent' | 'cancelled') {
    const r = await this.pool.query(`UPDATE ar_reminders SET status = $3, sent_at = CASE WHEN $3 = 'sent' THEN now() ELSE sent_at END WHERE id = $1 AND company_id = $2 AND status = 'queued'`, [id, companyId, status]);
    if (!r.rowCount) throw new NotFoundException('Queued reminder not found');
    await this.audit.record({ entity: 'ar_reminder', entityId: id, action: status, companyId });
    return (await this.listReminders(companyId, {})).find((x) => x.id === id);
  }

  // ---- late fees: drafts of debit notes for review -------------------------------------------
  async runLateFees(companyId: string, user: AuthUser, o: { asOf: string; dryRun?: boolean }) {
    const s = await this.getSettings(companyId);
    if (!s.lateFeeEnabled) throw new BadRequestException('Late fees are not enabled in the collection settings');
    const period = o.asOf.slice(0, 7);
    const out: { invoiceId: string; number: string; customerId: string; daysPastDue: number; basis: string; fee: string; currency: string; documentId?: string }[] = [];
    for (const r of await this.openInvoices(companyId, o.asOf)) {
      if (r.kind !== 'invoice') continue;
      const a = aging(day(r.due_date), o.asOf); if (a.daysPastDue <= s.graceDays) continue;
      if ((await this.q('SELECT 1 FROM ar_late_fees WHERE invoice_id = $1 AND period_key = $2', [r.id, period]))[0]) continue;
      const cur = String(r.currency).trim(); const dec = (await this.locale.listCurrencies()).find((c) => c.code === cur)?.decimals ?? 2;
      const basis = D(r.total).minus(r.amount_applied).toFixed(dec);
      const fee = lateFee(basis, { percent: s.lateFeePercent, flat: s.lateFeeFlat, max: s.lateFeeMax }, dec);
      if (D(fee).isZero()) continue;
      const item: (typeof out)[number] = { invoiceId: r.id, number: r.number, customerId: r.customer_id, daysPastDue: a.daysPastDue, basis, fee, currency: cur };
      if (!o.dryRun) {
        const doc = await this.ar.create(companyId, user.id, { customerId: r.customer_id, kind: 'debit_note', docDate: o.asOf, dueDate: addDays(o.asOf, 15), currency: cur, taxMode: 'none', memo: `Late fee ${period} for invoice ${r.number}`, lines: [{ description: `Late fee on invoice ${r.number} (${a.daysPastDue} days past due)`, accountId: s.lateFeeAccountId!, amount: fee }] });
        await this.pool.query('INSERT INTO ar_late_fees (id, company_id, invoice_id, fee_doc_id, period_key, basis, amount) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uuidv7(), companyId, r.id, doc.id, period, basis, fee]);
        item.documentId = doc.id;
      }
      out.push(item);
    }
    if (!o.dryRun && out.length) await this.audit.record({ entity: 'ar_late_fee', entityId: companyId, action: 'run', after: { asOf: o.asOf, count: out.length }, companyId, actor: { id: user.id, email: user.email } });
    return { dryRun: !!o.dryRun, asOf: o.asOf, period, count: out.length, total: out.reduce((t, x) => t.plus(x.fee), new Decimal(0)).toFixed(), fees: out };
  }
}
