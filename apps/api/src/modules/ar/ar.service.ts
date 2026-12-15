import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { GlService } from '../gl/gl.service';
import { JournalsService } from '../gl/journals.service';
import { PeriodsService } from '../gl/periods.service';
import { PostingService } from '../gl/posting.service';
import type { AuthUser } from '../iam/iam.service';
import { LocaleService } from '../locale/locale.service';
import { TermsService } from '../masterdata/terms.service';
import { NumberingService } from '../platform/numbering.service';
import { TaxService } from '../tax/tax.service';
import { ApprovalsService, type Decision } from '../workflow/approvals.service';
import { CreditService } from './credit.service';
import { aging, BUCKETS, computeLines, journalLines, openAmount, runStatement, type ArKind, type ArLineIn, type Bucket, type StmtTx } from './ar-rules';

export const AR_ENTITY = 'ar_document';
const day = (v: Date | string | null) => (v === null ? null : typeof v === 'string' ? v : v.toISOString().slice(0, 10));
const D = (v: unknown) => new Decimal(String(v ?? 0));
const COLS = 'id, customer_id, kind, number, po_number, doc_date, gl_date, due_date, currency, exchange_rate, payment_terms_id, ship_to, status, subtotal, tax_total, total, amount_applied, memo, approval_id, journal_id, created_by, posted_at, version, created_at';

export interface ArDocInput { customerId: string; kind: ArKind; poNumber?: string | null; docDate: string; glDate?: string; dueDate?: string; paymentTermsId?: string | null; currency?: string; exchangeRate?: string; memo?: string | null; taxMode?: 'auto' | 'none'; shipTo?: { state?: string; county?: string; city?: string }; lines: ArLineIn[] }
export interface ArDoc { id: string; customer_id: string; customer_name?: string; kind: ArKind; number: string | null; doc_date: string; gl_date: string; due_date: string; currency: string; exchange_rate: string | number; status: string; subtotal: string; tax_total: string; total: string; amount_applied: string; journal_id: string | null; version: number; open_amount: string; ship_to: Record<string, string>; [k: string]: unknown }

