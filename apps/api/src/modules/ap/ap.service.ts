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
import { availableCredit, computeDocument, isCredit, journalLines, openPayable, type ApKind, type DocLineIn } from './ap-rules';

export const AP_ENTITY = 'ap_document';
const day = (v: Date | string | null) => (v === null ? null : typeof v === 'string' ? v : v.toISOString().slice(0, 10));
const D = (v: unknown) => new Decimal(String(v ?? 0));
const COLS = 'id, supplier_id, kind, supplier_ref, number, doc_date, gl_date, due_date, currency, exchange_rate, payment_terms_id, status, subtotal, tax_total, use_tax_total, withholding_rate, withholding_total, total, amount_applied, amount_paid, memo, approval_id, journal_id, created_by, posted_at, version, created_at';

export interface ApBase {
  id: string; supplier_id: string; supplier_name?: string; kind: ApKind; supplier_ref: string; number: string | null; doc_date: string; gl_date: string; due_date: string; currency: string; exchange_rate: string | number; status: string;
  total: string; withholding_total: string; amount_applied: string; amount_paid: string; journal_id: string | null; version: number; open_amount: string; available_credit: string;
  [k: string]: unknown;
}
export type ApDoc = ApBase & { lines: Record<string, unknown>[]; taxes: Record<string, unknown>[]; applications: Record<string, unknown>[] };
export interface DocInput {
  supplierId: string; kind: ApKind; supplierRef: string; docDate: string; glDate?: string; dueDate?: string; paymentTermsId?: string | null; currency?: string; exchangeRate?: string;
  withholdingRate?: string; memo?: string | null; selfAssessUseTax?: boolean; shipTo?: { state?: string; county?: string; city?: string }; lines: DocLineIn[];
}

