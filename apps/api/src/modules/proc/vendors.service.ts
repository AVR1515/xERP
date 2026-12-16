import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { computeScore, type Metrics } from './vendor-rules';

const today = () => new Date().toISOString().slice(0, 10);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const pctOf = (a: unknown, b: unknown) => (num(b) ? Math.round((Number(a) / Number(b)) * 10000) / 100 : null);
export interface Rating { quality: number; delivery: number; price: number; service: number; comment?: string | null; ratedOn?: string }

/** Vendor evaluation: objective metrics from orders, receipts, returns and invoice matching, plus buyers' ratings. */
@Injectable()
export class VendorsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async vendor(companyId: string, id: string) {
    const v = (await this.q('SELECT id, code, legal_name FROM md_parties WHERE id = $1 AND company_id = $2 AND is_supplier', [id, companyId]))[0];
    if (!v) throw new NotFoundException('Vendor not found');
    return v as { id: string; code: string; legal_name: string };
  }

  async rate(companyId: string, user: AuthUser, vendorId: string, i: Rating) {
    await this.vendor(companyId, vendorId);
    for (const k of ['quality', 'delivery', 'price', 'service'] as const) if (!Number.isInteger(i[k]) || i[k] < 1 || i[k] > 5) throw new BadRequestException(`${k} must be a whole number from 1 to 5`);
    const id = uuidv7();
    await this.pool.query('INSERT INTO proc_vendor_ratings (id, company_id, vendor_id, rated_on, quality, delivery, price, service, comment, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, companyId, vendorId, i.ratedOn ?? today(), i.quality, i.delivery, i.price, i.service, i.comment ?? null, user.id]);
    await this.audit.record({ entity: 'proc_vendor_rating', entityId: id, action: 'create', after: { vendorId, quality: i.quality, delivery: i.delivery, price: i.price, service: i.service }, companyId, actor: { id: user.id, email: user.email } });
    return (await this.ratings(companyId, vendorId))[0];
  }
  async ratings(companyId: string, vendorId: string) {
    await this.vendor(companyId, vendorId);
    return this.q(`SELECT r.id, r.rated_on, r.quality, r.delivery, r.price, r.service, r.comment, u.email AS rated_by FROM proc_vendor_ratings r LEFT JOIN iam_users u ON u.id = r.created_by WHERE r.company_id = $1 AND r.vendor_id = $2 ORDER BY r.rated_on DESC, r.created_at DESC`, [companyId, vendorId]);
  }

  private async metrics(companyId: string, vendorId: string, from: string, to: string) {
    const p = [companyId, vendorId, from, to];
    const del = (await this.q(`SELECT count(*) FILTER (WHERE COALESCE(pl.needed_by, o.expected_date) IS NOT NULL)::int AS dated, count(*) FILTER (WHERE r.receipt_date <= COALESCE(pl.needed_by, o.expected_date))::int AS on_time
      FROM proc_receipt_lines rl JOIN proc_receipts r ON r.id = rl.receipt_id JOIN proc_po_lines pl ON pl.id = rl.po_line_id JOIN proc_purchase_orders o ON o.id = pl.po_id
      WHERE r.company_id = $1 AND r.vendor_id = $2 AND r.receipt_date BETWEEN $3 AND $4`, p))[0];
    const fill = (await this.q(`SELECT COALESCE(sum(pl.qty), 0) AS ordered, COALESCE(sum(LEAST(pl.received_qty, pl.qty)), 0) AS received
      FROM proc_po_lines pl JOIN proc_purchase_orders o ON o.id = pl.po_id
      WHERE o.company_id = $1 AND o.vendor_id = $2 AND o.deleted_at IS NULL AND o.order_date BETWEEN $3 AND $4 AND o.status IN ('approved', 'partially_received', 'received', 'closed')
        AND (pl.received_qty >= pl.qty OR COALESCE(pl.needed_by, o.expected_date, o.order_date) < CURRENT_DATE)`, p))[0];
    const spend = (await this.q(`SELECT COALESCE(sum(total), 0) AS spend, count(*)::int AS orders FROM proc_purchase_orders WHERE company_id = $1 AND vendor_id = $2 AND deleted_at IS NULL AND order_date BETWEEN $3 AND $4 AND status IN ('approved', 'partially_received', 'received', 'closed')`, p))[0];
    const rec = (await this.q(`SELECT COALESCE(sum(rl.qty), 0) AS q FROM proc_receipt_lines rl JOIN proc_receipts r ON r.id = rl.receipt_id WHERE r.company_id = $1 AND r.vendor_id = $2 AND r.receipt_date BETWEEN $3 AND $4`, p))[0];
    const ret = (await this.q(`SELECT COALESCE(sum(l.qty), 0) AS q, count(DISTINCT t.id)::int AS n FROM proc_return_lines l JOIN proc_returns t ON t.id = l.return_id WHERE t.company_id = $1 AND t.vendor_id = $2 AND t.return_date BETWEEN $3 AND $4`, p))[0];
    const price = (await this.q(`SELECT COALESCE(sum(GREATEST(m.variance_amount, 0)), 0) AS over, COALESCE(sum(m.line_total), 0) AS total, count(*) FILTER (WHERE m.status = 'overridden')::int AS overridden
      FROM proc_matches m JOIN ap_documents d ON d.id = m.document_id WHERE m.company_id = $1 AND d.supplier_id = $2 AND d.status = 'posted' AND d.gl_date BETWEEN $3 AND $4`, p))[0];
    const rat = (await this.q(`SELECT avg((quality + delivery + price + service) / 4.0) AS avg, count(*)::int AS n FROM proc_vendor_ratings WHERE company_id = $1 AND vendor_id = $2 AND rated_on BETWEEN $3 AND $4`, p))[0];
    const metrics: Metrics = { onTimePct: del.dated ? pctOf(del.on_time, del.dated) : null, fillPct: pctOf(fill.received, fill.ordered), returnPct: num(rec.q) ? pctOf(ret.q, rec.q) : null, priceVarPct: num(price.total) ? pctOf(price.over, price.total) : null, ratingAvg: rat.n ? Math.round(Number(rat.avg) * 100) / 100 : null };
    return { metrics, facts: { orders: spend.orders, spend: Number(spend.spend).toFixed(2), receiptLinesDated: del.dated, returns: ret.n, overriddenMatches: price.overridden, ratings: rat.n } };
  }

  async scorecard(companyId: string, vendorId: string, from?: string, to?: string) {
    const v = await this.vendor(companyId, vendorId);
    const t = to ?? today(); const f = from ?? new Date(Date.parse(t) - 365 * 86400000).toISOString().slice(0, 10);
    const { metrics, facts } = await this.metrics(companyId, vendorId, f, t);
    return { vendorId, code: v.code, name: v.legal_name, from: f, to: t, metrics, ...computeScore(metrics), ...facts };
  }

  /** Ranking of every supplier with activity in the period, best first. */
  async ranking(companyId: string, from?: string, to?: string) {
    const t = to ?? today(); const f = from ?? new Date(Date.parse(t) - 365 * 86400000).toISOString().slice(0, 10);
    const ids = await this.q(`SELECT DISTINCT vendor_id AS id FROM proc_purchase_orders WHERE company_id = $1 AND deleted_at IS NULL AND order_date BETWEEN $2 AND $3 AND status IN ('approved', 'partially_received', 'received', 'closed')
      UNION SELECT DISTINCT vendor_id FROM proc_vendor_ratings WHERE company_id = $1 AND rated_on BETWEEN $2 AND $3`, [companyId, f, t]);
    const rows = [];
    for (const r of ids) rows.push(await this.scorecard(companyId, r.id, f, t));
    return rows.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.name.localeCompare(b.name));
  }
}
