import { Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { PG_POOL } from '../../db/db.module';
import { aging, BUCKETS, type Bucket } from '../ar/ar-rules';
import { openPayable, availableCredit } from '../ap/ap-rules';
import { CollectionsService } from '../ar/collections.service';
import { CASH_CATEGORIES, classifyCash, summarizeTax, type CashCategory } from './finreports-rules';

const D = (v: unknown) => new Decimal(String(v ?? 0));
const day = (v: Date | string) => (typeof v === 'string' ? v : v.toISOString().slice(0, 10));

@Injectable()
export class FinReportsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly collections: CollectionsService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  arAging(companyId: string, asOf: string, customerId?: string) { return this.collections.agingReport(companyId, asOf, customerId); }

  async apAging(companyId: string, asOf: string, supplierId?: string) {
    const docs = await this.q(`SELECT d.id, d.supplier_id, d.kind, d.number, d.supplier_ref, d.due_date, d.currency, d.total, d.withholding_total, d.amount_applied, d.amount_paid, p.code, p.legal_name
      FROM ap_documents d JOIN md_parties p ON p.id = d.supplier_id WHERE d.company_id = $1 AND d.status = 'posted' AND d.deleted_at IS NULL AND d.doc_date <= $2 AND ($3::uuid IS NULL OR d.supplier_id = $3) ORDER BY p.legal_name, d.due_date`, [companyId, asOf, supplierId ?? null]);
    const zero = () => Object.fromEntries(BUCKETS.map((b) => [b, new Decimal(0)])) as Record<Bucket, Decimal>;
    const by = new Map<string, { supplierId: string; code: string; name: string; currency: string; buckets: Record<Bucket, Decimal>; docs: number; credits: Decimal }>();
    const totals = new Map<string, Record<Bucket, Decimal>>();
    for (const d of docs) {
      const a = { kind: d.kind, total: String(d.total), withholdingTotal: String(d.withholding_total), applied: String(d.amount_applied), paid: String(d.amount_paid) };
      const open = openPayable(a as never), credit = availableCredit(a as never); const cur = String(d.currency).trim(); const key = `${d.supplier_id}|${cur}`;
      if (!open.gt(0) && !credit.gt(0)) continue;
      const e = by.get(key) ?? { supplierId: d.supplier_id, code: d.code, name: d.legal_name, currency: cur, buckets: zero(), docs: 0, credits: new Decimal(0) };
      if (open.gt(0)) { const b = aging(day(d.due_date), asOf).bucket; e.buckets[b] = e.buckets[b].plus(open); e.docs++; const t = totals.get(cur) ?? zero(); t[b] = t[b].plus(open); totals.set(cur, t); }
      if (credit.gt(0)) e.credits = e.credits.plus(credit);
      by.set(key, e);
    }
    const fmt = (b: Record<Bucket, Decimal>) => ({ ...Object.fromEntries(BUCKETS.map((k) => [k, b[k].toFixed()])) as Record<Bucket, string>, total: BUCKETS.reduce((t, k) => t.plus(b[k]), new Decimal(0)).toFixed() });
    return { asOf, suppliers: [...by.values()].map((e) => ({ supplierId: e.supplierId, code: e.code, name: e.name, currency: e.currency, invoices: e.docs, ...fmt(e.buckets), availableCredits: e.credits.toFixed() })), totals: [...totals.entries()].map(([currency, b]) => ({ currency, ...fmt(b) })) };
  }

  /** Sales tax / IVU return data: taxable and exempt sales and tax collected (net of credit notes) by jurisdiction, plus self-assessed use tax. */
  async salesTax(companyId: string, from: string, to: string) {
    const rows = await this.q(`SELECT t.jurisdiction, t.tax_type, t.name, t.rate, t.base, t.amount, (t.exempt_certificate IS NOT NULL) AS exempt, d.kind, d.exchange_rate
      FROM ar_document_taxes t JOIN ar_documents d ON d.id = t.document_id WHERE d.company_id = $1 AND d.status = 'posted' AND d.deleted_at IS NULL AND d.gl_date BETWEEN $2 AND $3`, [companyId, from, to]);
    const summary = summarizeTax(rows.map((r) => ({ jurisdiction: r.jurisdiction, taxType: r.tax_type, name: r.name, rate: String(r.rate), base: D(r.base).times(r.exchange_rate).toFixed(), amount: D(r.amount).times(r.exchange_rate).toFixed(), exempt: r.exempt, sign: r.kind === 'credit_note' ? -1 : 1 })));
    // Totals count each sale line once (a line taxed by several jurisdictions appears in several rows above).
    const t = (await this.q(`SELECT COALESCE(SUM(sg * l.amount * d.exchange_rate), 0) AS gross,
        COALESCE(SUM(sg * l.amount * d.exchange_rate) FILTER (WHERE tx.taxed), 0) AS taxable,
        COALESCE(SUM(sg * l.amount * d.exchange_rate) FILTER (WHERE NOT tx.taxed AND tx.exempt), 0) AS exempt
      FROM ar_document_lines l JOIN ar_documents d ON d.id = l.document_id
      CROSS JOIN LATERAL (SELECT CASE WHEN d.kind = 'credit_note' THEN -1 ELSE 1 END AS sg) s
      CROSS JOIN LATERAL (SELECT COALESCE(bool_or(x.amount > 0), false) AS taxed, COALESCE(bool_or(x.exempt_certificate IS NOT NULL), false) AS exempt FROM ar_document_taxes x WHERE x.document_id = l.document_id AND x.line_no = l.line_no) tx
      WHERE d.company_id = $1 AND d.status = 'posted' AND d.deleted_at IS NULL AND d.gl_date BETWEEN $2 AND $3`, [companyId, from, to]))[0];
    const use = await this.q(`SELECT t.jurisdiction, t.name, t.rate, SUM(t.base * d.exchange_rate) AS base, SUM(t.amount * d.exchange_rate) AS amount FROM ap_document_taxes t JOIN ap_documents d ON d.id = t.document_id
      WHERE d.company_id = $1 AND d.status = 'posted' AND d.deleted_at IS NULL AND d.gl_date BETWEEN $2 AND $3 AND t.amount > 0 GROUP BY t.jurisdiction, t.name, t.rate ORDER BY t.jurisdiction`, [companyId, from, to]);
    const sum = (f: (r: (typeof summary)[number]) => string, pred: (r: (typeof summary)[number]) => boolean = () => true) => summary.filter(pred).reduce((t, r) => t.plus(f(r)), new Decimal(0));
    const totals = { grossSales: D(t.gross).toFixed(), taxableSales: D(t.taxable).toFixed(), exemptSales: D(t.exempt).toFixed(), nonTaxableSales: D(t.gross).minus(t.taxable).minus(t.exempt).toFixed(), taxCollected: sum((r) => r.tax).toFixed(), ivuCollected: sum((r) => r.tax, (r) => r.taxType === 'ivu').toFixed(), salesTaxCollected: sum((r) => r.tax, (r) => r.taxType !== 'ivu').toFixed(), useTaxDue: use.reduce((t, r) => t.plus(r.amount), new Decimal(0)).toFixed() };
    return { from, to, currency: (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency, rows: summary, useTax: use.map((r) => ({ jurisdiction: r.jurisdiction, name: r.name, rate: D(r.rate).toFixed(), base: D(r.base).toFixed(), tax: D(r.amount).toFixed() })), totals };
  }

  /** Direct-method statement of cash flows from the ledger lines of the company's bank accounts. */
  async cashFlow(companyId: string, from: string, to: string) {
    const cash = (await this.q('SELECT gl_account_id FROM bank_accounts WHERE company_id = $1 AND deleted_at IS NULL', [companyId])).map((r) => r.gl_account_id as string);
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    const empty = { from, to, currency: base, cashAccounts: cash.length, openingCash: '0', sections: CASH_CATEGORIES.map((category) => ({ category, lines: [] as { accountId: string; code: string; name: string; amount: string }[], total: '0' })), netChange: '0', closingCash: '0', reconciles: true };
    if (!cash.length) return empty;
    const bal = async (asOfExclusive: string | null, upTo: string | null) => D((await this.q(`SELECT COALESCE(SUM(jl.debit_base - jl.credit_base), 0) AS v FROM gl_journal_lines jl JOIN gl_journals j ON j.id = jl.journal_id
      WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.book_id = (SELECT id FROM gl_books WHERE company_id = $1 AND is_primary) AND jl.account_id = ANY($2::uuid[]) AND ($3::date IS NULL OR j.entry_date < $3) AND ($4::date IS NULL OR j.entry_date <= $4)`, [companyId, cash, asOfExclusive, upTo]))[0].v);
    const opening = await bal(from, null), closing = await bal(null, to);
    const rows = await this.q(`SELECT a.id, a.code, a.name, a.type, SUM(jl.credit_base - jl.debit_base) AS amount FROM gl_journal_lines jl JOIN gl_journals j ON j.id = jl.journal_id JOIN gl_accounts a ON a.id = jl.account_id
      WHERE j.company_id = $1 AND j.status = 'posted' AND j.deleted_at IS NULL AND j.book_id = (SELECT id FROM gl_books WHERE company_id = $1 AND is_primary) AND j.entry_date BETWEEN $2 AND $3 AND NOT (jl.account_id = ANY($4::uuid[]))
        AND EXISTS (SELECT 1 FROM gl_journal_lines c WHERE c.journal_id = j.id AND c.account_id = ANY($4::uuid[]))
      GROUP BY a.id, a.code, a.name, a.type HAVING SUM(jl.credit_base - jl.debit_base) <> 0 ORDER BY a.code`, [companyId, from, to, cash]);
    const sections = CASH_CATEGORIES.map((category: CashCategory) => {
      const lines = rows.filter((r) => classifyCash(r.type, r.code) === category).map((r) => ({ accountId: r.id as string, code: r.code as string, name: r.name as string, amount: D(r.amount).toFixed() }));
      return { category, lines, total: lines.reduce((t, l) => t.plus(l.amount), new Decimal(0)).toFixed() };
    });
    const net = sections.reduce((t, s) => t.plus(s.total), new Decimal(0));
    return { from, to, currency: base, cashAccounts: cash.length, openingCash: opening.toFixed(), sections, netChange: net.toFixed(), closingCash: closing.toFixed(), reconciles: opening.plus(net).eq(closing) };
  }
}
