import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { ApService } from '../ap/ap.service';
import { AuditService } from '../audit/audit.service';
import { PostingService } from '../gl/posting.service';
import type { AuthUser } from '../iam/iam.service';
import { InvGlService } from '../inv/inv-gl.service';
import { evaluateMatch, varianceLines, type MatchException, type Tolerances } from './matching-rules';

export const MATCH_ENTITY = 'proc_match';
const day = (v: Date | string) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));
const D = (v: Decimal.Value) => new Decimal(v);

@Injectable()
export class MatchingService implements OnModuleInit {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly ap: ApService, private readonly invGl: InvGlService, private readonly posting: PostingService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  onModuleInit() {
    // Unresolved exceptions keep the invoice from being submitted or posted; a posted price variance cannot be silently voided.
    this.ap.addGuard('validate', async (companyId, d) => (d.kind === 'invoice' ? this.blockingErrors(companyId, d.id) : []));
    this.ap.addGuard('void', async (companyId, d) => ((await this.q('SELECT 1 FROM proc_matches WHERE document_id = $1 AND company_id = $2 AND variance_posted AND variance_amount <> 0 LIMIT 1', [d.id, companyId])).length ? ['This invoice carries a posted price variance; issue a credit note instead of voiding it'] : []));
    this.ap.addPostHook(async (companyId, d) => { await this.postVariances(companyId, d.id).catch(() => undefined); });
  }

  // ---- settings --------------------------------------------------------------------------
  async getSettings(companyId: string): Promise<Tolerances> {
    const r = (await this.q('SELECT qty_tolerance_pct, price_tolerance_pct, amount_tolerance FROM proc_match_settings WHERE company_id = $1', [companyId]))[0];
    return { qtyPct: String(r?.qty_tolerance_pct ?? '0'), pricePct: String(r?.price_tolerance_pct ?? '0'), amount: String(r?.amount_tolerance ?? '0') };
  }
  async setSettings(companyId: string, i: Partial<Tolerances>) {
    const cur = await this.getSettings(companyId); const n = { ...cur, ...i };
    await this.pool.query(`INSERT INTO proc_match_settings (company_id, qty_tolerance_pct, price_tolerance_pct, amount_tolerance) VALUES ($1,$2,$3,$4)
      ON CONFLICT (company_id) DO UPDATE SET qty_tolerance_pct = $2, price_tolerance_pct = $3, amount_tolerance = $4, updated_at = now()`, [companyId, n.qtyPct, n.pricePct, n.amount]);
    await this.audit.record({ entity: 'proc_match_settings', entityId: companyId, action: 'update', after: n, companyId });
    return this.getSettings(companyId);
  }

