import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { amountInWords } from '../ap/payment-rules';
import { ArService } from '../ar/ar.service';
import { compileDesign, defaultDesign, DESIGN_META, DesignError } from './design';
import { AuditService } from '../audit/audit.service';
import { BASE_CSS, DEFAULTS, DOC_TYPES, type DocType } from './default-templates';
import { compile, page, render, TemplateError } from './template-engine';

const D = (v: unknown) => new Decimal(String(v ?? 0));
const day = (v: Date | string | null) => (v === null ? null : typeof v === 'string' ? v : v.toISOString().slice(0, 10));
export type Locale = 'en' | 'es';
const METHODS: Record<Locale, Record<string, string>> = { en: { cash: 'Cash', check: 'Check', ach: 'ACH', wire: 'Wire transfer', card: 'Card', other: 'Other' }, es: { cash: 'Efectivo', check: 'Cheque', ach: 'ACH', wire: 'Transferencia', card: 'Tarjeta', other: 'Otro' } };
const TITLES: Record<Locale, Record<string, string>> = { en: { invoice: 'INVOICE', debit_note: 'DEBIT NOTE', credit_note: 'CREDIT NOTE' }, es: { invoice: 'FACTURA', debit_note: 'NOTA DE DÉBITO', credit_note: 'NOTA DE CRÉDITO' } };

export interface TemplateInput { docType: DocType; name: string; locale?: Locale; source?: string; css?: string; design?: unknown; isDefault?: boolean }

