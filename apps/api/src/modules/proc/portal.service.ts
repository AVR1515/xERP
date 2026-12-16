import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { RfqService, type QuoteInput } from './rfq.service';

const VISIBLE_PO = ['approved', 'partially_received', 'received', 'closed'];

/** Supplier self-service. A portal user is an ordinary user linked to one supplier; every query is pinned to that supplier. */
@Injectable()
export class PortalService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly rfqs: RfqService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  // ---- administration (buyers) -----------------------------------------------------------
  async listUsers(companyId: string) {
    return this.q(`SELECT pu.user_id, u.email, u.full_name, pu.vendor_id, p.legal_name AS vendor_name, pu.created_at FROM proc_portal_users pu JOIN iam_users u ON u.id = pu.user_id JOIN md_parties p ON p.id = pu.vendor_id WHERE pu.company_id = $1 ORDER BY p.legal_name, u.email`, [companyId]);
  }
  async link(companyId: string, actor: AuthUser, userId: string, vendorId: string) {
    if (!(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_supplier', [vendorId, companyId])).length) throw new BadRequestException('The vendor must be a supplier of this company');
    if (!(await this.q('SELECT 1 FROM iam_users WHERE id = $1 AND deleted_at IS NULL', [userId])).length) throw new BadRequestException('Unknown user');
    await this.pool.query('INSERT INTO proc_portal_users (company_id, user_id, vendor_id, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (company_id, user_id) DO UPDATE SET vendor_id = EXCLUDED.vendor_id', [companyId, userId, vendorId, actor.id]);
    await this.audit.record({ entity: 'proc_portal_user', entityId: userId, action: 'link', after: { vendorId }, companyId, actor: { id: actor.id, email: actor.email } });
    return this.listUsers(companyId);
  }
  async unlink(companyId: string, actor: AuthUser, userId: string) {
    const r = await this.pool.query('DELETE FROM proc_portal_users WHERE company_id = $1 AND user_id = $2', [companyId, userId]);
    if (!r.rowCount) throw new NotFoundException('That user is not linked to a supplier');
    await this.audit.record({ entity: 'proc_portal_user', entityId: userId, action: 'unlink', after: {}, companyId, actor: { id: actor.id, email: actor.email } });
    return this.listUsers(companyId);
  }

  // ---- supplier side ---------------------------------------------------------------------
  private async vendorOf(companyId: string, user: AuthUser) {
    const v = (await this.q('SELECT pu.vendor_id, p.legal_name FROM proc_portal_users pu JOIN md_parties p ON p.id = pu.vendor_id WHERE pu.company_id = $1 AND pu.user_id = $2', [companyId, user.id]))[0];
    if (!v) throw new ForbiddenException('This account is not linked to a supplier');
    return { vendorId: v.vendor_id as string, name: v.legal_name as string };
  }
  async me(companyId: string, user: AuthUser) { const v = await this.vendorOf(companyId, user); return { vendorId: v.vendorId, name: v.name, email: user.email }; }

  async rfqList(companyId: string, user: AuthUser) {
    const { vendorId } = await this.vendorOf(companyId, user);
    return this.q(`SELECT r.id, r.number, r.title, r.status, r.due_date, EXISTS (SELECT 1 FROM proc_quotes q WHERE q.rfq_id = r.id AND q.vendor_id = $2) AS quoted
      FROM proc_rfqs r JOIN proc_rfq_vendors v ON v.rfq_id = r.id AND v.vendor_id = $2 WHERE r.company_id = $1 AND r.status IN ('sent', 'awarded', 'closed') AND r.deleted_at IS NULL ORDER BY r.created_at DESC`, [companyId, vendorId]);
  }
  /** Only this supplier's own bid is returned: competitors and the comparison stay hidden. */
  async rfqGet(companyId: string, user: AuthUser, id: string) {
    const { vendorId } = await this.vendorOf(companyId, user);
    const h = (await this.q(`SELECT r.id, r.number, r.title, r.status, r.due_date, r.notes FROM proc_rfqs r JOIN proc_rfq_vendors v ON v.rfq_id = r.id AND v.vendor_id = $3 WHERE r.id = $1 AND r.company_id = $2 AND r.status IN ('sent', 'awarded', 'closed') AND r.deleted_at IS NULL`, [id, companyId, vendorId]))[0];
    if (!h) throw new NotFoundException('RFQ not found');
    const lines = await this.q(`SELECT l.id, l.line_no, l.description, p.sku, l.qty, u.code AS uom, l.needed_by FROM proc_rfq_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms u ON u.id = l.uom_id WHERE l.rfq_id = $1 ORDER BY l.line_no`, [id]);
    const quote = (await this.q('SELECT id, quote_date, valid_until, lead_time_days, notes, total, status FROM proc_quotes WHERE rfq_id = $1 AND vendor_id = $2', [id, vendorId]))[0] ?? null;
    const quoted = quote ? await this.q('SELECT rfq_line_id, unit_price, amount, lead_time_days FROM proc_quote_lines WHERE quote_id = $1', [quote.id]) : [];
    return { ...h, lines, quote: quote && { ...quote, lines: quoted } };
  }
  async submitQuote(companyId: string, user: AuthUser, id: string, i: Omit<QuoteInput, 'vendorId'>) {
    const { vendorId } = await this.vendorOf(companyId, user);
    await this.rfqGet(companyId, user, id); // 404 unless invited
    await this.rfqs.quote(companyId, user, id, { ...i, vendorId });
    return this.rfqGet(companyId, user, id);
  }

  async orderList(companyId: string, user: AuthUser) {
    const { vendorId } = await this.vendorOf(companyId, user);
    return this.q(`SELECT o.id, o.number, o.status, o.order_date, o.expected_date, o.total, o.currency, a.status AS ack_status, a.promised_date
      FROM proc_purchase_orders o LEFT JOIN proc_po_acks a ON a.po_id = o.id WHERE o.company_id = $1 AND o.vendor_id = $2 AND o.deleted_at IS NULL AND o.status = ANY($3) ORDER BY o.order_date DESC, o.number DESC`, [companyId, vendorId, VISIBLE_PO]);
  }
  async orderGet(companyId: string, user: AuthUser, id: string) {
    const { vendorId } = await this.vendorOf(companyId, user);
    const o = (await this.q(`SELECT o.id, o.number, o.status, o.order_date, o.expected_date, o.total, o.currency, o.notes, a.status AS ack_status, a.promised_date, a.note AS ack_note FROM proc_purchase_orders o LEFT JOIN proc_po_acks a ON a.po_id = o.id WHERE o.id = $1 AND o.company_id = $2 AND o.vendor_id = $3 AND o.deleted_at IS NULL AND o.status = ANY($4)`, [id, companyId, vendorId, VISIBLE_PO]))[0];
    if (!o) throw new NotFoundException('Purchase order not found');
    const lines = await this.q(`SELECT l.id, l.line_no, l.description, p.sku, l.qty, u.code AS uom, l.unit_price, l.amount, l.received_qty, l.needed_by FROM proc_po_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms u ON u.id = l.uom_id WHERE l.po_id = $1 ORDER BY l.line_no`, [id]);
    return { ...o, lines };
  }
  async acknowledge(companyId: string, user: AuthUser, id: string, i: { status: 'accepted' | 'rejected'; promisedDate?: string | null; note?: string | null }) {
    const o = await this.orderGet(companyId, user, id);
    if (!['approved', 'partially_received'].includes(o.status)) throw new ConflictException('Only an open order can be acknowledged');
    if (i.status === 'rejected' && !i.note?.trim()) throw new BadRequestException('Explain why the order is rejected');
    await this.pool.query(`INSERT INTO proc_po_acks (po_id, company_id, status, promised_date, note, acked_by) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (po_id) DO UPDATE SET status = EXCLUDED.status, promised_date = EXCLUDED.promised_date, note = EXCLUDED.note, acked_by = EXCLUDED.acked_by, acked_at = now()`, [id, companyId, i.status, i.promisedDate ?? null, i.note ?? null, user.id]);
    await this.audit.record({ entity: 'proc_purchase_order', entityId: id, action: `supplier_${i.status}`, after: { promisedDate: i.promisedDate ?? null, note: i.note ?? null }, companyId, actor: { id: user.id, email: user.email } });
    return this.orderGet(companyId, user, id);
  }
  async invoices(companyId: string, user: AuthUser) {
    const { vendorId } = await this.vendorOf(companyId, user);
    return this.q(`SELECT d.number, d.supplier_ref, d.kind, d.doc_date, d.due_date, d.total, d.currency, d.status FROM ap_documents d WHERE d.company_id = $1 AND d.supplier_id = $2 AND d.deleted_at IS NULL AND d.status = 'posted' ORDER BY d.doc_date DESC`, [companyId, vendorId]);
  }
}