@Injectable()
export class ArService implements OnModuleInit {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly gl: GlService, private readonly periods: PeriodsService, private readonly journals: JournalsService, private readonly posting: PostingService,
    private readonly locale: LocaleService, private readonly numbering: NumberingService, private readonly approvals: ApprovalsService, private readonly terms: TermsService, private readonly tax: TaxService, private readonly credit: CreditService,
  ) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  onModuleInit() { this.approvals.onDecision((d) => this.onDecision(d)); }
  private async onDecision(d: Decision) {
    if (d.entityType !== AR_ENTITY) return;
    const to = d.status === 'approved' ? 'approved' : 'rejected';
    const r = await this.pool.query(`UPDATE ar_documents SET status = $3, version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'pending_approval'`, [d.entityId, d.companyId, to]);
    if (r.rowCount) await this.audit.record({ entity: AR_ENTITY, entityId: d.entityId, action: `approval_${to}`, after: { requestId: d.requestId }, companyId: d.companyId, actor: d.decidedBy ? { id: d.decidedBy, email: '' } : null });
  }

  // ---- settings ---------------------------------------------------------------------------
  async getSettings(companyId: string) { const s = (await this.q('SELECT control_account_id FROM ar_settings WHERE company_id = $1', [companyId]))[0]; return { controlAccountId: s?.control_account_id ?? null }; }
  async setSettings(companyId: string, i: { controlAccountId?: string | null }) {
    if (i.controlAccountId) {
      const a = (await this.q('SELECT type, is_postable FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.controlAccountId, companyId]))[0];
      if (!a || a.type !== 'asset' || !a.is_postable) throw new BadRequestException('The AR control account must be a postable asset account');
    }
    await this.pool.query(`INSERT INTO ar_settings (company_id, control_account_id) VALUES ($1,$2) ON CONFLICT (company_id) DO UPDATE SET control_account_id = EXCLUDED.control_account_id, updated_at = now()`, [companyId, i.controlAccountId ?? null]);
    await this.audit.record({ entity: 'ar_settings', entityId: companyId, action: 'update', after: i, companyId });
    return this.getSettings(companyId);
  }

  // ---- reads --------------------------------------------------------------------------------
  private decorate(r: Record<string, unknown>): ArDoc {
    const posted = r.status === 'posted';
    return { ...(r as ArDoc), doc_date: day(r.doc_date as string)!, gl_date: day(r.gl_date as string)!, due_date: day(r.due_date as string)!, open_amount: posted ? openAmount(String(r.total), String(r.amount_applied)).toFixed() : '0' };
  }
  async list(companyId: string, f: { status?: string; customerId?: string; kind?: string; from?: string; to?: string; q?: string; openOnly?: boolean }) {
    const rows = await this.q(`SELECT d.${COLS.split(', ').join(', d.')}, p.legal_name AS customer_name FROM ar_documents d JOIN md_parties p ON p.id = d.customer_id
      WHERE d.company_id = $1 AND d.deleted_at IS NULL AND ($2::text IS NULL OR d.status = $2) AND ($3::uuid IS NULL OR d.customer_id = $3) AND ($4::text IS NULL OR d.kind = $4)
        AND ($5::date IS NULL OR d.doc_date >= $5) AND ($6::date IS NULL OR d.doc_date <= $6) AND ($7::text IS NULL OR d.number ILIKE $7 OR d.po_number ILIKE $7 OR p.legal_name ILIKE $7)
      ORDER BY d.doc_date DESC, d.created_at DESC LIMIT 500`, [companyId, f.status ?? null, f.customerId ?? null, f.kind ?? null, f.from ?? null, f.to ?? null, f.q ? `%${f.q}%` : null]);
    const out = rows.map((r) => this.decorate(r));
    return f.openOnly ? out.filter((r) => D(r.open_amount).gt(0)) : out;
  }
  async get(companyId: string, id: string) {
    const d = (await this.q(`SELECT d.${COLS.split(', ').join(', d.')}, p.legal_name AS customer_name FROM ar_documents d JOIN md_parties p ON p.id = d.customer_id WHERE d.id = $1 AND d.company_id = $2 AND d.deleted_at IS NULL`, [id, companyId]))[0];
    if (!d) throw new NotFoundException('Document not found');
    const lines = await this.q('SELECT line_no, description, product_id, account_id, quantity, unit_price, amount, tax_code, cost_center_id, fund_id, dimensions FROM ar_document_lines WHERE document_id = $1 ORDER BY line_no', [id]);
    const taxes = await this.q('SELECT line_no, jurisdiction, tax_type, name, rate, base, amount, exempt_certificate, account_id FROM ar_document_taxes WHERE document_id = $1 ORDER BY line_no, jurisdiction', [id]);
    const applications = await this.q('SELECT id, source_type, source_id, invoice_id, amount, applied_on FROM ar_applications WHERE company_id = $1 AND (source_id = $2 OR invoice_id = $2) ORDER BY created_at', [companyId, id]);
    return { ...this.decorate(d), lines, taxes, applications };
  }

  // ---- drafts ----------------------------------------------------------------------------------
  private async currencyInfo(companyId: string, currency?: string) {
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    const code = currency ?? base; const cur = (await this.locale.listCurrencies()).find((c) => c.code === code);
    if (!cur) throw new BadRequestException(`Unknown currency ${code}`);
    return { base, code, decimals: cur.decimals };
  }
  private async rate(companyId: string, base: string, cur: string, date: string, given?: string) {
    if (cur === base) return '1'; if (given) return given;
    const r = await this.locale.findRate(companyId, cur, base, date);
    if (!r) throw new BadRequestException(`No ${cur}→${base} exchange rate for ${date}; give exchangeRate`);
    return r.rate.toFixed();
  }
  private async prepare(companyId: string, i: ArDocInput) {
    const c = (await this.q('SELECT is_customer, status FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.customerId, companyId]))[0];
    if (!c) throw new BadRequestException('Customer not found');
    if (!c.is_customer) throw new BadRequestException('The party is not flagged as a customer');
    if (c.status !== 'active') throw new BadRequestException('The customer is inactive');
    const { base, code, decimals } = await this.currencyInfo(companyId, i.currency);
    const rate = await this.rate(companyId, base, code, i.docDate, i.exchangeRate);
    const calc = computeLines(i.lines, decimals); const errors = [...calc.errors];
    const auto = (i.taxMode ?? 'auto') === 'auto';
    if (auto && !i.shipTo?.state) errors.push('shipTo.state is required to calculate sales tax (or set taxMode to "none")');
    if (errors.length) throw new BadRequestException(errors);
    const glDate = i.glDate ?? i.docDate;
    let dueDate = i.dueDate;
    if (!dueDate) dueDate = i.paymentTermsId ? (await this.terms.paymentTermDates(companyId, i.paymentTermsId, i.docDate)).dueDate : i.docDate;
    if (dueDate < i.docDate) throw new BadRequestException('The due date cannot precede the document date');
    let taxes: { lineNo: number; jurisdiction: string; taxType: string; name: string; rate: string; base: string; amount: string; certificate: string | null; accountId: string | null }[] = [];
    const warnings: string[] = [];
    if (auto) {
      const r = await this.tax.calculate(companyId, { date: i.docDate, direction: 'sale', partyId: i.customerId, shipTo: i.shipTo!, currency: code, lines: calc.lines.map((l) => ({ amount: l.amount, taxCode: l.taxCode ?? undefined })) });
      warnings.push(...r.warnings);
      taxes = r.lines.flatMap((l) => l.taxes.map((t) => ({ lineNo: l.index + 1, jurisdiction: t.jurisdiction, taxType: t.taxType, name: t.name, rate: t.rate, base: t.base, amount: t.amount, certificate: t.exemptCertificate ?? null, accountId: t.accountId })));
    }
    const taxTotal = taxes.reduce((t, x) => t.plus(x.amount), new Decimal(0));
    return { code, rate, calc, dueDate, glDate, taxes, taxTotal: taxTotal.toFixed(decimals), total: D(calc.subtotal).plus(taxTotal).toFixed(decimals), warnings };
  }
  private async writeBody(c: PoolClient, id: string, p: Awaited<ReturnType<ArService['prepare']>>) {
    await c.query('DELETE FROM ar_document_lines WHERE document_id = $1', [id]); await c.query('DELETE FROM ar_document_taxes WHERE document_id = $1', [id]);
    for (const [n, l] of p.calc.lines.entries()) await c.query('INSERT INTO ar_document_lines (id, document_id, line_no, description, product_id, account_id, quantity, unit_price, amount, tax_code, cost_center_id, fund_id, dimensions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [uuidv7(), id, n + 1, l.description, l.productId, l.accountId, l.quantity, l.unitPrice, l.amount, l.taxCode, l.costCenterId, l.fundId, JSON.stringify(l.dimensions)]);
    for (const t of p.taxes) await c.query('INSERT INTO ar_document_taxes (id, document_id, line_no, jurisdiction, tax_type, name, rate, base, amount, exempt_certificate, account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [uuidv7(), id, t.lineNo, t.jurisdiction, t.taxType, t.name, t.rate, t.base, t.amount, t.certificate, t.accountId]);
  }

  async create(companyId: string, userId: string | null, i: ArDocInput) {
    const p = await this.prepare(companyId, i); const id = uuidv7(); const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`INSERT INTO ar_documents (id, company_id, customer_id, kind, po_number, doc_date, gl_date, due_date, currency, exchange_rate, payment_terms_id, ship_to, subtotal, tax_total, total, memo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [id, companyId, i.customerId, i.kind, i.poNumber ?? null, i.docDate, p.glDate, p.dueDate, p.code, p.rate, i.paymentTermsId ?? null, JSON.stringify(i.shipTo ?? {}), p.calc.subtotal, p.taxTotal, p.total, i.memo ?? null, userId]);
      await this.writeBody(c, id, p);
      await this.audit.record({ entity: AR_ENTITY, entityId: id, action: 'create', after: { kind: i.kind, total: p.total }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return { ...(await this.get(companyId, id)), warnings: p.warnings };
  }
  async update(companyId: string, id: string, i: ArDocInput & { version: number }) {
    const cur = await this.get(companyId, id);
    if (cur.status !== 'draft' && cur.status !== 'rejected') throw new ConflictException(`A ${String(cur.status).replace('_', ' ')} document cannot be edited`);
    const p = await this.prepare(companyId, i); const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query(`UPDATE ar_documents SET customer_id=$3, kind=$4, po_number=$5, doc_date=$6, gl_date=$7, due_date=$8, currency=$9, exchange_rate=$10, payment_terms_id=$11, ship_to=$12, subtotal=$13, tax_total=$14, total=$15, memo=$16, status='draft', version=version+1, updated_at=now()
        WHERE id=$1 AND company_id=$2 AND version=$17 AND status IN ('draft','rejected')`, [id, companyId, i.customerId, i.kind, i.poNumber ?? null, i.docDate, p.glDate, p.dueDate, p.code, p.rate, i.paymentTermsId ?? null, JSON.stringify(i.shipTo ?? {}), p.calc.subtotal, p.taxTotal, p.total, i.memo ?? null, i.version]);
      if (!r.rowCount) throw new ConflictException('The document was modified by someone else; reload it');
      await this.writeBody(c, id, p);
      await this.audit.record({ entity: AR_ENTITY, entityId: id, action: 'update', after: { total: p.total }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return { ...(await this.get(companyId, id)), warnings: p.warnings };
  }
  async remove(companyId: string, id: string) {
    const r = await this.pool.query(`UPDATE ar_documents SET deleted_at = now() WHERE id = $1 AND company_id = $2 AND status IN ('draft','rejected') AND deleted_at IS NULL`, [id, companyId]);
    if (!r.rowCount) throw new ConflictException('Only draft or rejected documents can be deleted');
    await this.audit.record({ entity: AR_ENTITY, entityId: id, action: 'delete', companyId });
    return { id, deleted: true };
  }

  // ---- validation, approval, posting --------------------------------------------------------------
  async validate(companyId: string, d: Awaited<ReturnType<ArService['get']>>) {
    const errors: string[] = [];
    if (!(await this.getSettings(companyId)).controlAccountId) errors.push('Configure the AR control account in AR settings first');
    const p = await this.periods.check(companyId, day(d.gl_date as string)!, 'gl'); if (!p.ok) errors.push(p.reason!);
    for (const l of d.lines as { line_no: number; account_id: string; cost_center_id: string | null; fund_id: string | null; dimensions: Record<string, string> }[])
      errors.push(...(await this.gl.validateLine(companyId, l.account_id, { costCenterId: l.cost_center_id, fundId: l.fund_id, dimensions: l.dimensions }, day(d.gl_date as string)!, true)).map((m) => `Line ${l.line_no}: ${m}`));
    for (const t of d.taxes as { jurisdiction: string; amount: string; account_id: string | null }[]) if (D(t.amount).gt(0) && !t.account_id) errors.push(`Sales tax ${t.jurisdiction}: the rate has no liability account`);
    if (d.kind === 'invoice') {
      const cr = await this.credit.check(companyId, String(d.customer_id), D(d.total).times(Number(d.exchange_rate)));
      if (!cr.allowed && cr.reason) errors.push(cr.reason);
    }
    return errors;
  }
  async check(companyId: string, id: string) { const errors = await this.validate(companyId, await this.get(companyId, id)); return { ok: !errors.length, errors }; }

  async submit(companyId: string, user: AuthUser, id: string) {
    const d = await this.get(companyId, id);
    if (d.status !== 'draft' && d.status !== 'rejected') throw new ConflictException(`A ${String(d.status).replace('_', ' ')} document cannot be submitted`);
    const errors = await this.validate(companyId, d); if (errors.length) throw new BadRequestException(errors);
    const amount = String(d.total);
    const policy = (await this.q(`SELECT 1 FROM wf_policies WHERE company_id = $1 AND entity_type = $2 AND active AND ($3::numeric >= COALESCE(min_amount, $3::numeric)) AND ($3::numeric <= COALESCE(max_amount, $3::numeric)) LIMIT 1`, [companyId, AR_ENTITY, amount]))[0];
    if (!policy) {
      await this.pool.query(`UPDATE ar_documents SET status = 'approved', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: AR_ENTITY, entityId: id, action: 'submit', after: { approval: 'not required' }, companyId });
      return this.get(companyId, id);
    }
    await this.pool.query(`UPDATE ar_documents SET status = 'pending_approval', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    try {
      const req = await this.approvals.submit(companyId, user, { entityType: AR_ENTITY, entityId: id, amount, summary: `${d.kind} · ${d.customer_name}` });
      await this.pool.query('UPDATE ar_documents SET approval_id = $2 WHERE id = $1', [id, req.id]);
    } catch (e) { await this.pool.query('UPDATE ar_documents SET status = $2, version = version + 1 WHERE id = $1', [id, d.status]); throw e; }
    await this.audit.record({ entity: AR_ENTITY, entityId: id, action: 'submit', after: { approval: 'requested' }, companyId });
    return this.get(companyId, id);
  }

  private async nextNumber(companyId: string, docType: 'AR_INV' | 'AR_CN' | 'AR_RCPT', date: string, c: PoolClient) {
    const fmt = { AR_INV: 'INV-{YYYY}-{N:6}', AR_CN: 'CN-{YYYY}-{N:6}', AR_RCPT: 'RCP-{YYYY}-{N:6}' }[docType];
    try { return await this.numbering.allocate(companyId, docType, date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType, format: fmt, reset: 'yearly', gapless: true }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, docType, date, c);
    }
  }

  async post(companyId: string, user: AuthUser, id: string) {
    const d = await this.get(companyId, id);
    if (d.status !== 'approved') throw new ConflictException('Only approved documents can be posted');
    const errors = await this.validate(companyId, d); if (errors.length) throw new BadRequestException(errors);
    const control = (await this.getSettings(companyId)).controlAccountId!;
    const lines = (d.lines as { line_no: number; description: string | null; product_id: string | null; account_id: string; quantity: string; unit_price: string | null; amount: string; tax_code: string | null; cost_center_id: string | null; fund_id: string | null; dimensions: Record<string, string> }[])
      .map((l) => ({ lineNo: l.line_no, description: l.description, productId: l.product_id, accountId: l.account_id, quantity: String(l.quantity), unitPrice: l.unit_price, amount: String(l.amount), taxCode: l.tax_code, costCenterId: l.cost_center_id, fundId: l.fund_id, dimensions: l.dimensions }));
    const taxes = (d.taxes as { line_no: number; account_id: string; amount: string }[]).map((t) => ({ lineNo: t.line_no, accountId: t.account_id, amount: String(t.amount) }));
    const memo = `${String(d.kind).replace('_', ' ')} · ${d.customer_name}`.slice(0, 200);
    const jl = journalLines(d.kind, { lines, total: String(d.total), taxes }, control, memo);
    const ev = await this.posting.emit(companyId, { eventType: 'ar.document.posted', sourceModule: 'ar', sourceRef: id, date: day(d.gl_date as string)!, currency: String(d.currency).trim(), exchangeRate: String(Number(d.exchange_rate)), payload: { documentId: id, kind: d.kind, customerId: d.customer_id, total: String(d.total), _journal: { description: memo, lines: jl } } });
    if (ev.status !== 'posted') throw new BadRequestException(`The accounting entry could not be posted: ${ev.error ?? ev.status}`);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const number = await this.nextNumber(companyId, d.kind === 'credit_note' ? 'AR_CN' : 'AR_INV', day(d.doc_date as string)!, c);
      const r = await c.query(`UPDATE ar_documents SET status = 'posted', number = $3, journal_id = $4, posted_by = $5, posted_at = now(), version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'approved'`, [id, companyId, number, ev.journal_id, user.id]);
      if (!r.rowCount) throw new ConflictException('The document changed concurrently; retry');
      await this.audit.record({ entity: AR_ENTITY, entityId: id, action: 'post', after: { number, journalId: ev.journal_id }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.get(companyId, id);
  }

  async voidDoc(companyId: string, user: AuthUser, id: string, date?: string) {
    const d = await this.get(companyId, id);
    if (d.status !== 'posted') throw new ConflictException('Only posted documents can be voided');
    if (D(d.amount_applied).gt(0) || (d.applications as unknown[]).length) throw new ConflictException('The document has applications; remove them first');
    const rev = await this.journals.reverse(companyId, user.id, d.journal_id as string, { date: date ?? new Date().toISOString().slice(0, 10), description: `Void ${d.number}` });
    await this.pool.query(`UPDATE ar_documents SET status = 'void', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ entity: AR_ENTITY, entityId: id, action: 'void', after: { reversalId: rev.id }, companyId });
    return this.get(companyId, id);
  }

  // ---- receipts and applications ----------------------------------------------------------------------
  async listReceipts(companyId: string, f: { customerId?: string; unappliedOnly?: boolean }) {
    const rows = await this.q(`SELECT r.id, r.customer_id, p.legal_name AS customer_name, r.number, r.receipt_date, r.method, r.reference, r.bank_account_id, r.currency, r.amount, r.amount_applied, r.status, r.journal_id, r.memo FROM ar_receipts r JOIN md_parties p ON p.id = r.customer_id
      WHERE r.company_id = $1 AND ($2::uuid IS NULL OR r.customer_id = $2) ORDER BY r.receipt_date DESC, r.created_at DESC LIMIT 500`, [companyId, f.customerId ?? null]);
    const out = rows.map((r) => ({ ...r, receipt_date: day(r.receipt_date), unapplied: r.status === 'posted' ? D(r.amount).minus(r.amount_applied).toFixed() : '0' }));
    return f.unappliedOnly ? out.filter((r) => D(r.unapplied).gt(0)) : out;
  }
  async getReceipt(companyId: string, id: string) {
    const r = (await this.listReceipts(companyId, {})).find((x) => x.id === id);
    if (!r) throw new NotFoundException('Receipt not found');
    return { ...r, applications: await this.q('SELECT id, source_type, source_id, invoice_id, amount, applied_on FROM ar_applications WHERE company_id = $1 AND source_id = $2 ORDER BY created_at', [companyId, id]) };
  }

  /** Books the cash (Dr bank / Cr AR) and optionally applies it to invoices in the same step; whatever stays unapplied is an on-account credit. */
  async createReceipt(companyId: string, user: AuthUser, i: { customerId: string; receiptDate: string; method: string; reference?: string | null; bankAccountId: string; amount: string; currency?: string; exchangeRate?: string; memo?: string | null; applications?: { invoiceId: string; amount: string }[] }) {
    const c1 = (await this.q('SELECT is_customer FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.customerId, companyId]))[0];
    if (!c1?.is_customer) throw new BadRequestException('Customer not found');
    const bank = (await this.q('SELECT gl_account_id, currency FROM bank_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND active', [i.bankAccountId, companyId]))[0];
    if (!bank) throw new BadRequestException('Bank account not found');
    const { base, code, decimals } = await this.currencyInfo(companyId, i.currency ?? String(bank.currency).trim());
    if (code !== String(bank.currency).trim()) throw new BadRequestException(`The bank account is in ${String(bank.currency).trim()}`);
    const amount = D(i.amount).toDecimalPlaces(decimals, Decimal.ROUND_HALF_EVEN); if (!amount.gt(0)) throw new BadRequestException('The amount must be greater than zero');
    const control = (await this.getSettings(companyId)).controlAccountId; if (!control) throw new BadRequestException('Configure the AR control account in AR settings first');
    const per = await this.periods.check(companyId, i.receiptDate, 'gl'); if (!per.ok) throw new BadRequestException(per.reason);
    const apps = i.applications ?? [];
    const sum = apps.reduce((t, a) => t.plus(a.amount), new Decimal(0)); if (sum.gt(amount)) throw new BadRequestException('The applications exceed the receipt amount');
    for (const a of apps) await this.assertApplicable(companyId, i.customerId, code, a.invoiceId, D(a.amount));
    const rate = await this.rate(companyId, base, code, i.receiptDate, i.exchangeRate);
    const id = uuidv7(); const memo = `Receipt ${i.method}${i.reference ? ` ${i.reference}` : ''}`.slice(0, 200);
    const ev = await this.posting.emit(companyId, { eventType: 'ar.receipt.posted', sourceModule: 'ar', sourceRef: id, date: i.receiptDate, currency: code, exchangeRate: String(Number(rate)), payload: { receiptId: id, customerId: i.customerId, amount: amount.toFixed(), _journal: { description: memo, lines: [{ accountId: bank.gl_account_id, debit: amount.toFixed(decimals), description: memo }, { accountId: control, credit: amount.toFixed(decimals), description: memo }] } } });
    if (ev.status !== 'posted') throw new BadRequestException(`The accounting entry could not be posted: ${ev.error ?? ev.status}`);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const number = await this.nextNumber(companyId, 'AR_RCPT', i.receiptDate, c);
      await c.query('INSERT INTO ar_receipts (id, company_id, customer_id, number, receipt_date, method, reference, bank_account_id, currency, exchange_rate, amount, journal_id, memo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
        [id, companyId, i.customerId, number, i.receiptDate, i.method, i.reference ?? null, i.bankAccountId, code, rate, amount.toFixed(), ev.journal_id, i.memo ?? null, user.id]);
      for (const a of apps) await this.applyTx(c, companyId, user.id, 'receipt', id, a.invoiceId, D(a.amount), i.receiptDate);
      await this.audit.record({ entity: 'ar_receipt', entityId: id, action: 'create', after: { number, amount: amount.toFixed(), applied: sum.toFixed() }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.getReceipt(companyId, id);
  }
  async voidReceipt(companyId: string, user: AuthUser, id: string, date?: string) {
    const r = await this.getReceipt(companyId, id);
    if (r.status !== 'posted') throw new ConflictException('The receipt is already void');
    if (D(r.amount_applied).gt(0) || r.applications.length) throw new ConflictException('The receipt has applications; remove them first');
    const rev = await this.journals.reverse(companyId, user.id, r.journal_id as string, { date: date ?? new Date().toISOString().slice(0, 10), description: `Void receipt ${r.number}` });
    await this.pool.query(`UPDATE ar_receipts SET status = 'void' WHERE id = $1`, [id]);
    await this.audit.record({ entity: 'ar_receipt', entityId: id, action: 'void', after: { reversalId: rev.id }, companyId });
    return this.getReceipt(companyId, id);
  }

  private async assertApplicable(companyId: string, customerId: string, currency: string, invoiceId: string, amount: Decimal) {
    const inv = (await this.q('SELECT customer_id, kind, status, currency, total, amount_applied FROM ar_documents WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [invoiceId, companyId]))[0];
    if (!inv) throw new NotFoundException('Invoice not found');
    if (inv.kind === 'credit_note') throw new BadRequestException('Cannot apply to a credit note');
    if (inv.status !== 'posted') throw new ConflictException('The invoice must be posted');
    if (inv.customer_id !== customerId) throw new BadRequestException('The invoice belongs to a different customer');
    if (String(inv.currency).trim() !== currency) throw new BadRequestException('The documents are in different currencies');
    if (!amount.gt(0)) throw new BadRequestException('The amount must be greater than zero');
    if (amount.gt(openAmount(String(inv.total), String(inv.amount_applied)))) throw new BadRequestException(`The invoice only has ${openAmount(String(inv.total), String(inv.amount_applied)).toFixed()} open`);
  }
  private async applyTx(c: PoolClient, companyId: string, userId: string, type: 'receipt' | 'credit_note', sourceId: string, invoiceId: string, amount: Decimal, date: string) {
    const inv = (await c.query('SELECT id, customer_id, kind, status, currency, total, amount_applied FROM ar_documents WHERE id = $1 AND company_id = $2 FOR UPDATE', [invoiceId, companyId])).rows[0];
    if (!inv || inv.status !== 'posted' || inv.kind === 'credit_note') throw new ConflictException('The invoice must be a posted invoice or debit note');
    const src = type === 'receipt'
      ? (await c.query(`SELECT id, customer_id, currency, amount AS total, amount_applied, status FROM ar_receipts WHERE id = $1 AND company_id = $2 FOR UPDATE`, [sourceId, companyId])).rows[0]
      : (await c.query(`SELECT id, customer_id, currency, total, amount_applied, status FROM ar_documents WHERE id = $1 AND company_id = $2 AND kind = 'credit_note' FOR UPDATE`, [sourceId, companyId])).rows[0];
    if (!src) throw new NotFoundException('Source not found');
    if (src.status !== 'posted') throw new ConflictException('The receipt or credit note must be posted');
    if (src.customer_id !== inv.customer_id) throw new BadRequestException('The documents belong to different customers');
    if (String(src.currency).trim() !== String(inv.currency).trim()) throw new BadRequestException('The documents are in different currencies');
    if (amount.gt(D(src.total).minus(src.amount_applied))) throw new BadRequestException(`Only ${D(src.total).minus(src.amount_applied).toFixed()} is available to apply`);
    if (amount.gt(openAmount(String(inv.total), String(inv.amount_applied)))) throw new BadRequestException(`The invoice only has ${openAmount(String(inv.total), String(inv.amount_applied)).toFixed()} open`);
    const id = uuidv7();
    await c.query('INSERT INTO ar_applications (id, company_id, source_type, source_id, invoice_id, amount, applied_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, type, sourceId, invoiceId, amount.toFixed(), date, userId]);
    await c.query(type === 'receipt' ? 'UPDATE ar_receipts SET amount_applied = amount_applied + $2 WHERE id = $1' : 'UPDATE ar_documents SET amount_applied = amount_applied + $2, version = version + 1 WHERE id = $1', [sourceId, amount.toFixed()]);
    await c.query('UPDATE ar_documents SET amount_applied = amount_applied + $2, version = version + 1, updated_at = now() WHERE id = $1', [invoiceId, amount.toFixed()]);
    await this.audit.record({ entity: AR_ENTITY, entityId: invoiceId, action: 'apply', after: { applicationId: id, sourceType: type, sourceId, amount: amount.toFixed() }, companyId }, c);
    return id;
  }
  async apply(companyId: string, user: AuthUser, i: { sourceType: 'receipt' | 'credit_note'; sourceId: string; invoiceId: string; amount: string; date: string }) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const id = await this.applyTx(c, companyId, user.id, i.sourceType, i.sourceId, i.invoiceId, D(i.amount), i.date);
      await c.query('COMMIT');
      return (await this.listApplications(companyId, undefined)).find((a) => a.id === id);
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  async unapply(companyId: string, id: string) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const a = (await c.query('SELECT source_type, source_id, invoice_id, amount FROM ar_applications WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId])).rows[0];
      if (!a) throw new NotFoundException('Application not found');
      await c.query(a.source_type === 'receipt' ? 'UPDATE ar_receipts SET amount_applied = amount_applied - $2 WHERE id = $1' : 'UPDATE ar_documents SET amount_applied = amount_applied - $2, version = version + 1 WHERE id = $1', [a.source_id, a.amount]);
      await c.query('UPDATE ar_documents SET amount_applied = amount_applied - $2, version = version + 1, updated_at = now() WHERE id = $1', [a.invoice_id, a.amount]);
      await c.query('DELETE FROM ar_applications WHERE id = $1', [id]);
      await this.audit.record({ entity: AR_ENTITY, entityId: a.invoice_id, action: 'unapply', after: { applicationId: id, sourceId: a.source_id, amount: String(a.amount) }, companyId }, c);
      await c.query('COMMIT');
      return { id, removed: true };
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  listApplications(companyId: string, documentId?: string) {
    return this.q('SELECT id, source_type, source_id, invoice_id, amount, applied_on FROM ar_applications WHERE company_id = $1 AND ($2::uuid IS NULL OR source_id = $2 OR invoice_id = $2) ORDER BY created_at', [companyId, documentId ?? null]);
  }

  // ---- statements ---------------------------------------------------------------------------------------------
  /** Open invoices (with aging), unapplied credits, and the account activity between two dates with a running balance. */
  async statement(companyId: string, customerId: string, o: { from: string; to: string }) {
    const cust = (await this.q('SELECT id, code, legal_name FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [customerId, companyId]))[0];
    if (!cust) throw new NotFoundException('Customer not found');
    const currencies = await this.q(`SELECT DISTINCT currency FROM (SELECT currency FROM ar_documents WHERE company_id = $1 AND customer_id = $2 AND status = 'posted' UNION SELECT currency FROM ar_receipts WHERE company_id = $1 AND customer_id = $2 AND status = 'posted') x`, [companyId, customerId]);
    const docs = await this.q(`SELECT id, kind, number, po_number, doc_date, due_date, currency, total, amount_applied FROM ar_documents WHERE company_id = $1 AND customer_id = $2 AND status = 'posted' AND deleted_at IS NULL ORDER BY doc_date, number`, [companyId, customerId]);
    const rcpts = await this.q(`SELECT id, number, receipt_date, method, reference, currency, amount, amount_applied FROM ar_receipts WHERE company_id = $1 AND customer_id = $2 AND status = 'posted' ORDER BY receipt_date, number`, [companyId, customerId]);
    const out = [];
    for (const { currency } of currencies as { currency: string }[]) {
      const cur = String(currency).trim();
      const txs: (StmtTx & { id: string })[] = [
        ...docs.filter((d) => String(d.currency).trim() === cur).map((d) => ({ id: d.id as string, date: day(d.doc_date)!, type: d.kind as StmtTx['type'], reference: d.number as string, description: d.po_number ? `PO ${d.po_number}` : String(d.kind).replace('_', ' '), amount: (d.kind === 'credit_note' ? D(d.total).neg() : D(d.total)).toFixed() })),
        ...rcpts.filter((r) => String(r.currency).trim() === cur).map((r) => ({ id: r.id as string, date: day(r.receipt_date)!, type: 'receipt' as const, reference: r.number as string, description: `Payment ${r.method}${r.reference ? ` ${r.reference}` : ''}`, amount: D(r.amount).neg().toFixed() })),
      ];
      const opening = txs.filter((t) => t.date < o.from).reduce((t, x) => t.plus(x.amount), new Decimal(0));
      const run = runStatement(opening.toFixed(), txs.filter((t) => t.date >= o.from && t.date <= o.to));
      const upto = txs.filter((t) => t.date <= o.to).reduce((t, x) => t.plus(x.amount), new Decimal(0));
      const open = docs.filter((d) => String(d.currency).trim() === cur && d.kind !== 'credit_note' && day(d.doc_date)! <= o.to && openAmount(String(d.total), String(d.amount_applied)).gt(0)).map((d) => ({ id: d.id, number: d.number, kind: d.kind, docDate: day(d.doc_date), dueDate: day(d.due_date), open: openAmount(String(d.total), String(d.amount_applied)).toFixed(), ...aging(day(d.due_date)!, o.to) }));
      const credits = [
        ...docs.filter((d) => String(d.currency).trim() === cur && d.kind === 'credit_note' && D(d.total).gt(d.amount_applied)).map((d) => ({ id: d.id, type: 'credit_note', reference: d.number, available: D(d.total).minus(d.amount_applied).toFixed() })),
        ...rcpts.filter((r) => String(r.currency).trim() === cur && D(r.amount).gt(r.amount_applied)).map((r) => ({ id: r.id, type: 'receipt', reference: r.number, available: D(r.amount).minus(r.amount_applied).toFixed() })),
      ];
      const buckets = Object.fromEntries(BUCKETS.map((b) => [b, open.filter((x) => x.bucket === b).reduce((t, x) => t.plus(x.open), new Decimal(0)).toFixed()])) as Record<Bucket, string>;
      out.push({ currency: cur, openingBalance: opening.toFixed(), lines: run.lines, closingBalance: run.closing, balanceDue: upto.toFixed(), openInvoices: open, aging: buckets, unappliedCredits: credits, totalUnapplied: credits.reduce((t, x) => t.plus(x.available), new Decimal(0)).toFixed() });
    }
    return { customer: { id: cust.id, code: cust.code, name: cust.legal_name }, from: o.from, to: o.to, accounts: out };
  }
}
