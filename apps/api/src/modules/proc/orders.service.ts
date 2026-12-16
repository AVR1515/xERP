import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { ApprovalsService, type Decision } from '../workflow/approvals.service';
import { releaseErrors } from './proc-rules';
import { lineAmount, total } from './requisition-rules';

export const PO_ENTITY = 'proc_purchase_order';
export interface PoLineIn { productId?: string | null; description?: string; qty: string; uomId?: string | null; unitPrice?: string; warehouseId?: string | null; accountId?: string | null; neededBy?: string | null; requisitionLineId?: string | null; rfqLineId?: string | null }
export interface PoInput { vendorId: string; orderDate?: string; expectedDate?: string | null; warehouseId?: string | null; paymentTermsId?: string | null; agreementId?: string | null; rfqId?: string | null; notes?: string | null; lines: PoLineIn[] }
const today = () => new Date().toISOString().slice(0, 10);
const day = (v: Date | string) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));
const EDITABLE = ['draft', 'rejected'];
const CANCELLABLE = ['draft', 'rejected', 'pending_approval', 'approved'];
const COLS = `o.id, o.number, o.status, o.vendor_id, v.legal_name AS vendor_name, o.order_date, o.expected_date, o.currency, o.warehouse_id, w.code AS warehouse_code, o.payment_terms_id, o.agreement_id, a.number AS agreement_number, o.rfq_id, o.notes, o.total, o.approval_id, o.approved_at, o.version`;
const FROM = `FROM proc_purchase_orders o JOIN md_parties v ON v.id = o.vendor_id LEFT JOIN inv_warehouses w ON w.id = o.warehouse_id LEFT JOIN proc_agreements a ON a.id = o.agreement_id`;