@Injectable()
export class PrintService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly ar: ArService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  // ---- templates -------------------------------------------------------------------------------
  private fmt(r: Record<string, unknown>) { return { id: r.id, docType: r.doc_type, name: r.name, locale: r.locale, source: r.source, css: r.css, design: r.design ?? null, isDefault: r.is_default, version: r.version, updatedAt: r.updated_at }; }
  async list(companyId: string, docType?: string) { return (await this.q('SELECT * FROM doc_templates WHERE company_id = $1 AND deleted_at IS NULL AND ($2::text IS NULL OR doc_type = $2) ORDER BY doc_type, locale, name', [companyId, docType ?? null])).map((r) => this.fmt(r)); }
  builtin(docType: DocType, locale: Locale) { return { docType, locale, source: DEFAULTS[docType][locale], css: BASE_CSS, variables: this.variables(docType) }; }
  /** Starting design plus what the designer may offer for this document type. */
  designInfo(docType: DocType) { return { design: defaultDesign(docType), allowedBlocks: DESIGN_META.allowedBlocks[docType], textFields: DESIGN_META.textFields[docType], columns: docType === 'ar_invoice' ? DESIGN_META.invoiceColumns : docType === 'ar_receipt' ? DESIGN_META.receiptColumns : [], totalRows: docType === 'ar_invoice' ? DESIGN_META.totalRows : [] }; }
  variables(docType: DocType) { return VARIABLES[docType]; }
  /** A designed template is compiled from its blocks; otherwise the hand-written source is used as is. */
  private resolve(i: { docType: DocType; source?: string; css?: string; design?: unknown }, locale: Locale): { source: string; css: string; design: unknown } {
    if (i.design !== undefined && i.design !== null) {
      try { const c = compileDesign(i.docType, i.design, locale); return { source: c.source, css: c.css, design: c.design }; } catch (e) { if (e instanceof DesignError) throw new BadRequestException(e.message); throw e; }
    }
    if (!i.source) throw new BadRequestException('Send either a design or a template source');
    return { source: i.source, css: i.css ?? '', design: null };
  }
  private validate(i: { docType: DocType; source: string; css?: string }, locale: Locale) {
    try { render(compile(i.source), sample(i.docType, locale), { locale, currency: 'USD' }); } catch (e) { if (e instanceof TemplateError) throw new BadRequestException(e.message); throw e; }
    if ((i.css ?? '').length > 50_000) throw new BadRequestException('The stylesheet is too large (50 KB maximum)');
    if (/@import|expression\s*\(|javascript:|<\/?script/i.test(i.css ?? '')) throw new BadRequestException('The stylesheet contains disallowed constructs');
    if (/url\s*\(\s*['"]?\s*(?!data:image\/)/i.test(i.css ?? '')) throw new BadRequestException('Stylesheets may only reference embedded (data:image) images');
  }
  async save(companyId: string, userId: string, id: string | null, i: TemplateInput & { version?: number }) {
    const locale = i.locale ?? 'en'; const res = this.resolve(i, locale); this.validate({ docType: i.docType, ...res }, locale);
    const c = await this.pool.connect(); let rid = id;
    try {
      await c.query('BEGIN');
      if (i.isDefault) await c.query('UPDATE doc_templates SET is_default = false WHERE company_id = $1 AND doc_type = $2 AND locale = $3 AND is_default AND deleted_at IS NULL AND id IS DISTINCT FROM $4', [companyId, i.docType, locale, id]);
      if (id) {
        const r = await c.query('UPDATE doc_templates SET name=$3, locale=$4, source=$5, css=$6, is_default=$7, doc_type=$8, design=$10, version=version+1, updated_at=now() WHERE id=$1 AND company_id=$2 AND deleted_at IS NULL AND version=$9', [id, companyId, i.name, locale, res.source, res.css, i.isDefault ?? false, i.docType, i.version ?? -1, res.design ? JSON.stringify(res.design) : null]);
        if (!r.rowCount) { const e = (await c.query('SELECT 1 FROM doc_templates WHERE id=$1 AND company_id=$2 AND deleted_at IS NULL', [id, companyId])).rowCount; throw e ? new ConflictException('The template was modified by someone else; reload it') : new NotFoundException('Template not found'); }
      } else { rid = uuidv7(); await c.query('INSERT INTO doc_templates (id, company_id, doc_type, name, locale, source, css, is_default, created_by, design) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [rid, companyId, i.docType, i.name, locale, res.source, res.css, i.isDefault ?? false, userId, res.design ? JSON.stringify(res.design) : null]); }
      await this.audit.record({ entity: 'doc_template', entityId: rid!, action: id ? 'update' : 'create', after: { docType: i.docType, name: i.name, locale, isDefault: !!i.isDefault }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') throw new ConflictException('A template with that name already exists for this document type');
      throw e;
    } finally { c.release(); }
    return (await this.list(companyId)).find((t) => t.id === rid);
  }
  async remove(companyId: string, id: string) {
    const r = await this.pool.query('UPDATE doc_templates SET deleted_at = now(), is_default = false WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('Template not found');
    await this.audit.record({ entity: 'doc_template', entityId: id, action: 'delete', companyId });
    return { deleted: true };
  }
  /** Renders a draft template with sample data, so the editor can preview before saving. */
  preview(i: { docType: DocType; locale?: Locale; source?: string; css?: string; design?: unknown }) {
    const locale = i.locale ?? 'en'; const res = this.resolve(i, locale); this.validate({ docType: i.docType, ...res }, locale);
    return { html: page('Preview', res.css || BASE_CSS, render(compile(res.source), sample(i.docType, locale), { locale, currency: 'USD' }), locale) };
  }

  private async pick(companyId: string, docType: DocType, locale: Locale, templateId?: string) {
    const t = templateId
      ? (await this.q('SELECT * FROM doc_templates WHERE id = $1 AND company_id = $2 AND doc_type = $3 AND deleted_at IS NULL', [templateId, companyId, docType]))[0]
      : (await this.q('SELECT * FROM doc_templates WHERE company_id = $1 AND doc_type = $2 AND locale = $3 AND is_default AND deleted_at IS NULL', [companyId, docType, locale]))[0];
    if (templateId && !t) throw new NotFoundException('Template not found');
    return t ? { source: t.source as string, css: (t.css as string) || BASE_CSS, locale: t.locale as Locale, name: t.name as string } : { source: DEFAULTS[docType][locale], css: BASE_CSS, locale, name: 'default' };
  }
  private async company(companyId: string) { const c = (await this.q('SELECT code, name, base_currency FROM org_companies WHERE id = $1', [companyId]))[0]; return { name: c.name as string, line: c.code as string, currency: c.base_currency as string }; }
  private async party(companyId: string, id: string) {
    const p = (await this.q('SELECT legal_name, code FROM md_parties WHERE id = $1 AND company_id = $2', [id, companyId]))[0];
    const a = (await this.q(`SELECT line1, line2, city, state, postal_code FROM md_party_addresses WHERE party_id = $1 AND deleted_at IS NULL AND type IN ('billing', 'legal', 'other') ORDER BY is_primary DESC, created_at LIMIT 1`, [id]))[0];
    return { name: p.legal_name as string, code: p.code as string, line1: a ? [a.line1, a.line2].filter(Boolean).join(', ') : '', cityLine: a ? [a.city, [a.state, a.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ') : '' };
  }
  private finish(docType: DocType, t: Awaited<ReturnType<PrintService['pick']>>, data: object, currency: string, title: string) {
    try { return page(title, t.css, render(compile(t.source), data, { locale: t.locale, currency }), t.locale); }
    catch (e) { if (e instanceof TemplateError) throw new BadRequestException(`Template "${t.name}": ${e.message}`); throw e; }
  }

  // ---- documents ---------------------------------------------------------------------------------
  async invoice(companyId: string, id: string, o: { locale?: Locale; templateId?: string }) {
    const d = await this.ar.get(companyId, id);
    if (d.status === 'draft' || d.status === 'pending_approval' || d.status === 'rejected') throw new ConflictException('Only approved or posted documents can be printed');
    const locale = o.locale ?? 'en'; const t = await this.pick(companyId, 'ar_invoice', locale, o.templateId);
    const cur = String(d.currency).trim(); const applied = D(d.amount_applied);
    const data = {
      company: await this.company(companyId), customer: await this.party(companyId, d.customer_id as string), title: TITLES[t.locale][d.kind as string] ?? 'INVOICE', number: d.number ?? (t.locale === 'es' ? 'BORRADOR' : 'DRAFT'),
      docDate: d.doc_date, dueDate: d.due_date, poNumber: String((d as Record<string, unknown>).po_number ?? ''), memo: String((d as Record<string, unknown>).memo ?? ''), currency: cur, isVoid: d.status === 'void',
      lines: (d.lines as { description: string | null; quantity: string; unit_price: string | null; amount: string }[]).map((l) => ({ description: l.description ?? '', quantity: l.quantity, unitPrice: l.unit_price ?? l.amount, amount: l.amount })),
      taxes: (d.taxes as { name: string; rate: string; amount: string; exempt_certificate: string | null }[]).filter((x) => D(x.amount).gt(0) || x.exempt_certificate).map((x) => ({ name: x.name, ratePct: D(x.rate).times(100).toDecimalPlaces(3).toFixed(), amount: x.amount, exemptCertificate: x.exempt_certificate ?? '' })),
      subtotal: d.subtotal, total: d.total, amountApplied: applied.gt(0) ? applied.toFixed() : '', balance: d.open_amount,
    };
    await this.audit.record({ entity: 'ar_document', entityId: id, action: 'print', after: { template: t.name }, companyId });
    return this.finish('ar_invoice', t, data, cur, `${data.title} ${data.number}`);
  }
  async receipt(companyId: string, id: string, o: { locale?: Locale; templateId?: string }) {
    const r = await this.ar.getReceipt(companyId, id);
    const locale = o.locale ?? 'en'; const t = await this.pick(companyId, 'ar_receipt', locale, o.templateId);
    const bank = (await this.q('SELECT name FROM bank_accounts WHERE id = $1', [r.bank_account_id]))[0];
    const apps = await this.q('SELECT a.amount, a.applied_on, d.number FROM ar_applications a JOIN ar_documents d ON d.id = a.invoice_id WHERE a.company_id = $1 AND a.source_id = $2 ORDER BY a.created_at', [companyId, id]);
    const cur = String(r.currency).trim();
    const data = { company: await this.company(companyId), customer: await this.party(companyId, r.customer_id as string), number: r.number, receiptDate: r.receipt_date, methodLabel: METHODS[t.locale][r.method as string] ?? r.method, reference: r.reference ?? '', bankName: bank?.name ?? '', amount: r.amount, currency: cur,
      applications: apps.map((a) => ({ invoiceNumber: a.number, appliedOn: day(a.applied_on), amount: a.amount })), unapplied: D(r.unapplied).gt(0) ? r.unapplied : '', isVoid: r.status === 'void' };
    await this.audit.record({ entity: 'ar_receipt', entityId: id, action: 'print', after: { template: t.name }, companyId });
    return this.finish('ar_receipt', t, data, cur, `Receipt ${r.number}`);
  }
  async check(companyId: string, paymentId: string, o: { locale?: Locale; templateId?: string }) {
    const p = (await this.q(`SELECT p.id, p.amount, p.check_number, p.status, s.legal_name AS payee, b.pay_date, b.method, b.status AS batch_status, b.bank_account_id
      FROM ap_payments p JOIN ap_payment_batches b ON b.id = p.batch_id JOIN md_parties s ON s.id = p.supplier_id WHERE p.id = $1 AND b.company_id = $2`, [paymentId, companyId]))[0];
    if (!p) throw new NotFoundException('Payment not found');
    if (p.method !== 'check' || p.check_number === null || p.batch_status !== 'released') throw new ConflictException('Only released check payments can be printed');
    const bank = (await this.q('SELECT name, bank_name, account_last4, currency FROM bank_accounts WHERE id = $1', [p.bank_account_id]))[0];
    const items = await this.q('SELECT d.supplier_ref, i.amount FROM ap_payment_items i JOIN ap_documents d ON d.id = i.document_id WHERE i.payment_id = $1 ORDER BY d.doc_date', [paymentId]);
    const locale = o.locale ?? 'en'; const t = await this.pick(companyId, 'ap_check', locale, o.templateId); const cur = String(bank.currency).trim();
    const data = { company: await this.company(companyId), checkNumber: p.check_number, date: day(p.pay_date), payee: p.payee, amount: D(p.amount).toFixed(2), amountInWords: amountInWords(String(p.amount)), memo: items.map((x) => x.supplier_ref).join(', ').slice(0, 80), bankName: bank.bank_name, accountLast4: bank.account_last4 ?? '', isVoid: p.status === 'void', stub: items.map((x) => ({ reference: x.supplier_ref, amount: D(x.amount).toFixed(2) })) };
    await this.audit.record({ entity: 'ap_payment', entityId: paymentId, action: 'print_check', after: { checkNumber: p.check_number, template: t.name }, companyId });
    return this.finish('ap_check', t, data, cur, `Check ${p.check_number}`);
  }
}

export const VARIABLES: Record<DocType, string[]> = {
  ar_invoice: ['company.name', 'company.line', 'customer.name', 'customer.code', 'customer.line1', 'customer.cityLine', 'title', 'number', 'docDate', 'dueDate', 'poNumber', 'memo', 'currency', 'isVoid', 'lines[description, quantity, unitPrice, amount]', 'taxes[name, ratePct, amount, exemptCertificate]', 'subtotal', 'total', 'amountApplied', 'balance'],
  ar_receipt: ['company.name', 'company.line', 'customer.name', 'number', 'receiptDate', 'methodLabel', 'reference', 'bankName', 'amount', 'currency', 'applications[invoiceNumber, appliedOn, amount]', 'unapplied', 'isVoid'],
  ap_check: ['company.name', 'checkNumber', 'date', 'payee', 'amount', 'amountInWords', 'memo', 'bankName', 'accountLast4', 'isVoid', 'stub[reference, amount]'],
};
function sample(docType: DocType, locale: Locale): object {
  const company = { name: 'Atlas Insurance Group', line: 'ATLAS' }; const customer = { name: 'Caribe Retail Group', code: 'C-100', line1: '123 Calle Luna', cityLine: 'San Juan, PR 00901' };
  if (docType === 'ar_invoice') return { company, customer, title: TITLES[locale].invoice, number: 'INV-2026-000123', docDate: '2026-03-05', dueDate: '2026-04-04', poNumber: 'PO-7781', memo: '', currency: 'USD', isVoid: false,
    lines: [{ description: 'Consulting services', quantity: '10', unitPrice: '150.00', amount: '1500.00' }, { description: 'Software license', quantity: '1', unitPrice: '800.00', amount: '800.00' }], taxes: [{ name: 'IVU Estatal', ratePct: '10.5', amount: '241.50', exemptCertificate: '' }, { name: 'IVU Municipal', ratePct: '1', amount: '23.00', exemptCertificate: '' }], subtotal: '2300.00', total: '2564.50', amountApplied: '500.00', balance: '2064.50' };
  if (docType === 'ar_receipt') return { company, customer, number: 'RCP-2026-000045', receiptDate: '2026-03-20', methodLabel: METHODS[locale].check, reference: '1042', bankName: 'Operating account', amount: '2564.50', currency: 'USD', applications: [{ invoiceNumber: 'INV-2026-000123', appliedOn: '2026-03-20', amount: '2064.50' }], unapplied: '500.00', isVoid: false };
  return { company, checkNumber: 1042, date: '2026-03-20', payee: 'Acme Office Supplies', amount: '1234.56', amountInWords: 'One thousand two hundred thirty-four and 56/100', memo: 'AO-5521, AO-5760', bankName: 'Banco Popular', accountLast4: '4321', isVoid: false, stub: [{ reference: 'AO-5521', amount: '1000.00' }, { reference: 'AO-5760', amount: '234.56' }] };
}
export { DOC_TYPES };
