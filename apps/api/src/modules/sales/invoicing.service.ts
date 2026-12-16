import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { ArService } from '../ar/ar.service';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { SalesOrdersService } from './orders.service';
import { SalesPricingService } from './pricing.service';

export interface InvoiceInput { docDate?: string; shipTo?: { state?: string; county?: string; city?: string }; taxMode?: 'auto' | 'none'; memo?: string | null; lines?: { orderLineId: string; qty: string }[] }
const today = () => new Date().toISOString().slice(0, 10);

/** Billing from orders: invoices cover what has been delivered and not yet billed; returns are credited back to the customer. */
@Injectable()
export class SalesInvoicingService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly ar: ArService, private readonly orders: SalesOrdersService, private readonly pricing: SalesPricingService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  /** Documents (invoices and credit notes) created from an order. */
  async list(companyId: string, orderId: string) {
    await this.orders.get(companyId, orderId);
    return this.q(`SELECT i.document_id, i.kind, d.number, d.status, d.doc_date, d.total, d.currency, d.deleted_at IS NOT NULL AS deleted
      FROM sales_order_invoices i JOIN ar_documents d ON d.id = i.document_id WHERE i.company_id = $1 AND i.order_id = $2 AND d.deleted_at IS NULL ORDER BY d.created_at`, [companyId, orderId]);
  }

  private async revenueAccount(companyId: string) {
    const a = (await this.pricing.getSettings(companyId)).revenueAccountId;
    if (!a) throw new BadRequestException('Configure the sales revenue account first (Sales → Pricing)');
    return a;
  }
  private arBase(i: { docDate?: string; shipTo?: InvoiceInput['shipTo']; taxMode?: 'auto' | 'none'; memo?: string | null }, o: { customer_id: string; customer_po: string | null }, kind: 'invoice' | 'credit_note', paymentTermsId: string | null) {
    const taxMode = i.taxMode ?? (i.shipTo?.state ? 'auto' : 'none');
    return { customerId: o.customer_id, kind, poNumber: o.customer_po, docDate: i.docDate ?? today(), paymentTermsId, memo: i.memo ?? null, taxMode, ...(i.shipTo ? { shipTo: i.shipTo } : {}) } as const;
  }

  /** Creates a draft AR invoice for delivered-but-unbilled quantities (or the quantities given, never above that). */
  async invoice(companyId: string, user: AuthUser, orderId: string, i: InvoiceInput) {
    const o = await this.orders.get(companyId, orderId);
    if (['draft', 'pending_approval', 'rejected', 'cancelled'].includes(o.status)) throw new ConflictException(`A ${String(o.status).replace('_', ' ')} order cannot be invoiced`);
    const account = await this.revenueAccount(companyId);
    const lines = o.lines as { id: string; line_no: number; product_id: string | null; description: string; unit_price: string; delivered_qty: string; invoiced_qty: string }[];
    const want = new Map((i.lines ?? lines.map((l) => ({ orderLineId: l.id, qty: new Decimal(l.delivered_qty).minus(l.invoiced_qty).toFixed() }))).map((l) => [l.orderLineId, l.qty]));
    const picked: { l: (typeof lines)[0]; qty: string }[] = [];
    for (const [lineId, qty] of want) {
      const l = lines.find((x) => x.id === lineId);
      if (!l) throw new BadRequestException('The line does not belong to the order');
      const open = new Decimal(l.delivered_qty).minus(l.invoiced_qty);
      if (new Decimal(qty).gt(open)) throw new BadRequestException(`Only ${open.toFixed()} of "${l.description}" is delivered and not yet invoiced`);
      if (new Decimal(qty).gt(0)) picked.push({ l, qty });
    }
    if (!picked.length) throw new ConflictException('Nothing is delivered and waiting to be invoiced');
    const terms = (await this.q('SELECT payment_terms_id FROM md_parties WHERE id = $1', [o.customer_id]))[0]?.payment_terms_id ?? null;
    const doc = await this.ar.create(companyId, user.id, { ...this.arBase(i, o, 'invoice', terms), lines: picked.map((p) => ({ description: p.l.description, productId: p.l.product_id, accountId: account, quantity: p.qty, unitPrice: new Decimal(p.l.unit_price).toFixed() })) });
    await this.link(companyId, user, orderId, doc.id as string, 'invoice', picked.map((p) => ({ orderLineId: p.l.id, qty: p.qty })));
    await this.audit.record({ entity: 'sales_order', entityId: orderId, action: 'invoice', after: { documentId: doc.id, lines: picked.length }, companyId, actor: { id: user.id, email: user.email } });
    return doc;
  }

  private async link(companyId: string, user: AuthUser, orderId: string, documentId: string, kind: 'invoice' | 'credit_note', lines: { orderLineId: string; qty: string }[]) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const id = uuidv7();
      await c.query('INSERT INTO sales_order_invoices (id, company_id, order_id, document_id, kind, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, orderId, documentId, kind, user.id]);
      let n = 0;
      for (const l of lines) await c.query('INSERT INTO sales_order_invoice_lines (link_id, line_no, order_line_id, qty) VALUES ($1,$2,$3,$4)', [id, ++n, l.orderLineId, l.qty]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }

  /** Draft credit note for a customer return, at the prices the goods were sold for. One credit note per return. */
  async creditNote(companyId: string, user: AuthUser, returnId: string, i: Omit<InvoiceInput, 'lines'>) {
    const r = (await this.q('SELECT id, order_id, number, credit_note_id FROM sales_returns WHERE id = $1 AND company_id = $2', [returnId, companyId]))[0];
    if (!r) throw new NotFoundException('Return not found');
    if (r.credit_note_id) throw new ConflictException('A credit note was already created for this return');
    const o = await this.orders.get(companyId, r.order_id);
    const account = await this.revenueAccount(companyId);
    const rl = await this.q('SELECT l.order_line_id, l.qty FROM sales_return_lines l WHERE l.return_id = $1 ORDER BY l.line_no', [returnId]);
    const byId = new Map((o.lines as { id: string; description: string; product_id: string | null; unit_price: string }[]).map((l) => [l.id, l]));
    const terms = (await this.q('SELECT payment_terms_id FROM md_parties WHERE id = $1', [o.customer_id]))[0]?.payment_terms_id ?? null;
    const doc = await this.ar.create(companyId, user.id, { ...this.arBase({ ...i, memo: i.memo ?? `Return ${r.number}` }, o, 'credit_note', terms), lines: rl.map((x) => { const l = byId.get(x.order_line_id)!; return { description: l.description, productId: l.product_id, accountId: account, quantity: new Decimal(x.qty).toFixed(), unitPrice: new Decimal(l.unit_price).toFixed() }; }) });
    await this.link(companyId, user, r.order_id, doc.id as string, 'credit_note', rl.map((x) => ({ orderLineId: x.order_line_id, qty: new Decimal(x.qty).toFixed() })));
    await this.pool.query('UPDATE sales_returns SET credit_note_id = $2 WHERE id = $1', [returnId, doc.id]);
    await this.audit.record({ entity: 'sales_return', entityId: returnId, action: 'credit_note', after: { documentId: doc.id }, companyId, actor: { id: user.id, email: user.email } });
    return doc;
  }
}
