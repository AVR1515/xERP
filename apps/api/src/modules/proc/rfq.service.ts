import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { compare } from './proc-rules';
import { PurchaseOrdersService } from './orders.service';
import { lineAmount, total } from './requisition-rules';

export const RFQ_ENTITY = 'proc_rfq';
export interface RfqLineIn { productId?: string | null; description?: string; qty: string; uomId?: string | null; neededBy?: string | null; requisitionLineId?: string | null }
export interface RfqInput { title: string; requisitionId?: string | null; dueDate?: string | null; notes?: string | null; vendorIds: string[]; lines?: RfqLineIn[] }
export interface QuoteInput { vendorId: string; quoteDate?: string; validUntil?: string | null; leadTimeDays?: number | null; paymentTermsId?: string | null; notes?: string | null; lines: { rfqLineId: string; unitPrice: string; leadTimeDays?: number | null }[] }
const today = () => new Date().toISOString().slice(0, 10);
const day = (v: Date | string) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));

@Injectable()
export class RfqService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly orders: PurchaseOrdersService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  private async nextNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'PROC_RFQ', date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'PROC_RFQ', format: 'RFQ-{YYYY}-{N:5}', reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'PROC_RFQ', date, c);
    }
  }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }

  async list(companyId: string, status?: string) {
    const p: unknown[] = [companyId]; let w = '';
    if (status) { p.push(status); w = ' AND r.status = $2'; }
    return this.q(`SELECT r.id, r.number, r.status, r.title, r.rfq_date, r.due_date, r.currency, rq.number AS requisition_number,
        (SELECT count(*)::int FROM proc_rfq_lines l WHERE l.rfq_id = r.id) AS line_count,
        (SELECT count(*)::int FROM proc_rfq_vendors v WHERE v.rfq_id = r.id) AS vendor_count,
        (SELECT count(*)::int FROM proc_quotes qq WHERE qq.rfq_id = r.id) AS quote_count
      FROM proc_rfqs r LEFT JOIN proc_requisitions rq ON rq.id = r.requisition_id WHERE r.company_id = $1 AND r.deleted_at IS NULL${w} ORDER BY r.rfq_date DESC, r.created_at DESC LIMIT 500`, p);
  }
  async get(companyId: string, id: string, db: Pick<Pool, 'query'> = this.pool) {
    const h = (await db.query(`SELECT r.id, r.number, r.status, r.title, r.requisition_id, r.rfq_date, r.due_date, r.currency, r.notes, r.version FROM proc_rfqs r WHERE r.id = $1 AND r.company_id = $2 AND r.deleted_at IS NULL`, [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('RFQ not found');
    const lines = (await db.query(`SELECT l.id, l.line_no, l.product_id, p.sku, l.description, l.qty, l.uom_id, um.code AS uom, l.needed_by, l.requisition_line_id FROM proc_rfq_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms um ON um.id = l.uom_id WHERE l.rfq_id = $1 ORDER BY l.line_no`, [id])).rows;
    const vendors = (await db.query(`SELECT v.vendor_id, pt.legal_name AS vendor_name, EXISTS (SELECT 1 FROM proc_quotes q WHERE q.rfq_id = v.rfq_id AND q.vendor_id = v.vendor_id) AS quoted FROM proc_rfq_vendors v JOIN md_parties pt ON pt.id = v.vendor_id WHERE v.rfq_id = $1 ORDER BY pt.legal_name`, [id])).rows;
    const quotes = (await db.query(`SELECT q.id, q.vendor_id, pt.legal_name AS vendor_name, q.status, q.quote_date, q.valid_until, q.lead_time_days, q.notes, q.total FROM proc_quotes q JOIN md_parties pt ON pt.id = q.vendor_id WHERE q.rfq_id = $1 ORDER BY pt.legal_name`, [id])).rows;
    return { ...h, lines, vendors, quotes };
  }

  private async checkVendors(c: PoolClient, companyId: string, ids: string[]) {
    if (!ids.length) throw new BadRequestException('Invite at least one vendor');
    for (const v of ids) if (!(await c.query('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_supplier AND deleted_at IS NULL', [v, companyId])).rowCount) throw new BadRequestException('Unknown vendor');
  }
  private async writeLines(c: PoolClient, companyId: string, id: string, lines: RfqLineIn[]) {
    if (!lines.length) throw new BadRequestException('Add at least one line');
    await c.query('DELETE FROM proc_rfq_lines WHERE rfq_id = $1', [id]);
    let n = 0;
    for (const l of lines) {
      let description = l.description?.trim() ?? ''; let uomId = l.uomId ?? null;
      if (l.productId) {
        const p = (await c.query('SELECT name, base_uom_id FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [l.productId, companyId])).rows[0];
        if (!p) throw new BadRequestException('Unknown product');
        description = description || p.name; uomId = uomId ?? p.base_uom_id;
      }
      if (!description) throw new BadRequestException('Each line needs a product or a description');
      await c.query('INSERT INTO proc_rfq_lines (id, rfq_id, company_id, line_no, product_id, description, qty, uom_id, needed_by, requisition_line_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [uuidv7(), id, companyId, ++n, l.productId ?? null, description, l.qty, uomId, l.neededBy ?? null, l.requisitionLineId ?? null]);
    }
  }

  async create(companyId: string, user: AuthUser, i: RfqInput) {
    const id = uuidv7();
    await this.tx(async (c) => {
      const cur = (await c.query('SELECT base_currency FROM org_companies WHERE id = $1', [companyId])).rows[0].base_currency as string;
      await this.checkVendors(c, companyId, i.vendorIds);
      let lines = i.lines;
      if (i.requisitionId) {
        const r = (await c.query('SELECT status FROM proc_requisitions WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [i.requisitionId, companyId])).rows[0];
        if (!r) throw new BadRequestException('Unknown requisition');
        if (r.status !== 'approved') throw new BadRequestException('Only an approved requisition can be sourced');
        if (!lines) {
          lines = (await c.query('SELECT id, product_id, description, qty - ordered_qty AS qty, uom_id, needed_by FROM proc_requisition_lines WHERE requisition_id = $1 AND qty > ordered_qty ORDER BY line_no', [i.requisitionId])).rows
            .map((l) => ({ productId: l.product_id, description: l.description, qty: String(l.qty), uomId: l.uom_id, neededBy: l.needed_by ? day(l.needed_by) : null, requisitionLineId: l.id }));
          if (!lines.length) throw new BadRequestException('The requisition has nothing left to order');
        }
      }
      if (!lines) throw new BadRequestException('Add at least one line');
      const date = today();
      const number = await this.nextNumber(companyId, date, c);
      await c.query('INSERT INTO proc_rfqs (id, company_id, number, title, requisition_id, rfq_date, due_date, currency, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, companyId, number, i.title, i.requisitionId ?? null, date, i.dueDate ?? null, cur, i.notes ?? null, user.id]);
      for (const v of new Set(i.vendorIds)) await c.query('INSERT INTO proc_rfq_vendors (rfq_id, vendor_id) VALUES ($1,$2)', [id, v]);
      await this.writeLines(c, companyId, id, lines);
      await this.audit.record({ entity: RFQ_ENTITY, entityId: id, action: 'create', after: { number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }

  private async lock(c: PoolClient, companyId: string, id: string) {
    const h = (await c.query('SELECT id, number, status, version FROM proc_rfqs WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('RFQ not found');
    return h as { id: string; number: string; status: string; version: number };
  }

  async update(companyId: string, user: AuthUser, id: string, i: Partial<RfqInput> & { version: number }) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (h.status !== 'draft') throw new ConflictException('Only a draft RFQ can be edited');
      if (h.version !== i.version) throw new ConflictException('The RFQ was changed by someone else');
      const sets = ['version = version + 1', 'updated_at = now()']; const p: unknown[] = [id];
      const set = (col: string, v: unknown) => { p.push(v); sets.push(`${col} = $${p.length}`); };
      if (i.title !== undefined) set('title', i.title);
      if (i.dueDate !== undefined) set('due_date', i.dueDate);
      if (i.notes !== undefined) set('notes', i.notes);
      await c.query(`UPDATE proc_rfqs SET ${sets.join(', ')} WHERE id = $1`, p);
      if (i.vendorIds) { await this.checkVendors(c, companyId, i.vendorIds); await c.query('DELETE FROM proc_rfq_vendors WHERE rfq_id = $1', [id]); for (const v of new Set(i.vendorIds)) await c.query('INSERT INTO proc_rfq_vendors (rfq_id, vendor_id) VALUES ($1,$2)', [id, v]); }
      if (i.lines) await this.writeLines(c, companyId, id, i.lines);
      await this.audit.record({ entity: RFQ_ENTITY, entityId: id, action: 'update', after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }

  async send(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (h.status !== 'draft') throw new ConflictException(`A ${h.status} RFQ cannot be sent`);
      await c.query(`UPDATE proc_rfqs SET status = 'sent', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: RFQ_ENTITY, entityId: id, action: 'send', after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }

  /** Records (or replaces) a vendor's bid; the vendor must be invited and may leave lines unquoted. */
  async quote(companyId: string, user: AuthUser, id: string, i: QuoteInput) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (h.status !== 'sent') throw new ConflictException('Quotes can only be recorded while the RFQ is open');
      if (!(await c.query('SELECT 1 FROM proc_rfq_vendors WHERE rfq_id = $1 AND vendor_id = $2', [id, i.vendorId])).rowCount) throw new BadRequestException('That vendor was not invited');
      if (!i.lines.length) throw new BadRequestException('Quote at least one line');
      const rl = new Map((await c.query('SELECT id, qty FROM proc_rfq_lines WHERE rfq_id = $1', [id])).rows.map((l) => [l.id as string, String(l.qty)]));
      const seen = new Set<string>();
      for (const l of i.lines) { if (!rl.has(l.rfqLineId)) throw new BadRequestException('Unknown RFQ line'); if (seen.has(l.rfqLineId)) throw new BadRequestException('A line was quoted twice'); seen.add(l.rfqLineId); }
      await c.query('DELETE FROM proc_quotes WHERE rfq_id = $1 AND vendor_id = $2', [id, i.vendorId]);
      const qid = uuidv7();
      const amounts = i.lines.map((l) => lineAmount(rl.get(l.rfqLineId)!, l.unitPrice));
      await c.query('INSERT INTO proc_quotes (id, rfq_id, company_id, vendor_id, quote_date, valid_until, lead_time_days, payment_terms_id, notes, total, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [qid, id, companyId, i.vendorId, i.quoteDate ?? today(), i.validUntil ?? null, i.leadTimeDays ?? null, i.paymentTermsId ?? null, i.notes ?? null, total(amounts), user.id]);
      let k = 0;
      for (const l of i.lines) await c.query('INSERT INTO proc_quote_lines (id, quote_id, rfq_line_id, unit_price, amount, lead_time_days) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), qid, l.rfqLineId, l.unitPrice, amounts[k++], l.leadTimeDays ?? null]);
      await this.audit.record({ entity: RFQ_ENTITY, entityId: id, action: 'quote', after: { vendorId: i.vendorId, total: total(amounts) }, companyId, actor: this.who(user) }, c);
    });
    return this.comparison(companyId, id);
  }

  async comparison(companyId: string, id: string) {
    const r = await this.get(companyId, id);
    const ql = await this.q('SELECT q.id AS quote_id, ql.rfq_line_id, ql.unit_price, ql.lead_time_days FROM proc_quote_lines ql JOIN proc_quotes q ON q.id = ql.quote_id WHERE q.rfq_id = $1', [id]);
    const cmp = compare(r.lines.map((l: { id: string; qty: string }) => ({ id: l.id, qty: String(l.qty) })), r.quotes.map((q: { id: string; vendor_id: string }) => ({ id: q.id, vendorId: q.vendor_id, lines: ql.filter((x) => x.quote_id === q.id).map((x) => ({ rfqLineId: x.rfq_line_id, unitPrice: String(x.unit_price), leadTimeDays: x.lead_time_days })) })));
    return { rfq: r, ...cmp };
  }

  /** Awards each chosen line to a quote and creates one draft purchase order per winning vendor. */
  async award(companyId: string, user: AuthUser, id: string, awards: { rfqLineId: string; quoteId: string }[]) {
    if (!awards.length) throw new BadRequestException('Choose at least one line to award');
    const poIds: string[] = [];
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (h.status !== 'sent') throw new ConflictException('Only an open RFQ can be awarded');
      const rfq = (await c.query('SELECT requisition_id FROM proc_rfqs WHERE id = $1', [id])).rows[0];
      const byQuote = new Map<string, string[]>();
      const lineSeen = new Set<string>();
      for (const a of awards) {
        if (lineSeen.has(a.rfqLineId)) throw new BadRequestException('A line can only be awarded once');
        lineSeen.add(a.rfqLineId);
        byQuote.set(a.quoteId, [...(byQuote.get(a.quoteId) ?? []), a.rfqLineId]);
      }
      for (const [quoteId, lineIds] of byQuote) {
        const q = (await c.query('SELECT id, vendor_id, payment_terms_id, valid_until FROM proc_quotes WHERE id = $1 AND rfq_id = $2', [quoteId, id])).rows[0];
        if (!q) throw new BadRequestException('Unknown quote');
        if (q.valid_until && day(q.valid_until) < today()) throw new BadRequestException('A quote has expired');
        const lines = [];
        for (const lid of lineIds) {
          const l = (await c.query(`SELECT l.id, l.product_id, l.description, l.qty, l.uom_id, l.needed_by, l.requisition_line_id, ql.unit_price
            FROM proc_rfq_lines l JOIN proc_quote_lines ql ON ql.rfq_line_id = l.id AND ql.quote_id = $2 WHERE l.id = $1 AND l.rfq_id = $3`, [lid, quoteId, id])).rows[0];
          if (!l) throw new BadRequestException('That quote did not price the line');
          lines.push({ productId: l.product_id, description: l.description, qty: String(l.qty), uomId: l.uom_id, unitPrice: String(l.unit_price), neededBy: l.needed_by ? day(l.needed_by) : null, requisitionLineId: l.requisition_line_id, rfqLineId: l.id });
        }
        const po = await this.orders.createIn(c, companyId, user, { vendorId: q.vendor_id, paymentTermsId: q.payment_terms_id, rfqId: id, notes: `RFQ ${h.number}`, lines });
        poIds.push(po);
        await c.query(`UPDATE proc_quotes SET status = 'awarded' WHERE id = $1`, [quoteId]);
      }
      await c.query(`UPDATE proc_quotes SET status = 'rejected' WHERE rfq_id = $1 AND status = 'submitted'`, [id]);
      await c.query(`UPDATE proc_rfqs SET status = 'awarded', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: RFQ_ENTITY, entityId: id, action: 'award', after: { orders: poIds.length }, companyId, actor: this.who(user) }, c);
      void rfq;
    });
    return { rfq: await this.get(companyId, id), orders: await Promise.all(poIds.map((p) => this.orders.get(companyId, p))) };
  }

  async close(companyId: string, user: AuthUser, id: string, cancel: boolean) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (!['draft', 'sent'].includes(h.status)) throw new ConflictException(`A ${h.status} RFQ cannot be ${cancel ? 'cancelled' : 'closed'}`);
      await c.query('UPDATE proc_rfqs SET status = $2, version = version + 1, updated_at = now() WHERE id = $1', [id, cancel ? 'cancelled' : 'closed']);
      await this.audit.record({ entity: RFQ_ENTITY, entityId: id, action: cancel ? 'cancel' : 'close', after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }
}
