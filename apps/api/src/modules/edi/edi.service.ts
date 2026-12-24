import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { decryptSecret } from '../iam/crypto-secrets';
import { SalesOrdersService } from '../sales/orders.service';
import { build810, build850, build856, build997, envelope, fromX12Uom, parse850, parse997, parseX12, type AckSet, type Party } from './x12';

type Row = Record<string, unknown>;
const id = z.string().trim().regex(/^[A-Za-z0-9]{1,15}$/, 'Use 1–15 letters or digits'); const qual = z.string().regex(/^[A-Z0-9]{2}$/);
export const partnerIn = z.object({ partyId: z.string().uuid(), role: z.enum(['customer', 'supplier']), isaQualifier: qual.optional(), isaId: id, ourQualifier: qual.optional(), ourId: id, docTypes: z.array(z.enum(['850', '810', '856'])).min(1), usage: z.enum(['T', 'P']).optional(), active: z.boolean().optional() });
export const receiveIn = z.object({ content: z.string().min(1).max(5_000_000) });
export const positivePayQ = z.object({ batchId: z.string().uuid() });
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const D = (v: unknown) => String(v ?? '');
const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : D(v).slice(0, 10));

@Injectable()
export class EdiService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly orders: SalesOrdersService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> { const c = await this.pool.connect(); try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); } }
  private async nextControl(companyId: string, c: PoolClient) { return (await this.q('INSERT INTO edi_counters (company_id, last_control) VALUES ($1, 1) ON CONFLICT (company_id) DO UPDATE SET last_control = CASE WHEN edi_counters.last_control >= 999999999 THEN 1 ELSE edi_counters.last_control + 1 END RETURNING last_control', [companyId], c))[0]!.last_control as number; }

  // ---- partners ------------------------------------------------------------------------------------------------------------------
  partners(companyId: string) { return this.q(`SELECT p.id, p.party_id, m.legal_name AS party_name, p.role, p.isa_qualifier, p.isa_id, p.our_qualifier, p.our_id, p.doc_types, p.usage, p.active FROM edi_partners p JOIN md_parties m ON m.id = p.party_id WHERE p.company_id = $1 ORDER BY m.legal_name`, [companyId]); }
  async savePartner(companyId: string, user: AuthUser, i: z.infer<typeof partnerIn>) {
    const party = (await this.q('SELECT is_customer, is_supplier FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.partyId, companyId]))[0]; if (!party) throw new NotFoundException('Party not found');
    if (i.role === 'customer' ? !party.is_customer : !party.is_supplier) throw new BadRequestException(`The party is not a ${i.role}`);
    const bad = i.docTypes.filter((d) => (i.role === 'customer' ? !['850', '810', '856'].includes(d) : d !== '850')); if (bad.length) throw new BadRequestException(`Document ${bad.join(', ')} is not exchanged with a ${i.role}`);
    try { await this.q(`INSERT INTO edi_partners (id, company_id, party_id, role, isa_qualifier, isa_id, our_qualifier, our_id, doc_types, usage, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT (company_id, party_id) DO UPDATE SET role = $4, isa_qualifier = $5, isa_id = $6, our_qualifier = $7, our_id = $8, doc_types = $9, usage = $10, active = $11`, [uuidv7(), companyId, i.partyId, i.role, i.isaQualifier ?? 'ZZ', i.isaId.toUpperCase(), i.ourQualifier ?? 'ZZ', i.ourId.toUpperCase(), i.docTypes, i.usage ?? 'T', i.active ?? true]); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('Another partner already uses that interchange ID'); throw e; }
    await this.audit.record({ entity: 'edi_partner', entityId: i.partyId, action: 'save', after: { ...i }, companyId, actor: who(user) }); return (await this.partners(companyId)).find((p) => p.party_id === i.partyId)!;
  }
  private async partnerFor(companyId: string, partyId: string, docType: string) {
    const p = (await this.q('SELECT * FROM edi_partners WHERE company_id = $1 AND party_id = $2', [companyId, partyId]))[0]; if (!p || !p.active) throw new ConflictException('The party is not an active EDI trading partner');
    if (!(p.doc_types as string[]).includes(docType)) throw new ConflictException(`EDI ${docType} is not enabled for this partner`); return p;
  }

  // ---- outbound ------------------------------------------------------------------------------------------------------------------
  private async emit(companyId: string, user: AuthUser, partner: Row, docType: '850' | '810' | '856', functionalId: 'PO' | 'IN' | 'SH', segments: string[], ref: { type: string; id: string; number: string }) {
    return this.tx(async (c) => {
      const control = await this.nextControl(companyId, c); const us: Party = { qualifier: partner.our_qualifier as string, id: partner.our_id as string }; const them: Party = { qualifier: partner.isa_qualifier as string, id: partner.isa_id as string };
      const payload = envelope({ sender: us, receiver: them, control, usage: partner.usage as 'T', functionalId, at: new Date() }, [{ type: docType, segments }]); const mid = uuidv7();
      await this.q(`INSERT INTO edi_messages (id, company_id, partner_id, direction, doc_type, control_number, ref_type, ref_id, ref_number, status, payload, created_by) VALUES ($1,$2,$3,'out',$4,$5,$6,$7,$8,'generated',$9,$10)`, [mid, companyId, partner.id, docType, control, ref.type, ref.id, ref.number, payload, user.id], c);
      await this.audit.record({ entity: 'edi_message', entityId: mid, action: 'generate', after: { docType, control, ref: ref.number }, companyId, actor: who(user) }, c); return { id: mid, docType, controlNumber: control, refNumber: ref.number, payload };
    });
  }
  async purchaseOrder(companyId: string, user: AuthUser, poId: string) {
    const po = (await this.q(`SELECT o.id, o.number, o.status, o.order_date, o.currency, o.notes, o.vendor_id, v.legal_name AS vendor, c.name AS company FROM proc_purchase_orders o JOIN md_parties v ON v.id = o.vendor_id JOIN org_companies c ON c.id = o.company_id WHERE o.id = $1 AND o.company_id = $2 AND o.deleted_at IS NULL`, [poId, companyId]))[0]; if (!po) throw new NotFoundException('Purchase order not found');
    if (!['approved', 'partially_received', 'received'].includes(po.status as string)) throw new ConflictException('Only an approved purchase order can be sent by EDI');
    const partner = await this.partnerFor(companyId, po.vendor_id as string, '850');
    const lines = await this.q(`SELECT l.line_no, l.qty::text, l.unit_price::text AS price, l.description, p.sku, u.code AS uom FROM proc_po_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms u ON u.id = l.uom_id WHERE l.po_id = $1 ORDER BY l.line_no`, [poId]);
    return this.emit(companyId, user, partner, '850', 'PO', build850({ number: po.number as string, date: day(po.order_date), currency: po.currency as string, supplierName: po.vendor as string, buyerName: po.company as string, notes: po.notes as string | null, lines: lines.map((l) => ({ lineNo: l.line_no as number, qty: D(l.qty), uom: l.uom as string | null, price: D(l.price), sku: l.sku as string | null, description: D(l.description) })) }), { type: 'purchase_order', id: poId, number: po.number as string });
  }
  async invoice(companyId: string, user: AuthUser, docId: string) {
    const d = (await this.q(`SELECT d.id, d.number, d.kind, d.status, d.doc_date, d.due_date, d.po_number, d.currency, d.subtotal::text, d.tax_total::text, d.total::text, d.customer_id, cu.legal_name AS customer, c.name AS company FROM ar_documents d JOIN md_parties cu ON cu.id = d.customer_id JOIN org_companies c ON c.id = d.company_id WHERE d.id = $1 AND d.company_id = $2 AND d.deleted_at IS NULL`, [docId, companyId]))[0]; if (!d) throw new NotFoundException('Document not found');
    if (d.status !== 'posted') throw new ConflictException('Only a posted invoice or credit note can be sent by EDI'); if (!['invoice', 'credit_note'].includes(d.kind as string)) throw new ConflictException('Only invoices and credit notes are sent as EDI 810');
    const partner = await this.partnerFor(companyId, d.customer_id as string, '810');
    const lines = await this.q(`SELECT l.line_no, l.quantity::text AS qty, l.unit_price::text, l.amount::text, l.description, p.sku, u.code AS uom FROM ar_document_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms u ON u.id = p.base_uom_id WHERE l.document_id = $1 ORDER BY l.line_no`, [docId]);
    return this.emit(companyId, user, partner, '810', 'IN', build810({ number: d.number as string, date: day(d.doc_date), dueDate: d.due_date ? day(d.due_date) : null, kind: d.kind as string, poNumber: d.po_number as string | null, currency: d.currency as string, subtotal: D(d.subtotal), taxTotal: D(d.tax_total), total: D(d.total), sellerName: d.company as string, customerName: d.customer as string, lines: lines.map((l) => ({ lineNo: l.line_no as number, qty: D(l.qty), unitPrice: D(l.unit_price), amount: D(l.amount), sku: l.sku as string | null, description: D(l.description), uom: l.uom as string | null })) }), { type: 'ar_document', id: docId, number: d.number as string });
  }
  async shipNotice(companyId: string, user: AuthUser, deliveryId: string) {
    const d = (await this.q(`SELECT d.id, d.number, d.delivery_date, d.carrier, d.tracking_no, d.customer_id, cu.legal_name AS customer, c.name AS company, o.customer_po FROM sales_deliveries d JOIN md_parties cu ON cu.id = d.customer_id JOIN org_companies c ON c.id = d.company_id LEFT JOIN sales_orders o ON o.id = d.order_id WHERE d.id = $1 AND d.company_id = $2`, [deliveryId, companyId]))[0]; if (!d) throw new NotFoundException('Delivery not found');
    const partner = await this.partnerFor(companyId, d.customer_id as string, '856');
    const lines = await this.q(`SELECT l.description, l.qty::text, p.sku, u.code AS uom FROM sales_delivery_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms u ON u.id = l.uom_id WHERE l.delivery_id = $1 ORDER BY l.line_no`, [deliveryId]);
    return this.emit(companyId, user, partner, '856', 'SH', build856({ number: d.number as string, date: day(d.delivery_date), time: new Date().toISOString().slice(11, 16).replace(':', ''), poNumber: d.customer_po as string | null, carrier: d.carrier as string | null, tracking: d.tracking_no as string | null, shipFromName: d.company as string, shipToName: d.customer as string, lines: lines.map((l) => ({ sku: l.sku as string | null, qty: D(l.qty), uom: l.uom as string | null, description: D(l.description) })) }), { type: 'sales_delivery', id: deliveryId, number: d.number as string });
  }

  // ---- inbound -------------------------------------------------------------------------------------------------------------------
  /** Receives an interchange from a trading partner: validates it, turns each 850 into a draft sales order, applies 997s and returns our 997 for what was received. */
  async receive(companyId: string, user: AuthUser, content: string) {
    let ic; try { ic = parseX12(content); } catch (e) { throw new BadRequestException((e as Error).message); }
    const partner = (await this.q('SELECT * FROM edi_partners WHERE company_id = $1 AND isa_qualifier = $2 AND isa_id = $3 AND active', [companyId, ic.sender.qualifier, ic.sender.id]))[0]; if (!partner) throw new NotFoundException(`Unknown trading partner ${ic.sender.qualifier}:${ic.sender.id}`);
    if (ic.receiver.id !== partner.our_id) throw new BadRequestException('The interchange is not addressed to this company'); if (ic.errors.length) throw new BadRequestException(`Invalid interchange: ${ic.errors.join('; ')}`);
    const results: { docType: string; control: string; status: string; ref: string | null; errors: string[] }[] = []; const acks: { functionalId: string; control: string; sets: AckSet[] }[] = [];
    for (const g of ic.groups) {
      const sets: AckSet[] = [];
      for (const s of g.sets) {
        const dedupe = await this.q(`SELECT 1 FROM edi_messages WHERE company_id = $1 AND partner_id = $2 AND direction = 'in' AND doc_type = $3 AND control_number = $4`, [companyId, partner.id, s.type, Number(ic.control)]); let status = 'processed'; let ref: string | null = null; let errors: string[] = []; let detail: unknown = null;
        if (!['850', '997'].includes(s.type)) { status = 'rejected'; errors = [`Transaction set ${s.type} is not supported`]; }
        else if (!(partner.doc_types as string[]).includes(s.type) && s.type === '850') { status = 'rejected'; errors = ['EDI 850 is not enabled for this partner']; }
        else if (dedupe.length) { status = 'rejected'; errors = [`Interchange ${ic.control} was already received`]; }
        else if (s.type === '850') { const r = await this.handle850(companyId, user, partner, s); status = r.errors.length ? 'error' : 'processed'; errors = r.errors; ref = r.ref; detail = r.detail; }
        else { const a = parse997(s); const upd = await this.q(`UPDATE edi_messages SET status = $4 WHERE company_id = $1 AND partner_id = $2 AND direction = 'out' AND control_number = $3 AND status IN ('generated', 'acknowledged', 'rejected') RETURNING id`, [companyId, partner.id, Number(a.groupControl), a.results.every((x) => x.accepted) ? 'acknowledged' : 'rejected']); detail = { groupControl: a.groupControl, updated: upd.length }; }
        sets.push({ type: s.type, control: s.control, ok: status === 'processed', errors }); results.push({ docType: s.type, control: s.control, status, ref, errors });
        if (!dedupe.length) await this.q(`INSERT INTO edi_messages (id, company_id, partner_id, direction, doc_type, control_number, ref_type, ref_number, status, payload, detail, created_by) VALUES ($1,$2,$3,'in',$4,$5,$6,$7,$8,$9,$10,$11)`, [uuidv7(), companyId, partner.id, s.type, Number(ic.control), ref ? 'sales_order' : null, ref, status === 'processed' ? 'processed' : status === 'error' ? 'error' : 'rejected', content, JSON.stringify({ errors, ...(detail as object | null ?? {}) }), user.id]);
      }
      if (g.functionalId !== 'FA') acks.push({ functionalId: g.functionalId, control: g.control, sets });
    }
    let ack: string | null = null;
    if (acks.length) { const first = acks[0]!; ack = await this.tx(async (c) => { const control = await this.nextControl(companyId, c); const p = envelope({ sender: { qualifier: partner.our_qualifier as string, id: partner.our_id as string }, receiver: { qualifier: partner.isa_qualifier as string, id: partner.isa_id as string }, control, usage: partner.usage as 'T', functionalId: 'FA', at: new Date() }, [{ type: '997', segments: build997(first.functionalId, first.control, first.sets) }]);
      await this.q(`INSERT INTO edi_messages (id, company_id, partner_id, direction, doc_type, control_number, status, payload, created_by) VALUES ($1,$2,$3,'out','997',$4,'generated',$5,$6)`, [uuidv7(), companyId, partner.id, control, p, user.id], c); return p; }); }
    await this.audit.record({ entity: 'edi_message', entityId: String(ic.control), action: 'receive', after: { partner: partner.isa_id, results }, companyId, actor: who(user) });
    return { partner: partner.isa_id, results, ack };
  }
  private async handle850(companyId: string, user: AuthUser, partner: Row, s: Parameters<typeof parse850>[0]) {
    const { po, errors } = parse850(s); if (!po || errors.length) return { errors, ref: null, detail: null };
    if ((await this.q(`SELECT 1 FROM sales_orders WHERE company_id = $1 AND customer_id = $2 AND customer_po = $3 AND deleted_at IS NULL`, [companyId, partner.party_id, po.poNumber])).length) return { errors: [`PO ${po.poNumber} was already received`], ref: null, detail: null };
    const lines: { productId: string; qty: string; uomId: string | null; unitPrice?: string }[] = []; const miss: string[] = [];
    for (const l of po.lines) {
      const prod = l.sku || l.buyerSku ? (await this.q(`SELECT id, base_uom_id FROM md_products WHERE company_id = $1 AND lower(sku) = lower($2) AND is_sellable AND status = 'active' AND deleted_at IS NULL`, [companyId, l.sku ?? l.buyerSku]))[0] : undefined;
      if (!prod) { miss.push(`line ${l.lineNo}: unknown item ${l.sku ?? l.buyerSku ?? '(none)'}`); continue; }
      const um = (await this.q('SELECT id FROM md_uoms WHERE company_id = $1 AND upper(code) = upper($2)', [companyId, fromX12Uom(l.uom)]))[0];
      lines.push({ productId: prod.id as string, qty: l.qty, uomId: (um?.id as string | undefined) ?? (prod.base_uom_id as string | null), ...(l.price !== null ? { unitPrice: l.price } : {}) });
    }
    if (miss.length) return { errors: miss, ref: null, detail: null };
    const o = await this.orders.create(companyId, user, { customerId: partner.party_id as string, customerPo: po.poNumber, orderDate: po.date ?? undefined, notes: 'Received by EDI 850', lines });
    return { errors: [] as string[], ref: o.number as string, detail: { orderId: o.id, lines: lines.length } };
  }

  // ---- log -----------------------------------------------------------------------------------------------------------------------
  messages(companyId: string) { return this.q(`SELECT m.id, m.direction, m.doc_type, m.control_number, m.ref_type, m.ref_number, m.status, m.detail, m.created_at, p.isa_id, pt.legal_name AS partner FROM edi_messages m JOIN edi_partners p ON p.id = m.partner_id JOIN md_parties pt ON pt.id = p.party_id WHERE m.company_id = $1 ORDER BY m.created_at DESC, m.control_number DESC LIMIT 300`, [companyId]); }
  async message(companyId: string, mid: string) { const m = (await this.q('SELECT id, direction, doc_type, control_number, status, payload FROM edi_messages WHERE id = $1 AND company_id = $2', [mid, companyId]))[0]; if (!m) throw new NotFoundException('Message not found'); return m; }

  // ---- bank: positive pay --------------------------------------------------------------------------------------------------------
  /** Issued-check file for the bank's Positive Pay service (CSV: account, check no., issue date, amount, payee, V = void). The account number is decrypted only here and the export is audited. */
  async positivePay(companyId: string, user: AuthUser, batchId: string) {
    const b = (await this.q(`SELECT b.id, b.number, b.method, b.status, b.pay_date, ba.account_enc, ba.routing_number FROM ap_payment_batches b JOIN bank_accounts ba ON ba.id = b.bank_account_id WHERE b.id = $1 AND b.company_id = $2 AND b.deleted_at IS NULL`, [batchId, companyId]))[0]; if (!b) throw new NotFoundException('Payment batch not found');
    if (b.method !== 'check') throw new ConflictException('Positive Pay applies to check batches'); if (!['released'].includes(b.status as string)) throw new ConflictException('Release the batch before sending issued checks to the bank');
    const rows = await this.q(`SELECT p.check_number, p.amount::numeric(18,2)::text AS amount, p.status, s.legal_name FROM ap_payments p JOIN md_parties s ON s.id = p.supplier_id WHERE p.batch_id = $1 AND p.check_number IS NOT NULL ORDER BY p.check_number`, [batchId]);
    if (!rows.length) throw new ConflictException('The batch has no numbered checks'); const acct = decryptSecret(b.account_enc as string); const date = day(b.pay_date);
    const q = (v: string) => `"${v.replace(/["\r\n,]/g, ' ').trim().toUpperCase().slice(0, 50)}"`;
    const text = ['ACCOUNT,CHECK_NUMBER,ISSUE_DATE,AMOUNT,PAYEE,VOID', ...rows.map((r) => [acct, D(r.check_number), date, D(r.amount), q(D(r.legal_name)), r.status === 'void' ? 'V' : ''].join(','))].join('\r\n') + '\r\n';
    await this.audit.record({ entity: 'ap_payment_batch', entityId: batchId, action: 'positive_pay_export', after: { checks: rows.length, number: b.number }, companyId, actor: who(user) });
    return { fileName: `positive-pay-${D(b.number)}.csv`, text, checks: rows.length, total: rows.filter((r) => r.status !== 'void').reduce((a, r) => a + Math.round(Number(r.amount) * 100), 0) / 100 };
  }
}