@Injectable()
export class PurchaseOrdersService implements OnModuleInit {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly approvals: ApprovalsService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }
  onModuleInit() { this.approvals.onDecision((d) => this.onDecision(d)); }

  private async onDecision(d: Decision) {
    if (d.entityType !== PO_ENTITY) return;
    const to = d.status === 'approved' ? 'approved' : d.status === 'rejected' ? 'rejected' : null;
    if (!to) return;
    const r = await this.pool.query(`UPDATE proc_purchase_orders SET status = $3, approved_at = CASE WHEN $3 = 'approved' THEN now() ELSE NULL END, version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'pending_approval'`, [d.entityId, d.companyId, to]);
    if (r.rowCount) await this.audit.record({ entity: PO_ENTITY, entityId: d.entityId, action: `approval_${to}`, after: { requestId: d.requestId }, companyId: d.companyId, actor: d.decidedBy ? { id: d.decidedBy, email: '' } : null });
  }

  async list(companyId: string, f: { status?: string; vendorId?: string; q?: string }) {
    const where = ['o.company_id = $1', 'o.deleted_at IS NULL']; const p: unknown[] = [companyId];
    if (f.status) { p.push(f.status); where.push(`o.status = $${p.length}`); }
    if (f.vendorId) { p.push(f.vendorId); where.push(`o.vendor_id = $${p.length}`); }
    if (f.q) { p.push(`%${f.q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(o.number ILIKE $${p.length} OR v.legal_name ILIKE $${p.length})`); }
    return this.q(`SELECT ${COLS}, (SELECT count(*)::int FROM proc_po_lines l WHERE l.po_id = o.id) AS line_count ${FROM} WHERE ${where.join(' AND ')} ORDER BY o.order_date DESC, o.created_at DESC LIMIT 500`, p);
  }
  async get(companyId: string, id: string, db: Pick<Pool, 'query'> = this.pool) {
    const h = (await db.query(`SELECT ${COLS} ${FROM} WHERE o.id = $1 AND o.company_id = $2 AND o.deleted_at IS NULL`, [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Purchase order not found');
    const lines = (await db.query(`SELECT l.id, l.line_no, l.product_id, p.sku, l.description, l.qty, l.uom_id, um.code AS uom, l.unit_price, l.amount, l.received_qty, l.invoiced_qty, (l.qty - l.received_qty) AS outstanding_qty, l.warehouse_id, l.account_id, l.needed_by, l.requisition_line_id, l.rfq_line_id
      FROM proc_po_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms um ON um.id = l.uom_id WHERE l.po_id = $1 ORDER BY l.line_no`, [id])).rows;
    return { ...h, lines };
  }
  /** Open orders: approved or partly received orders with quantity still to arrive. */
  async open(companyId: string, vendorId?: string) {
    const p: unknown[] = [companyId]; let w = '';
    if (vendorId) { p.push(vendorId); w = ' AND o.vendor_id = $2'; }
    return this.q(`SELECT o.id AS po_id, o.number, o.status, v.legal_name AS vendor_name, o.agreement_id, l.id AS line_id, l.line_no, pr.sku, l.description, l.qty, l.received_qty, (l.qty - l.received_qty) AS outstanding_qty, l.unit_price, round((l.qty - l.received_qty) * l.unit_price, 2) AS outstanding_amount, COALESCE(l.needed_by, o.expected_date) AS due_date
      FROM proc_po_lines l JOIN proc_purchase_orders o ON o.id = l.po_id JOIN md_parties v ON v.id = o.vendor_id LEFT JOIN md_products pr ON pr.id = l.product_id
      WHERE o.company_id = $1 AND o.deleted_at IS NULL AND o.status IN ('approved', 'partially_received') AND l.qty > l.received_qty${w} ORDER BY due_date NULLS LAST, o.number, l.line_no LIMIT 1000`, p);
  }

  private async nextNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'PROC_PO', date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'PROC_PO', format: 'PO-{YYYY}-{N:5}', reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'PROC_PO', date, c);
    }
  }

  /** Reserves (+1) or releases (-1) what the order's lines consume: requisition quantities and blanket-agreement allowances. */
  private async effects(c: PoolClient, poId: string, sign: 1 | -1) {
    const po = (await c.query('SELECT agreement_id FROM proc_purchase_orders WHERE id = $1', [poId])).rows[0];
    const lines = (await c.query('SELECT product_id, qty, amount, requisition_line_id FROM proc_po_lines WHERE po_id = $1', [poId])).rows;
    const reqs = new Set<string>();
    for (const l of lines) {
      if (l.requisition_line_id) {
        const r = (await c.query('UPDATE proc_requisition_lines SET ordered_qty = ordered_qty + $2::numeric * $3 WHERE id = $1 RETURNING requisition_id, ordered_qty, qty', [l.requisition_line_id, l.qty, sign])).rows[0];
        if (r) { reqs.add(r.requisition_id); if (Number(r.ordered_qty) > Number(r.qty)) throw new BadRequestException('The order exceeds the quantity requested on the requisition'); }
      }
      if (po.agreement_id && l.product_id) {
        await c.query('UPDATE proc_agreement_lines SET released_qty = released_qty + $3::numeric * $4 WHERE agreement_id = $1 AND product_id = $2', [po.agreement_id, l.product_id, l.qty, sign]);
        await c.query('UPDATE proc_agreements SET released_amount = released_amount + $2::numeric * $3 WHERE id = $1', [po.agreement_id, l.amount, sign]);
      }
    }
    if (po.agreement_id && sign === 1) {
      if ((await c.query('SELECT 1 FROM proc_agreement_lines WHERE agreement_id = $1 AND max_qty IS NOT NULL AND released_qty > max_qty', [po.agreement_id])).rowCount) throw new BadRequestException('The release exceeds the agreed quantity');
      if ((await c.query('SELECT 1 FROM proc_agreements WHERE id = $1 AND total_limit IS NOT NULL AND released_amount > total_limit', [po.agreement_id])).rowCount) throw new BadRequestException('The release exceeds the agreement limit');
    }
    for (const r of reqs) {
      const open = (await c.query('SELECT 1 FROM proc_requisition_lines WHERE requisition_id = $1 AND ordered_qty < qty LIMIT 1', [r])).rowCount;
      await c.query(`UPDATE proc_requisitions SET status = $2, version = version + 1, updated_at = now() WHERE id = $1 AND status IN ('approved', 'ordered') AND status <> $2`, [r, open ? 'approved' : 'ordered']);
    }
  }

  private async writeLines(c: PoolClient, companyId: string, poId: string, h: { agreementId: string | null; orderDate: string; vendorId: string }, lines: PoLineIn[]) {
    if (!lines.length) throw new BadRequestException('Add at least one line');
    const agr = h.agreementId ? (await c.query('SELECT status, start_date, end_date, total_limit, released_amount FROM proc_agreements WHERE id = $1', [h.agreementId])).rows[0] : null;
    await c.query('DELETE FROM proc_po_lines WHERE po_id = $1', [poId]);
    let n = 0; const amounts: string[] = [];
    for (const l of lines) {
      let description = l.description?.trim() ?? ''; let uomId = l.uomId ?? null;
      if (l.productId) {
        const p = (await c.query('SELECT name, base_uom_id, is_purchasable, status FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [l.productId, companyId])).rows[0];
        if (!p) throw new BadRequestException('Unknown product');
        if (!p.is_purchasable || p.status !== 'active') throw new BadRequestException(`${p.name} is not available for purchase`);
        description = description || p.name; uomId = uomId ?? p.base_uom_id;
      }
      if (!description) throw new BadRequestException('Each line needs a product or a description');
      let price = l.unitPrice;
      if (agr) {
        const al = l.productId ? (await c.query('SELECT product_id, unit_price, max_qty FROM proc_agreement_lines WHERE agreement_id = $1 AND product_id = $2', [h.agreementId, l.productId])).rows[0] : undefined;
        price = price ?? (al ? String(al.unit_price) : undefined);
        if (price === undefined) throw new BadRequestException('The product is not covered by the agreement');
        const amount = lineAmount(l.qty, price);
        const errs = releaseErrors({ status: agr.status, startDate: day(agr.start_date), endDate: day(agr.end_date), totalLimit: agr.total_limit === null ? null : String(agr.total_limit), releasedAmount: '0' },
          al ? { productId: al.product_id, unitPrice: String(al.unit_price), maxQty: al.max_qty === null ? null : String(al.max_qty), releasedQty: '0' } : undefined, l.qty, price, amount, h.orderDate);
        if (errs.length) throw new BadRequestException(errs);
      }
      if (price === undefined) throw new BadRequestException('Each line needs a unit price');
      if (l.warehouseId && !(await c.query('SELECT 1 FROM inv_warehouses WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [l.warehouseId, companyId])).rowCount) throw new BadRequestException('Unknown warehouse');
      if (l.accountId && !(await c.query(`SELECT 1 FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND is_postable AND status = 'active'`, [l.accountId, companyId])).rowCount) throw new BadRequestException('Unknown or non-postable account');
      if (l.requisitionLineId) {
        const rl = (await c.query(`SELECT r.status FROM proc_requisition_lines rl JOIN proc_requisitions r ON r.id = rl.requisition_id WHERE rl.id = $1 AND rl.company_id = $2`, [l.requisitionLineId, companyId])).rows[0];
        if (!rl || !['approved', 'ordered'].includes(rl.status)) throw new BadRequestException('The requisition line is not approved');
      }
      const amount = lineAmount(l.qty, price); amounts.push(amount);
      await c.query('INSERT INTO proc_po_lines (id, po_id, company_id, line_no, product_id, description, qty, uom_id, unit_price, amount, warehouse_id, account_id, needed_by, requisition_line_id, rfq_line_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)',
        [uuidv7(), poId, companyId, ++n, l.productId ?? null, description, l.qty, uomId, price, amount, l.warehouseId ?? null, l.accountId ?? null, l.neededBy ?? null, l.requisitionLineId ?? null, l.rfqLineId ?? null]);
    }
    await c.query('UPDATE proc_purchase_orders SET total = $2 WHERE id = $1', [poId, total(amounts)]);
  }

  /** Creates a draft order inside the caller's transaction; returns its id. */
  async createIn(c: PoolClient, companyId: string, user: AuthUser, i: PoInput) {
    const vendor = (await c.query('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_supplier AND status = $3 AND deleted_at IS NULL', [i.vendorId, companyId, 'active'])).rowCount;
    if (!vendor) throw new BadRequestException('Unknown or inactive vendor');
    const cur = (await c.query('SELECT base_currency FROM org_companies WHERE id = $1', [companyId])).rows[0].base_currency as string;
    if (i.warehouseId && !(await c.query('SELECT 1 FROM inv_warehouses WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.warehouseId, companyId])).rowCount) throw new BadRequestException('Unknown warehouse');
    if (i.agreementId) {
      const a = (await c.query('SELECT vendor_id, currency FROM proc_agreements WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.agreementId, companyId])).rows[0];
      if (!a) throw new BadRequestException('Unknown agreement');
      if (a.vendor_id !== i.vendorId) throw new BadRequestException('The agreement belongs to a different vendor');
    }
    const id = uuidv7(); const date = i.orderDate ?? today();
    const number = await this.nextNumber(companyId, date, c);
    await c.query('INSERT INTO proc_purchase_orders (id, company_id, number, vendor_id, order_date, expected_date, currency, warehouse_id, payment_terms_id, agreement_id, rfq_id, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [id, companyId, number, i.vendorId, date, i.expectedDate ?? null, cur, i.warehouseId ?? null, i.paymentTermsId ?? null, i.agreementId ?? null, i.rfqId ?? null, i.notes ?? null, user.id]);
    await this.writeLines(c, companyId, id, { agreementId: i.agreementId ?? null, orderDate: date, vendorId: i.vendorId }, i.lines);
    await this.effects(c, id, 1);
    await this.audit.record({ entity: PO_ENTITY, entityId: id, action: 'create', after: { number, vendorId: i.vendorId }, companyId, actor: this.who(user) }, c);
    return id;
  }
  async create(companyId: string, user: AuthUser, i: PoInput) {
    const id = await this.tx((c) => this.createIn(c, companyId, user, i));
    return this.get(companyId, id);
  }

  private async lock(c: PoolClient, companyId: string, id: string) {
    const h = (await c.query('SELECT id, number, status, version, approval_id, vendor_id, order_date, agreement_id FROM proc_purchase_orders WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Purchase order not found');
    return h as { id: string; number: string; status: string; version: number; approval_id: string | null; vendor_id: string; order_date: Date | string; agreement_id: string | null };
  }

  async update(companyId: string, user: AuthUser, id: string, i: Partial<Omit<PoInput, 'vendorId' | 'agreementId' | 'rfqId'>> & { version: number }) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (!EDITABLE.includes(h.status)) throw new ConflictException(`A ${h.status.replace('_', ' ')} order cannot be edited`);
      if (h.version !== i.version) throw new ConflictException('The order was changed by someone else');
      const sets = ['version = version + 1', 'updated_at = now()', "status = 'draft'", 'approval_id = NULL']; const p: unknown[] = [id];
      const set = (col: string, v: unknown) => { p.push(v); sets.push(`${col} = $${p.length}`); };
      if (i.orderDate !== undefined) set('order_date', i.orderDate);
      if (i.expectedDate !== undefined) set('expected_date', i.expectedDate);
      if (i.warehouseId !== undefined) set('warehouse_id', i.warehouseId);
      if (i.paymentTermsId !== undefined) set('payment_terms_id', i.paymentTermsId);
      if (i.notes !== undefined) set('notes', i.notes);
      await c.query(`UPDATE proc_purchase_orders SET ${sets.join(', ')} WHERE id = $1`, p);
      if (i.lines) {
        await this.effects(c, id, -1);
        await this.writeLines(c, companyId, id, { agreementId: h.agreement_id, orderDate: i.orderDate ?? day(h.order_date), vendorId: h.vendor_id }, i.lines);
        await this.effects(c, id, 1);
      }
      await this.audit.record({ entity: PO_ENTITY, entityId: id, action: 'update', after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }

  async submit(companyId: string, user: AuthUser, id: string) {
    const o = await this.get(companyId, id);
    if (!EDITABLE.includes(o.status)) throw new ConflictException(`A ${o.status.replace('_', ' ')} order cannot be submitted`);
    if (!o.lines.length) throw new BadRequestException('Add at least one line');
    const amount = String(o.total);
    const policy = (await this.q(`SELECT 1 FROM wf_policies WHERE company_id = $1 AND entity_type = $2 AND active AND ($3::numeric >= COALESCE(min_amount, $3::numeric)) AND ($3::numeric <= COALESCE(max_amount, $3::numeric)) LIMIT 1`, [companyId, PO_ENTITY, amount]))[0];
    if (!policy) {
      await this.pool.query(`UPDATE proc_purchase_orders SET status = 'approved', approved_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: PO_ENTITY, entityId: id, action: 'submit', after: { approval: 'not required' }, companyId, actor: this.who(user) });
      return this.get(companyId, id);
    }
    await this.pool.query(`UPDATE proc_purchase_orders SET status = 'pending_approval', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    try {
      const req = await this.approvals.submit(companyId, user, { entityType: PO_ENTITY, entityId: id, amount, summary: `Purchase order ${o.number} · ${o.vendor_name}` });
      await this.pool.query('UPDATE proc_purchase_orders SET approval_id = $2 WHERE id = $1', [id, req.id]);
    } catch (e) {
      await this.pool.query('UPDATE proc_purchase_orders SET status = $2, version = version + 1 WHERE id = $1', [id, o.status]);
      throw e;
    }
    await this.audit.record({ entity: PO_ENTITY, entityId: id, action: 'submit', after: { approval: 'requested' }, companyId, actor: this.who(user) });
    return this.get(companyId, id);
  }

  async cancel(companyId: string, user: AuthUser, id: string, reason?: string) {
    let approvalId: string | null = null;
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (!CANCELLABLE.includes(h.status)) throw new ConflictException(`A ${h.status.replace('_', ' ')} order cannot be cancelled`);
      if ((await c.query('SELECT 1 FROM proc_po_lines WHERE po_id = $1 AND (received_qty > 0 OR invoiced_qty > 0) LIMIT 1', [id])).rowCount) throw new ConflictException('Part of this order has already been received or invoiced');
      if (h.status === 'pending_approval') approvalId = h.approval_id;
      await this.effects(c, id, -1);
      await c.query(`UPDATE proc_purchase_orders SET status = 'cancelled', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: PO_ENTITY, entityId: id, action: 'cancel', after: { reason: reason ?? null }, companyId, actor: this.who(user) }, c);
    });
    if (approvalId) await this.approvals.cancel(companyId, user, approvalId, reason).catch(() => undefined);
    return this.get(companyId, id);
  }

  /** Closes an order for further receiving (e.g. the vendor will not deliver the rest). */
  async close(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (!['approved', 'partially_received', 'received'].includes(h.status)) throw new ConflictException(`A ${h.status.replace('_', ' ')} order cannot be closed`);
      await c.query(`UPDATE proc_purchase_orders SET status = 'closed', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: PO_ENTITY, entityId: id, action: 'close', after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }
}
