import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../../db/db.module';
import { defaultTaxConfig } from '../hcm/payroll-rules';
import { form940, taxReturn, type FutaLine, type TaxRow } from './return-rules';

type Row = Record<string, unknown>;

/** Legal returns the platform did not already produce: sales / IVU tax returns and Form 940. */
@Injectable()
export class PackReportsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows as Row[]); }

  /** Sales / use tax (US) or IVU (PR) return data for a period, from posted AR documents and AP self-assessed use tax. Jurisdictions are split by the `US-PR` prefix. */
  async salesTaxReturn(companyId: string, q: { from: string; to: string; region?: 'US' | 'PR' }) {
    const region = q.region ?? 'US'; const pr = region === 'PR'; const like = 'US-PR%';
    const jur = pr ? `t.jurisdiction LIKE $4` : `t.jurisdiction NOT LIKE $4`;
    const rows = (await this.q(`SELECT t.jurisdiction, COALESCE(j.name, t.jurisdiction) AS jname, t.tax_type, t.name, t.rate::text AS rate, d.kind, (t.base * d.exchange_rate)::numeric(24,2)::text AS base, (t.amount * d.exchange_rate)::numeric(24,2)::text AS amount, t.exempt_certificate IS NOT NULL AS exempt
        FROM ar_document_taxes t JOIN ar_documents d ON d.id = t.document_id LEFT JOIN tax_jurisdictions j ON j.company_id = d.company_id AND upper(j.code) = upper(t.jurisdiction)
        WHERE d.company_id = $1 AND d.status = 'posted' AND d.doc_date BETWEEN $2::date AND $3::date AND ${jur}`, [companyId, q.from, q.to, like])).map((r): TaxRow => ({ jurisdiction: r.jurisdiction as string, jurisdictionName: r.jname as string, taxType: r.tax_type as string, name: r.name as string, rate: String(r.rate), kind: r.kind as string, base: r.base as string, amount: r.amount as string, exempt: r.exempt as boolean }));
    const docs = (await this.q(`SELECT d.kind, (d.subtotal * d.exchange_rate)::numeric(24,2)::text AS subtotal FROM ar_documents d WHERE d.company_id = $1 AND d.status = 'posted' AND d.doc_date BETWEEN $2::date AND $3::date
        AND ${pr ? '' : 'NOT '}(EXISTS (SELECT 1 FROM ar_document_taxes t WHERE t.document_id = d.id AND t.jurisdiction LIKE $4) OR upper(d.ship_to->>'state') = 'PR')`, [companyId, q.from, q.to, like])).map((r) => ({ kind: r.kind as string, subtotal: r.subtotal as string }));
    const use = (await this.q(`SELECT t.jurisdiction, t.name, t.rate::text AS rate, (t.base * d.exchange_rate)::numeric(24,2)::text AS base, (t.amount * d.exchange_rate)::numeric(24,2)::text AS amount FROM ap_document_taxes t JOIN ap_documents d ON d.id = t.document_id
        WHERE d.company_id = $1 AND d.status = 'posted' AND d.doc_date BETWEEN $2::date AND $3::date AND ${jur}`, [companyId, q.from, q.to, like])).map((r) => ({ jurisdiction: r.jurisdiction as string, name: r.name as string, rate: String(r.rate), base: r.base as string, amount: r.amount as string }));
    const supplier = (await this.q(`SELECT COALESCE(sum(d.tax_total * d.exchange_rate), 0)::numeric(24,2)::text AS s FROM ap_documents d WHERE d.company_id = $1 AND d.status = 'posted' AND d.kind = 'invoice' AND d.doc_date BETWEEN $2::date AND $3::date`, [companyId, q.from, q.to]))[0]!.s as string;
    const r = taxReturn(rows, docs, use, supplier);
    return { form: pr ? 'IVU' : 'SALES_TAX', region, from: q.from, to: q.to, ...r, useTax: use, warnings: ['Rates and filing rules change: verify against the state agency (US) or Hacienda/SURI (PR) before filing.', 'Supplier tax paid is informational; credits for tax paid on purchases are not applied automatically.'] };
  }

  /** Form 940 data for a year, from approved payroll runs and the company's tax configuration. */
  async form940(companyId: string, year: number) {
    const cfg = (await this.q('SELECT config FROM hcm_tax_years WHERE company_id = $1 AND tax_year = $2', [companyId, year]))[0]?.config as { futa?: { wageBase: string } } | undefined;
    const lines = (await this.q(`SELECT l.employee_id, l.region, l.fica_wages::text AS fica_wages, l.gross::text AS gross, COALESCE(l.employer_taxes->>'futa', '0') AS futa, r.pay_date::text AS pay_date
        FROM hcm_pay_lines l JOIN hcm_pay_runs r ON r.id = l.run_id WHERE l.company_id = $1 AND r.status IN ('approved', 'paid') AND r.pay_date BETWEEN $2::date AND $3::date`, [companyId, `${year}-01-01`, `${year}-12-31`])).map((r): FutaLine => ({ employeeId: r.employee_id as string, region: r.region as string, ficaWages: r.fica_wages as string, gross: r.gross as string, futa: r.futa as string, payDate: r.pay_date as string }));
    return form940(lines, cfg?.futa?.wageBase ?? defaultTaxConfig(year).futa.wageBase, year);
  }
}