  // ---- matching --------------------------------------------------------------------------
  private async loadDoc(companyId: string, documentId: string) {
    const d = (await this.q('SELECT id, kind, status, supplier_id, currency FROM ap_documents WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [documentId, companyId]))[0];
    if (!d) throw new NotFoundException('Invoice not found');
    return d as { id: string; kind: string; status: string; supplier_id: string; currency: string };
  }
  private async facts(companyId: string, documentId: string, poLineId: string) {
    const r = (await this.q(`SELECT l.id, l.qty, l.unit_price, l.received_qty, l.product_id, o.status, o.vendor_id, p.type AS ptype,
        COALESCE((SELECT sum(m.qty) FROM proc_matches m JOIN ap_documents d ON d.id = m.document_id WHERE m.po_line_id = l.id AND m.document_id <> $3 AND d.status <> 'void' AND d.deleted_at IS NULL), 0) AS invoiced_before
      FROM proc_po_lines l JOIN proc_purchase_orders o ON o.id = l.po_id LEFT JOIN md_products p ON p.id = l.product_id WHERE l.id = $1 AND l.company_id = $2`, [poLineId, companyId, documentId]))[0];
    if (!r) throw new BadRequestException('Unknown purchase order line');
    return r;
  }

  /** Matches invoice lines to order lines (replacing earlier matches). Goods lines are redirected to the clearing account so the invoice relieves what the receipt accrued. */
  async match(companyId: string, user: AuthUser, documentId: string, links: { lineNo: number; poLineId: string }[]) {
    const doc = await this.loadDoc(companyId, documentId);
    if (doc.kind !== 'invoice') throw new BadRequestException('Only supplier invoices are matched');
    if (!['draft', 'rejected'].includes(doc.status)) throw new ConflictException('Only a draft invoice can be matched');
    if (!links.length) throw new BadRequestException('Link at least one line');
    const grni = (await this.invGl.getSettings(companyId)).grniAccountId;
    const tol = await this.getSettings(companyId);
    const seen = new Set<string>();
    const rows: { l: { lineNo: number; poLineId: string }; qty: string; price: string; total: string; stock: boolean; res: ReturnType<typeof evaluateMatch>; po: { price: string } }[] = [];
    for (const l of links) {
      if (seen.has(`${l.lineNo}`)) throw new BadRequestException('An invoice line can only be linked once');
      seen.add(`${l.lineNo}`);
      const line = (await this.q('SELECT quantity, unit_price, amount, tax_amount FROM ap_document_lines WHERE document_id = $1 AND line_no = $2', [documentId, l.lineNo]))[0];
      if (!line) throw new BadRequestException(`Invoice line ${l.lineNo} does not exist`);
      const f = await this.facts(companyId, documentId, l.poLineId);
      if (f.vendor_id !== doc.supplier_id) throw new BadRequestException('The order belongs to a different vendor');
      const qty = String(line.quantity);
      const price = line.unit_price !== null ? String(line.unit_price) : D(line.amount).div(qty).toDecimalPlaces(6).toFixed();
      const total = D(line.amount).plus(line.tax_amount).toFixed(2);
      const stock = f.ptype === 'goods';
      if (stock && !grni) throw new BadRequestException('Configure the inventory accounts (clearing account) first');
      const res = evaluateMatch({ qty, unitPrice: price, lineTotal: total, po: { status: f.status, qty: String(f.qty), price: String(f.unit_price) }, receivedNet: String(f.received_qty), invoicedBefore: String(f.invoiced_before) }, tol);
      rows.push({ l, qty, price, total, stock, res, po: { price: String(f.unit_price) } });
    }
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('DELETE FROM proc_matches WHERE document_id = $1', [documentId]);
      for (const r of rows) {
        await c.query('INSERT INTO proc_matches (id, company_id, document_id, line_no, po_line_id, qty, unit_price, po_price, line_total, variance_amount, is_stock, status, exceptions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
          [uuidv7(), companyId, documentId, r.l.lineNo, r.l.poLineId, r.qty, r.price, r.po.price, r.total, r.res.varianceAmount, r.stock, r.res.exceptions.length ? 'exception' : 'ok', JSON.stringify(r.res.exceptions)]);
        if (r.stock) await c.query('UPDATE ap_document_lines SET account_id = $3 WHERE document_id = $1 AND line_no = $2', [documentId, r.l.lineNo, grni]);
      }
      await this.audit.record({ entity: MATCH_ENTITY, entityId: documentId, action: 'match', after: { lines: rows.length, exceptions: rows.filter((r) => r.res.exceptions.length).length }, companyId, actor: { id: user.id, email: user.email } }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
    return this.get(companyId, documentId);
  }

  async clear(companyId: string, user: AuthUser, documentId: string) {
    const doc = await this.loadDoc(companyId, documentId);
    if (!['draft', 'rejected'].includes(doc.status)) throw new ConflictException('Only a draft invoice can be unmatched');
    await this.pool.query('DELETE FROM proc_matches WHERE document_id = $1 AND company_id = $2', [documentId, companyId]);
    await this.audit.record({ entity: MATCH_ENTITY, entityId: documentId, action: 'unmatch', after: {}, companyId, actor: { id: user.id, email: user.email } });
    return this.get(companyId, documentId);
  }

  /** Re-evaluates the live matches with today's receipts (a late receipt clears an exception) and re-applies the clearing account. Overridden lines stay overridden. */
  async refresh(companyId: string, documentId: string) {
    const doc = await this.loadDoc(companyId, documentId);
    const tol = await this.getSettings(companyId);
    const grni = (await this.invGl.getSettings(companyId)).grniAccountId;
    const editable = ['draft', 'rejected'].includes(doc.status);
    for (const m of await this.q('SELECT id, line_no, po_line_id, status FROM proc_matches WHERE document_id = $1 AND company_id = $2', [documentId, companyId])) {
      const line = (await this.q('SELECT quantity, unit_price, amount, tax_amount FROM ap_document_lines WHERE document_id = $1 AND line_no = $2', [documentId, m.line_no]))[0];
      if (!line) { if (editable) await this.pool.query('DELETE FROM proc_matches WHERE id = $1', [m.id]); continue; }
      const f = await this.facts(companyId, documentId, m.po_line_id);
      const qty = String(line.quantity);
      const price = line.unit_price !== null ? String(line.unit_price) : D(line.amount).div(qty).toDecimalPlaces(6).toFixed();
      const total = D(line.amount).plus(line.tax_amount).toFixed(2);
      const res = evaluateMatch({ qty, unitPrice: price, lineTotal: total, po: { status: f.status, qty: String(f.qty), price: String(f.unit_price) }, receivedNet: String(f.received_qty), invoicedBefore: String(f.invoiced_before) }, tol);
      const status = m.status === 'overridden' && res.exceptions.length ? 'overridden' : res.exceptions.length ? 'exception' : 'ok';
      if (editable || doc.status !== 'posted') await this.pool.query('UPDATE proc_matches SET qty = $2, unit_price = $3, po_price = $4, line_total = $5, variance_amount = $6, status = $7, exceptions = $8 WHERE id = $1 AND NOT variance_posted', [m.id, qty, price, f.unit_price, total, res.varianceAmount, status, JSON.stringify(res.exceptions)]);
      if (editable && f.ptype === 'goods' && grni) await this.pool.query('UPDATE ap_document_lines SET account_id = $3 WHERE document_id = $1 AND line_no = $2', [documentId, m.line_no, grni]);
    }
  }

  private async blockingErrors(companyId: string, documentId: string): Promise<string[]> {
    if (!(await this.q('SELECT 1 FROM proc_matches WHERE document_id = $1 LIMIT 1', [documentId])).length) return [];
    await this.refresh(companyId, documentId);
    const bad = await this.q(`SELECT line_no, exceptions FROM proc_matches WHERE document_id = $1 AND status = 'exception' ORDER BY line_no`, [documentId]);
    return bad.map((b) => `Line ${b.line_no} does not match its purchase order: ${(b.exceptions as MatchException[]).map((e) => e.message).join('; ')}`);
  }

  async get(companyId: string, documentId: string) {
    await this.loadDoc(companyId, documentId);
    await this.refresh(companyId, documentId);
    const lines = await this.q(`SELECT m.line_no, m.po_line_id, o.number AS po_number, pl.line_no AS po_line_no, pl.description, m.qty, m.unit_price, m.po_price, pl.received_qty, m.line_total, m.variance_amount, m.is_stock, m.status, m.exceptions, m.override_reason, m.override_at, m.variance_posted
      FROM proc_matches m JOIN proc_po_lines pl ON pl.id = m.po_line_id JOIN proc_purchase_orders o ON o.id = pl.po_id WHERE m.document_id = $1 AND m.company_id = $2 ORDER BY m.line_no`, [documentId, companyId]);
    const status = !lines.length ? 'unmatched' : lines.some((l) => l.status === 'exception') ? 'exception' : lines.some((l) => l.status === 'overridden') ? 'overridden' : 'matched';
    return { documentId, status, lines, totalVariance: lines.reduce((a, l) => a.plus(l.variance_amount), D(0)).toFixed(2) };
  }

  /** Authorized users accept the exceptions of an invoice (with a reason) so it can proceed. */
  async override(companyId: string, user: AuthUser, documentId: string, reason: string) {
    const doc = await this.loadDoc(companyId, documentId);
    await this.refresh(companyId, documentId);
    const r = await this.pool.query(`UPDATE proc_matches SET status = 'overridden', override_by = $3, override_reason = $4, override_at = now() WHERE document_id = $1 AND company_id = $2 AND status = 'exception'`, [documentId, companyId, user.id, reason]);
    if (!r.rowCount) throw new ConflictException('There are no unresolved exceptions on this invoice');
    await this.audit.record({ entity: MATCH_ENTITY, entityId: documentId, action: 'override', after: { reason, lines: r.rowCount, status: doc.status }, companyId, actor: { id: user.id, email: user.email } });
    return this.get(companyId, documentId);
  }

  /** Worklist: invoices that are waiting on a match exception. */
  async exceptions(companyId: string) {
    return this.q(`SELECT d.id AS document_id, d.supplier_ref, d.status AS document_status, p.legal_name AS supplier_name, d.total, m.line_no, m.exceptions, o.number AS po_number
      FROM proc_matches m JOIN ap_documents d ON d.id = m.document_id JOIN md_parties p ON p.id = d.supplier_id JOIN proc_po_lines pl ON pl.id = m.po_line_id JOIN proc_purchase_orders o ON o.id = pl.po_id
      WHERE m.company_id = $1 AND m.status = 'exception' AND d.status NOT IN ('void', 'posted') AND d.deleted_at IS NULL ORDER BY d.doc_date, m.line_no`, [companyId]);
  }

  // ---- accounting of price variances -------------------------------------------------------
  /** After a matched invoice posts, the difference between what it relieved and what the receipt accrued moves from the clearing account to the variance account. */
  async postVariances(companyId: string, documentId: string) {
    const doc = (await this.q('SELECT id, status, supplier_ref, gl_date, currency FROM ap_documents WHERE id = $1 AND company_id = $2', [documentId, companyId]))[0];
    if (!doc || doc.status !== 'posted') return { posted: 0 };
    const rows = await this.q('SELECT id, variance_amount FROM proc_matches WHERE document_id = $1 AND company_id = $2 AND is_stock AND NOT variance_posted', [documentId, companyId]);
    if (!rows.length) return { posted: 0 };
    const s = await this.invGl.getSettings(companyId);
    if (!s.grniAccountId || !s.ppvAccountId) throw new BadRequestException('Configure the inventory accounts first');
    const lines = varianceLines(rows.map((r) => ({ varianceAmount: String(r.variance_amount) })), s.grniAccountId, s.ppvAccountId, `Invoice price variance · ${doc.supplier_ref}`);
    if (lines) {
      const ev = await this.posting.emit(companyId, { eventType: 'proc.invoice_variance', sourceModule: 'proc', sourceRef: documentId, date: day(doc.gl_date), currency: String(doc.currency).trim(), payload: { documentId, _journal: { description: `Invoice price variance · ${doc.supplier_ref}`, lines } } });
      if (ev.status !== 'posted') throw new BadRequestException(`The variance entry could not be posted: ${ev.error ?? ev.status}`);
    }
    await this.pool.query('UPDATE proc_matches SET variance_posted = true WHERE id = ANY($1::uuid[])', [rows.map((r) => r.id)]);
    return { posted: rows.length };
  }
  /** Retries the variance entries of every posted, matched invoice that still lacks one. */
  async postPendingVariances(companyId: string) {
    let posted = 0;
    for (const d of await this.q(`SELECT DISTINCT m.document_id FROM proc_matches m JOIN ap_documents d ON d.id = m.document_id WHERE m.company_id = $1 AND m.is_stock AND NOT m.variance_posted AND d.status = 'posted'`, [companyId])) posted += (await this.postVariances(companyId, d.document_id)).posted;
    return { posted };
  }
}