@Injectable()
export class ApService implements OnModuleInit {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly gl: GlService, private readonly periods: PeriodsService, private readonly journals: JournalsService, private readonly posting: PostingService,
    private readonly locale: LocaleService, private readonly numbering: NumberingService, private readonly approvals: ApprovalsService, private readonly terms: TermsService, private readonly tax: TaxService,
  ) {}
  private readonly guards: { validate: ((companyId: string, d: ApDoc) => Promise<string[]>)[]; void: ((companyId: string, d: ApDoc) => Promise<string[]>)[] } = { validate: [], void: [] };
  private readonly postHooks: ((companyId: string, d: ApDoc) => Promise<void>)[] = [];
  /** Other modules (e.g. procurement's three-way match) can veto validation/voiding with error messages, or react after posting. */
  addGuard(kind: 'validate' | 'void', fn: (companyId: string, d: ApDoc) => Promise<string[]>) { this.guards[kind].push(fn); }
  addPostHook(fn: (companyId: string, d: ApDoc) => Promise<void>) { this.postHooks.push(fn); }
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  onModuleInit() { this.approvals.onDecision((d) => this.onDecision(d)); }

  private async onDecision(d: Decision) {
    if (d.entityType !== AP_ENTITY) return;
    const to = d.status === 'approved' ? 'approved' : 'rejected';
    const r = await this.pool.query(`UPDATE ap_documents SET status = $3, version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'pending_approval'`, [d.entityId, d.companyId, to]);
    if (r.rowCount) await this.audit.record({ entity: AP_ENTITY, entityId: d.entityId, action: `approval_${to}`, after: { requestId: d.requestId }, companyId: d.companyId, actor: d.decidedBy ? { id: d.decidedBy, email: '' } : null });
  }

  // ---- settings --------------------------------------------------------------------------
  async getSettings(companyId: string) {
    const s = (await this.q('SELECT control_account_id, advances_account_id, withholding_account_id FROM ap_settings WHERE company_id = $1', [companyId]))[0];
    return { controlAccountId: s?.control_account_id ?? null, advancesAccountId: s?.advances_account_id ?? null, withholdingAccountId: s?.withholding_account_id ?? null };
  }
  async setSettings(companyId: string, i: { controlAccountId?: string | null; advancesAccountId?: string | null; withholdingAccountId?: string | null }) {
    const check = async (id: string | null | undefined, type: string, what: string) => {
      if (!id) return;
      const a = (await this.q('SELECT type, is_postable FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
      if (!a || a.type !== type || !a.is_postable) throw new BadRequestException(`${what} must be a postable ${type} account`);
    };
    await check(i.controlAccountId, 'liability', 'The AP control account'); await check(i.withholdingAccountId, 'liability', 'The withholding account'); await check(i.advancesAccountId, 'asset', 'The advances account');
    const cur = await this.getSettings(companyId);
    const n = { controlAccountId: i.controlAccountId === undefined ? cur.controlAccountId : i.controlAccountId, advancesAccountId: i.advancesAccountId === undefined ? cur.advancesAccountId : i.advancesAccountId, withholdingAccountId: i.withholdingAccountId === undefined ? cur.withholdingAccountId : i.withholdingAccountId };
    await this.pool.query(`INSERT INTO ap_settings (company_id, control_account_id, advances_account_id, withholding_account_id) VALUES ($1,$2,$3,$4) ON CONFLICT (company_id) DO UPDATE SET control_account_id = EXCLUDED.control_account_id, advances_account_id = EXCLUDED.advances_account_id, withholding_account_id = EXCLUDED.withholding_account_id, updated_at = now()`, [companyId, n.controlAccountId, n.advancesAccountId, n.withholdingAccountId]);
    await this.audit.record({ entity: 'ap_settings', entityId: companyId, action: 'update', before: cur, after: n, companyId });
    return n;
  }

  // ---- reads ---------------------------------------------------------------------------------
  private decorate(r: Record<string, unknown>): ApBase {
    const a = { kind: r.kind as ApKind, total: String(r.total), withholdingTotal: String(r.withholding_total), applied: String(r.amount_applied), paid: String(r.amount_paid) };
    const posted = r.status === 'posted';
    return { ...(r as ApBase), doc_date: day(r.doc_date as string)!, gl_date: day(r.gl_date as string)!, due_date: day(r.due_date as string)!, open_amount: posted ? openPayable(a).toFixed() : '0', available_credit: posted ? availableCredit(a).toFixed() : '0' };
  }
  async list(companyId: string, f: { status?: string; supplierId?: string; kind?: string; from?: string; to?: string; q?: string; openOnly?: boolean }) {
    const rows = await this.q(`SELECT d.${COLS.split(', ').join(', d.')}, p.legal_name AS supplier_name FROM ap_documents d JOIN md_parties p ON p.id = d.supplier_id
      WHERE d.company_id = $1 AND d.deleted_at IS NULL AND ($2::text IS NULL OR d.status = $2) AND ($3::uuid IS NULL OR d.supplier_id = $3) AND ($4::text IS NULL OR d.kind = $4)
        AND ($5::date IS NULL OR d.doc_date >= $5) AND ($6::date IS NULL OR d.doc_date <= $6) AND ($7::text IS NULL OR d.supplier_ref ILIKE $7 OR d.number ILIKE $7 OR p.legal_name ILIKE $7)
      ORDER BY d.doc_date DESC, d.created_at DESC LIMIT 500`, [companyId, f.status ?? null, f.supplierId ?? null, f.kind ?? null, f.from ?? null, f.to ?? null, f.q ? `%${f.q}%` : null]);
    const out = rows.map((r) => this.decorate(r));
    return f.openOnly ? out.filter((r) => D(r.open_amount).gt(0) || D(r.available_credit).gt(0)) : out;
  }
  async get(companyId: string, id: string): Promise<ApDoc> {
    const d = (await this.q(`SELECT d.${COLS.split(', ').join(', d.')}, p.legal_name AS supplier_name FROM ap_documents d JOIN md_parties p ON p.id = d.supplier_id WHERE d.id = $1 AND d.company_id = $2 AND d.deleted_at IS NULL`, [id, companyId]))[0];
    if (!d) throw new NotFoundException('Document not found');
    const lines = await this.q('SELECT line_no, description, account_id, quantity, unit_price, amount, tax_amount, tax_code, cost_center_id, fund_id, dimensions FROM ap_document_lines WHERE document_id = $1 ORDER BY line_no', [id]);
    const taxes = await this.q('SELECT line_no, jurisdiction, name, rate, base, amount, account_id FROM ap_document_taxes WHERE document_id = $1 ORDER BY line_no, jurisdiction', [id]);
    const applications = await this.q('SELECT id, credit_id, invoice_id, amount, applied_on, journal_id FROM ap_applications WHERE company_id = $1 AND (credit_id = $2 OR invoice_id = $2) ORDER BY created_at', [companyId, id]);
    return { ...this.decorate(d), lines, taxes, applications };
  }

  // ---- drafts ---------------------------------------------------------------------------------
  private async decimals(companyId: string, currency?: string) {
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    const code = currency ?? base;
    const cur = (await this.locale.listCurrencies()).find((c) => c.code === code);
    if (!cur) throw new BadRequestException(`Unknown currency ${code}`);
    return { base, code, decimals: cur.decimals };
  }
  private async resolveRate(companyId: string, base: string, cur: string, date: string, given?: string) {
    if (cur === base) return '1';
    if (given) return given;
    const r = await this.locale.findRate(companyId, cur, base, date);
    if (!r) throw new BadRequestException(`No ${cur}→${base} exchange rate for ${date}; give exchangeRate`);
    return r.rate.toFixed();
  }
  private async prepare(companyId: string, i: DocInput) {
    const sup = (await this.q('SELECT is_supplier, status FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.supplierId, companyId]))[0];
    if (!sup) throw new BadRequestException('Supplier not found');
    if (!sup.is_supplier) throw new BadRequestException('The party is not flagged as a supplier');
    if (sup.status !== 'active') throw new BadRequestException('The supplier is inactive');
    const { base, code, decimals } = await this.decimals(companyId, i.currency);
    const rate = await this.resolveRate(companyId, base, code, i.docDate, i.exchangeRate);
    const calc = computeDocument(i.lines, { decimals, withholdingRate: i.withholdingRate ?? '0' });
    const errors = [...calc.errors];
    if (i.kind === 'prepayment') {
      if (calc.lines.length !== 1) errors.push('A prepayment has exactly one line');
      if (D(calc.taxTotal).gt(0) || D(i.withholdingRate ?? 0).gt(0) || i.selfAssessUseTax) errors.push('A prepayment carries no tax or withholding');
    } else calc.lines.forEach((l, n) => { if (!l.accountId) errors.push(`Line ${n + 1}: choose an account`); });
    if (i.selfAssessUseTax && calc.lines.some((l) => D(l.taxAmount).gt(0))) errors.push('Use tax cannot be self-assessed on lines where the supplier already charged tax');
    if (i.selfAssessUseTax && !i.shipTo?.state) errors.push('shipTo.state is required to self-assess use tax');
    if (errors.length) throw new BadRequestException(errors);
    let dueDate = i.dueDate; const glDate = i.glDate ?? i.docDate;
    if (!dueDate) dueDate = i.paymentTermsId ? (await this.terms.paymentTermDates(companyId, i.paymentTermsId, i.docDate)).dueDate : i.docDate;
    if (dueDate < i.docDate) throw new BadRequestException('The due date cannot precede the document date');
    let useTax: { lineNo: number; jurisdiction: string; name: string; rate: string; base: string; amount: string; accountId: string | null }[] = [];
    if (i.selfAssessUseTax) {
      const r = await this.tax.calculate(companyId, { date: i.docDate, direction: 'purchase', partyId: i.supplierId, shipTo: i.shipTo!, currency: code, lines: calc.lines.map((l) => ({ amount: l.amount, taxCode: l.taxCode ?? undefined })) });
      useTax = r.lines.flatMap((l) => l.taxes.filter((t) => D(t.amount).gt(0)).map((t) => ({ lineNo: l.index + 1, jurisdiction: t.jurisdiction, name: t.name, rate: t.rate, base: t.base, amount: t.amount, accountId: t.accountId })));
    }
    return { code, rate, calc, dueDate, glDate, useTax, useTaxTotal: useTax.reduce((t, x) => t.plus(x.amount), new Decimal(0)).toFixed(decimals) };
  }
  private async writeBody(c: PoolClient, id: string, p: Awaited<ReturnType<ApService['prepare']>>) {
    await c.query('DELETE FROM ap_document_lines WHERE document_id = $1', [id]); await c.query('DELETE FROM ap_document_taxes WHERE document_id = $1', [id]);
    for (const [n, l] of p.calc.lines.entries()) await c.query('INSERT INTO ap_document_lines (id, document_id, line_no, description, account_id, quantity, unit_price, amount, tax_amount, tax_code, cost_center_id, fund_id, dimensions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [uuidv7(), id, n + 1, l.description, l.accountId, l.quantity, l.unitPrice, l.amount, l.taxAmount, l.taxCode, l.costCenterId, l.fundId, JSON.stringify(l.dimensions)]);
    for (const t of p.useTax) await c.query('INSERT INTO ap_document_taxes (id, document_id, line_no, jurisdiction, name, rate, base, amount, account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [uuidv7(), id, t.lineNo, t.jurisdiction, t.name, t.rate, t.base, t.amount, t.accountId]);
  }
  private dupCheck(e: unknown): never { if ((e as { code?: string }).code === '23505') throw new ConflictException('This supplier already has a document of this kind with that number'); throw e; }

  async create(companyId: string, userId: string | null, i: DocInput) {
    const p = await this.prepare(companyId, i); const id = uuidv7();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`INSERT INTO ap_documents (id, company_id, supplier_id, kind, supplier_ref, doc_date, gl_date, due_date, currency, exchange_rate, payment_terms_id, subtotal, tax_total, use_tax_total, withholding_rate, withholding_total, total, memo, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`, [id, companyId, i.supplierId, i.kind, i.supplierRef, i.docDate, p.glDate, p.dueDate, p.code, p.rate, i.paymentTermsId ?? null, p.calc.subtotal, p.calc.taxTotal, p.useTaxTotal, i.withholdingRate ?? '0', p.calc.withholdingTotal, p.calc.total, i.memo ?? null, userId]);
      await this.writeBody(c, id, p);
      await this.audit.record({ entity: AP_ENTITY, entityId: id, action: 'create', after: { kind: i.kind, supplierRef: i.supplierRef, total: p.calc.total }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); this.dupCheck(e); } finally { c.release(); }
    return this.get(companyId, id);
  }

  async update(companyId: string, id: string, i: DocInput & { version: number }) {
    const cur = await this.get(companyId, id);
    if (cur.status !== 'draft' && cur.status !== 'rejected') throw new ConflictException(`A ${String(cur.status).replace('_', ' ')} document cannot be edited`);
    const p = await this.prepare(companyId, i);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await c.query(`UPDATE ap_documents SET supplier_id=$3, kind=$4, supplier_ref=$5, doc_date=$6, gl_date=$7, due_date=$8, currency=$9, exchange_rate=$10, payment_terms_id=$11, subtotal=$12, tax_total=$13, use_tax_total=$14, withholding_rate=$15, withholding_total=$16, total=$17, memo=$18, status='draft', version=version+1, updated_at=now()
        WHERE id=$1 AND company_id=$2 AND version=$19 AND status IN ('draft','rejected')`, [id, companyId, i.supplierId, i.kind, i.supplierRef, i.docDate, p.glDate, p.dueDate, p.code, p.rate, i.paymentTermsId ?? null, p.calc.subtotal, p.calc.taxTotal, p.useTaxTotal, i.withholdingRate ?? '0', p.calc.withholdingTotal, p.calc.total, i.memo ?? null, i.version]);
      if (!r.rowCount) throw new ConflictException('The document was modified by someone else; reload it');
      await this.writeBody(c, id, p);
      await this.audit.record({ entity: AP_ENTITY, entityId: id, action: 'update', after: { total: p.calc.total }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); this.dupCheck(e); } finally { c.release(); }
    return this.get(companyId, id);
  }

  async remove(companyId: string, id: string) {
    const r = await this.pool.query(`UPDATE ap_documents SET deleted_at = now() WHERE id = $1 AND company_id = $2 AND status IN ('draft','rejected') AND deleted_at IS NULL`, [id, companyId]);
    if (!r.rowCount) throw new ConflictException('Only draft or rejected documents can be deleted');
    await this.audit.record({ entity: AP_ENTITY, entityId: id, action: 'delete', companyId });
    return { id, deleted: true };
  }

  // ---- validation, approval, posting ----------------------------------------------------------
  async validate(companyId: string, d: ApDoc) {
    const errors: string[] = [];
    const s = await this.getSettings(companyId);
    if (!s.controlAccountId) errors.push('Configure the AP control account in AP settings first');
    if (d.kind === 'prepayment' && !s.advancesAccountId) errors.push('Configure the advances account in AP settings first');
    if (D(d.withholding_total).gt(0) && !s.withholdingAccountId) errors.push('Configure the withholding account in AP settings first');
    const p = await this.periods.check(companyId, day(d.gl_date)!, 'gl');
    if (!p.ok) errors.push(p.reason!);
    for (const l of d.lines as { line_no: number; account_id: string | null; cost_center_id: string | null; fund_id: string | null; dimensions: Record<string, string> }[]) {
      if (!l.account_id) continue;
      errors.push(...(await this.gl.validateLine(companyId, l.account_id, { costCenterId: l.cost_center_id, fundId: l.fund_id, dimensions: l.dimensions }, day(d.gl_date)!, true)).map((m) => `Line ${l.line_no}: ${m}`));
    }
    for (const t of d.taxes as { jurisdiction: string; account_id: string | null }[]) if (!t.account_id) errors.push(`Use tax ${t.jurisdiction}: the rate has no liability account`);
    for (const g of this.guards.validate) errors.push(...(await g(companyId, d)));
    return errors;
  }
  async check(companyId: string, id: string) { const errors = await this.validate(companyId, await this.get(companyId, id)); return { ok: !errors.length, errors }; }

  async submit(companyId: string, user: AuthUser, id: string) {
    const d = await this.get(companyId, id);
    if (d.status !== 'draft' && d.status !== 'rejected') throw new ConflictException(`A ${String(d.status).replace('_', ' ')} document cannot be submitted`);
    const errors = await this.validate(companyId, d); if (errors.length) throw new BadRequestException(errors);
    const amount = String(d.total);
    const policy = (await this.q(`SELECT 1 FROM wf_policies WHERE company_id = $1 AND entity_type = $2 AND active AND ($3::numeric >= COALESCE(min_amount, $3::numeric)) AND ($3::numeric <= COALESCE(max_amount, $3::numeric)) LIMIT 1`, [companyId, AP_ENTITY, amount]))[0];
    if (!policy) {
      await this.pool.query(`UPDATE ap_documents SET status = 'approved', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: AP_ENTITY, entityId: id, action: 'submit', after: { approval: 'not required' }, companyId });
      return this.get(companyId, id);
    }
    await this.pool.query(`UPDATE ap_documents SET status = 'pending_approval', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    try {
      const req = await this.approvals.submit(companyId, user, { entityType: AP_ENTITY, entityId: id, amount, summary: `${d.kind} ${d.supplier_ref} · ${d.supplier_name}` });
      await this.pool.query('UPDATE ap_documents SET approval_id = $2 WHERE id = $1', [id, req.id]);
    } catch (e) { await this.pool.query('UPDATE ap_documents SET status = $2, version = version + 1 WHERE id = $1', [id, d.status]); throw e; }
    await this.audit.record({ entity: AP_ENTITY, entityId: id, action: 'submit', after: { approval: 'requested' }, companyId });
    return this.get(companyId, id);
  }

  private async ensureNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'AP_DOC', date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'AP_DOC', format: 'AP-{YYYY}-{N:6}', reset: 'yearly', gapless: true }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'AP_DOC', date, c);
    }
  }

  /** Posts an approved document through the posting engine (event `ap.document.posted`, idempotent per document). */
  async post(companyId: string, user: AuthUser, id: string) {
    const d = await this.get(companyId, id);
    if (d.status !== 'approved') throw new ConflictException('Only approved documents can be posted');
    const errors = await this.validate(companyId, d); if (errors.length) throw new BadRequestException(errors);
    const s = await this.getSettings(companyId);
    const lines = (d.lines as { line_no: number; description: string | null; account_id: string | null; quantity: string; unit_price: string | null; amount: string; tax_amount: string; tax_code: string | null; cost_center_id: string | null; fund_id: string | null; dimensions: Record<string, string> }[])
      .map((l) => ({ lineNo: l.line_no, description: l.description, accountId: l.account_id, quantity: String(l.quantity), unitPrice: l.unit_price, amount: String(l.amount), taxAmount: String(l.tax_amount), taxCode: l.tax_code, costCenterId: l.cost_center_id, fundId: l.fund_id, dimensions: l.dimensions }));
    const useTax = (d.taxes as { line_no: number; account_id: string; amount: string }[]).map((t) => ({ lineNo: t.line_no, accountId: t.account_id, amount: String(t.amount) }));
    const memo = `${String(d.kind).replace('_', ' ')} ${d.supplier_ref} · ${d.supplier_name}`.slice(0, 200);
    const jl = journalLines(d.kind as ApKind, { lines, total: String(d.total), withholdingTotal: String(d.withholding_total), useTax }, { control: s.controlAccountId!, advances: s.advancesAccountId, withholding: s.withholdingAccountId }, memo);
    const ev = await this.posting.emit(companyId, { eventType: 'ap.document.posted', sourceModule: 'ap', sourceRef: id, date: day(d.gl_date)!, currency: String(d.currency).trim(), exchangeRate: String(Number(d.exchange_rate)), payload: { documentId: id, kind: d.kind, supplierId: d.supplier_id, supplierRef: d.supplier_ref, total: String(d.total), _journal: { description: memo, lines: jl } } });
    if (ev.status !== 'posted') throw new BadRequestException(`The accounting entry could not be posted: ${ev.error ?? ev.status}`);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const number = await this.ensureNumber(companyId, day(d.doc_date)!, c);
      const r = await c.query(`UPDATE ap_documents SET status = 'posted', number = $3, journal_id = $4, posted_by = $5, posted_at = now(), version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'approved'`, [id, companyId, number, ev.journal_id, user.id]);
      if (!r.rowCount) throw new ConflictException('The document changed concurrently; retry');
      await this.audit.record({ entity: AP_ENTITY, entityId: id, action: 'post', after: { number, journalId: ev.journal_id }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    const posted = await this.get(companyId, id);
    for (const h of this.postHooks) await h(companyId, posted);
    return posted;
  }

  /** Voids a posted document that has no applications or payments, by reversing its journal. */
  async voidDoc(companyId: string, user: AuthUser, id: string, date?: string) {
    const d = await this.get(companyId, id);
    if (d.status !== 'posted') throw new ConflictException('Only posted documents can be voided');
    if (D(d.amount_applied).gt(0) || D(d.amount_paid).gt(0) || (d.applications as unknown[]).length) throw new ConflictException('The document has applications or payments; undo them first');
    for (const g of this.guards.void) { const e = await g(companyId, d); if (e.length) throw new ConflictException(e.join('; ')); }
    const rev = await this.journals.reverse(companyId, user.id, d.journal_id as string, { date: date ?? new Date().toISOString().slice(0, 10), description: `Void ${d.number}: ${d.supplier_ref}` });
    await this.pool.query(`UPDATE ap_documents SET status = 'void', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ entity: AP_ENTITY, entityId: id, action: 'void', after: { reversalId: rev.id }, companyId });
    return this.get(companyId, id);
  }

  // ---- applications (credit notes and prepayments against invoices) ------------------------------
  async listApplications(companyId: string, documentId?: string) {
    return this.q(`SELECT a.id, a.credit_id, a.invoice_id, a.amount, a.applied_on, a.journal_id, c.kind AS credit_kind, c.supplier_ref AS credit_ref, i.supplier_ref AS invoice_ref
                     FROM ap_applications a JOIN ap_documents c ON c.id = a.credit_id JOIN ap_documents i ON i.id = a.invoice_id
                    WHERE a.company_id = $1 AND ($2::uuid IS NULL OR a.credit_id = $2 OR a.invoice_id = $2) ORDER BY a.created_at`, [companyId, documentId ?? null]);
  }
  async apply(companyId: string, user: AuthUser, i: { creditId: string; invoiceId: string; amount: string; date: string }) {
    const amount = D(i.amount);
    if (!amount.gt(0)) throw new BadRequestException('The amount must be greater than zero');
    const c = await this.pool.connect();
    let committed = false;
    try {
      await c.query('BEGIN');
      const rows = (await c.query('SELECT id, supplier_id, kind, status, currency, total, withholding_total, amount_applied, amount_paid, supplier_ref FROM ap_documents WHERE id = ANY($1) AND company_id = $2 AND deleted_at IS NULL ORDER BY id FOR UPDATE', [[i.creditId, i.invoiceId], companyId])).rows;
      const cr = rows.find((r) => r.id === i.creditId), inv = rows.find((r) => r.id === i.invoiceId);
      if (!cr || !inv) throw new NotFoundException('Document not found');
      if (!isCredit(cr.kind)) throw new BadRequestException('Only credit notes and prepayments can be applied');
      if (inv.kind !== 'invoice' && inv.kind !== 'debit_note') throw new BadRequestException('Credits can only be applied to invoices and debit notes');
      if (cr.status !== 'posted' || inv.status !== 'posted') throw new ConflictException('Both documents must be posted');
      if (cr.supplier_id !== inv.supplier_id) throw new BadRequestException('The documents belong to different suppliers');
      if (cr.currency !== inv.currency) throw new BadRequestException('The documents are in different currencies');
      const sh = (r: Record<string, unknown>) => ({ kind: r.kind as ApKind, total: String(r.total), withholdingTotal: String(r.withholding_total), applied: String(r.amount_applied), paid: String(r.amount_paid) });
      if (amount.gt(availableCredit(sh(cr)))) throw new BadRequestException(`Only ${availableCredit(sh(cr)).toFixed()} of the credit is available`);
      if (amount.gt(openPayable(sh(inv)))) throw new BadRequestException(`The invoice only has ${openPayable(sh(inv)).toFixed()} open`);
      const id = uuidv7(); let journalId: string | null = null;
      if (cr.kind === 'prepayment') {
        const s = await this.getSettings(companyId);
        if (!s.controlAccountId || !s.advancesAccountId) throw new BadRequestException('Configure the AP control and advances accounts first');
        const cur = String(cr.currency).trim(); const rate = String(Number((await c.query('SELECT exchange_rate FROM ap_documents WHERE id = $1', [cr.id])).rows[0].exchange_rate));
        const ev = await this.posting.emit(companyId, { eventType: 'ap.prepayment.applied', sourceModule: 'ap', sourceRef: id, date: i.date, currency: cur, exchangeRate: rate, payload: { applicationId: id, creditId: cr.id, invoiceId: inv.id, amount: amount.toFixed(), _journal: { description: `Apply advance ${cr.supplier_ref} to ${inv.supplier_ref}`, lines: [{ accountId: s.controlAccountId, debit: amount.toFixed() }, { accountId: s.advancesAccountId, credit: amount.toFixed() }] } } });
        if (ev.status !== 'posted') throw new BadRequestException(`The accounting entry could not be posted: ${ev.error ?? ev.status}`);
        journalId = ev.journal_id;
      }
      await c.query('INSERT INTO ap_applications (id, company_id, credit_id, invoice_id, amount, applied_on, journal_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, cr.id, inv.id, amount.toFixed(), i.date, journalId, user.id]);
      await c.query('UPDATE ap_documents SET amount_applied = amount_applied + $2, version = version + 1, updated_at = now() WHERE id = ANY($1)', [[cr.id, inv.id], amount.toFixed()]);
      await this.audit.record({ entity: AP_ENTITY, entityId: inv.id, action: 'apply', after: { applicationId: id, creditId: cr.id, amount: amount.toFixed() }, companyId }, c);
      await c.query('COMMIT'); committed = true;
      return (await this.listApplications(companyId)).find((a) => a.id === id);
    } catch (e) { if (!committed) await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }

  /** Open payables and available credits of one supplier (feeds payment runs, T4.3, and the aging report, T4.7). */
  async openItems(companyId: string, supplierId: string) {
    const docs = await this.list(companyId, { supplierId, status: 'posted', openOnly: true });
    const payable = docs.filter((d) => D(d.open_amount).gt(0)), credits = docs.filter((d) => D(d.available_credit).gt(0));
    return { supplierId, payable, credits, totalPayable: payable.reduce((t, d) => t.plus(d.open_amount as string), new Decimal(0)).toFixed(), totalCredits: credits.reduce((t, d) => t.plus(d.available_credit as string), new Decimal(0)).toFixed() };
  }
}
