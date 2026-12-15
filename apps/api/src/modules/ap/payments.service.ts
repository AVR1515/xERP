import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { JournalsService } from '../gl/journals.service';
import { PeriodsService } from '../gl/periods.service';
import { PostingService } from '../gl/posting.service';
import { decryptSecret, encryptSecret } from '../iam/crypto-secrets';
import type { AuthUser } from '../iam/iam.service';
import { validRouting } from '../masterdata/party-rules';
import { NumberingService } from '../platform/numbering.service';
import { ApprovalsService, type Decision } from '../workflow/approvals.service';
import { ApService } from './ap.service';
import { buildNacha } from './nacha';
import { amountInWords, positivePayCsv, threshold1099, withheldShare } from './payment-rules';

export const BATCH_ENTITY = 'ap_payment_batch';
const day = (v: Date | string | null) => (v === null ? null : typeof v === 'string' ? v : v.toISOString().slice(0, 10));
const D = (v: unknown) => new Decimal(String(v ?? 0));
const BANK_COLS = 'id, code, name, bank_name, gl_account_id, currency, routing_number, account_last4, ach_company_id, ach_company_name, next_check_number, active';

@Injectable()
export class PaymentsService implements OnModuleInit {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly ap: ApService, private readonly posting: PostingService, private readonly journals: JournalsService,
    private readonly periods: PeriodsService, private readonly numbering: NumberingService, private readonly approvals: ApprovalsService,
  ) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  onModuleInit() { this.approvals.onDecision((d) => this.onDecision(d)); }
  private async onDecision(d: Decision) {
    if (d.entityType !== BATCH_ENTITY) return;
    const to = d.status === 'approved' ? 'approved' : 'rejected';
    const r = await this.pool.query(`UPDATE ap_payment_batches SET status = $3, version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'pending_approval'`, [d.entityId, d.companyId, to]);
    if (r.rowCount) await this.audit.record({ entity: BATCH_ENTITY, entityId: d.entityId, action: `approval_${to}`, after: { requestId: d.requestId }, companyId: d.companyId, actor: d.decidedBy ? { id: d.decidedBy, email: '' } : null });
  }

  // ---- company bank accounts -----------------------------------------------------------------
  listBankAccounts(companyId: string) { return this.q(`SELECT ${BANK_COLS} FROM bank_accounts WHERE company_id = $1 AND deleted_at IS NULL ORDER BY code`, [companyId]); }
  async createBankAccount(companyId: string, i: { code: string; name: string; bankName: string; glAccountId: string; currency?: string; routingNumber?: string; accountNumber?: string; achCompanyId?: string; achCompanyName?: string; nextCheckNumber?: number }) {
    const a = (await this.q('SELECT type, is_postable FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.glAccountId, companyId]))[0];
    if (!a || a.type !== 'asset' || !a.is_postable) throw new BadRequestException('The ledger account must be a postable asset account');
    if (i.routingNumber && !validRouting(i.routingNumber)) throw new BadRequestException('Routing number is not a valid ABA number');
    const id = uuidv7();
    try {
      await this.pool.query('INSERT INTO bank_accounts (id, company_id, code, name, bank_name, gl_account_id, currency, routing_number, account_enc, account_last4, ach_company_id, ach_company_name, next_check_number) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
        [id, companyId, i.code, i.name, i.bankName, i.glAccountId, i.currency ?? 'USD', i.routingNumber ?? null, i.accountNumber ? encryptSecret(i.accountNumber) : null, i.accountNumber ? i.accountNumber.slice(-4) : null, i.achCompanyId ?? null, i.achCompanyName ?? null, i.nextCheckNumber ?? 1001]);
    } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A bank account with that code already exists'); throw e; }
    await this.audit.record({ entity: 'bank_account', entityId: id, action: 'create', after: { code: i.code, bankName: i.bankName, glAccountId: i.glAccountId }, companyId });
    return (await this.listBankAccounts(companyId)).find((b) => b.id === id);
  }

  // ---- supplier tax profiles -----------------------------------------------------------------------
  async getProfile(companyId: string, partyId: string) {
    const r = (await this.q('SELECT form_1099, box_1099, form_480, concept_480 FROM ap_supplier_profiles WHERE party_id = $1 AND company_id = $2', [partyId, companyId]))[0];
    return { partyId, form1099: r?.form_1099 ?? null, box1099: r?.box_1099 ?? null, form480: r?.form_480 ?? null, concept480: r?.concept_480 ?? null };
  }
  async setProfile(companyId: string, partyId: string, i: { form1099?: string | null; box1099?: string | null; form480?: string | null; concept480?: string | null }) {
    if (!(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [partyId, companyId])).length) throw new NotFoundException('Supplier not found');
    await this.pool.query(`INSERT INTO ap_supplier_profiles (party_id, company_id, form_1099, box_1099, form_480, concept_480) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (party_id) DO UPDATE SET form_1099 = EXCLUDED.form_1099, box_1099 = EXCLUDED.box_1099, form_480 = EXCLUDED.form_480, concept_480 = EXCLUDED.concept_480, updated_at = now()`, [partyId, companyId, i.form1099 ?? null, i.box1099 ?? null, i.form480 ?? null, i.concept480 ?? null]);
    await this.audit.record({ entity: 'ap_supplier_profile', entityId: partyId, action: 'update', after: i, companyId });
    return this.getProfile(companyId, partyId);
  }

  // ---- batches ------------------------------------------------------------------------------------------
  async list(companyId: string, status?: string) {
    return this.q(`SELECT b.id, b.number, b.method, b.status, b.pay_date, b.currency, b.total, b.memo, b.bank_account_id, ba.code AS bank_code, b.released_at, b.version,
                          (SELECT count(*)::int FROM ap_payments p WHERE p.batch_id = b.id) AS payments
                     FROM ap_payment_batches b JOIN bank_accounts ba ON ba.id = b.bank_account_id WHERE b.company_id = $1 AND b.deleted_at IS NULL AND ($2::text IS NULL OR b.status = $2) ORDER BY b.created_at DESC LIMIT 200`, [companyId, status ?? null]);
  }
  async get(companyId: string, id: string) {
    const b = (await this.q(`SELECT b.*, ba.code AS bank_code FROM ap_payment_batches b JOIN bank_accounts ba ON ba.id = b.bank_account_id WHERE b.id = $1 AND b.company_id = $2 AND b.deleted_at IS NULL`, [id, companyId]))[0];
    if (!b) throw new NotFoundException('Payment batch not found');
    const payments = await this.q(`SELECT p.id, p.supplier_id, s.legal_name AS supplier_name, p.amount, p.check_number, p.status, p.journal_id, p.supplier_bank_id, p.voided_at, p.void_reason FROM ap_payments p JOIN md_parties s ON s.id = p.supplier_id WHERE p.batch_id = $1 ORDER BY s.legal_name, p.created_at`, [id]);
    const items = await this.q(`SELECT i.payment_id, i.document_id, i.amount, d.supplier_ref, d.number, d.kind FROM ap_payment_items i JOIN ap_documents d ON d.id = i.document_id WHERE i.payment_id = ANY($1) ORDER BY d.supplier_ref`, [payments.map((p) => p.id)]);
    const { deleted_at: _d, ...rest } = b; void _d;
    return { ...rest, pay_date: day(b.pay_date), payments: payments.map((p) => ({ ...p, items: items.filter((i) => i.payment_id === p.id) })) };
  }

  /** Builds a draft batch from the open payables (optionally a chosen subset). One payment per supplier. */
  async create(companyId: string, userId: string, i: { bankAccountId: string; method: 'ach' | 'check' | 'wire' | 'other'; payDate: string; dueOnOrBefore?: string; supplierId?: string; documents?: { documentId: string; amount?: string }[]; memo?: string | null }) {
    const bank = (await this.q(`SELECT ${BANK_COLS} FROM bank_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND active`, [i.bankAccountId, companyId]))[0];
    if (!bank) throw new BadRequestException('Bank account not found');
    if (i.method === 'ach' && (!bank.routing_number || !bank.ach_company_id || !bank.ach_company_name)) throw new BadRequestException('The bank account needs a routing number and ACH company id/name to originate ACH payments');
    // candidates
    const reserved = await this.q(`SELECT DISTINCT it.document_id FROM ap_payment_items it JOIN ap_payments p ON p.id = it.payment_id JOIN ap_payment_batches b ON b.id = p.batch_id WHERE b.company_id = $1 AND b.status IN ('draft', 'pending_approval', 'approved') AND b.deleted_at IS NULL AND p.status = 'pending'`, [companyId]);
    const reservedIds = new Set(reserved.map((r) => r.document_id as string));
    const open = (await this.ap.list(companyId, { status: 'posted', supplierId: i.supplierId, openOnly: true })).filter((d) => (d.kind === 'invoice' || d.kind === 'debit_note' || d.kind === 'prepayment') && D(d.open_amount).gt(0));
    let chosen: { doc: (typeof open)[number]; amount: Decimal }[];
    if (i.documents?.length) {
      chosen = i.documents.map((x) => {
        const doc = open.find((d) => d.id === x.documentId);
        if (!doc) throw new BadRequestException(`Document ${x.documentId} is not an open payable`);
        const amount = x.amount ? D(x.amount) : D(doc.open_amount);
        if (!amount.gt(0) || amount.gt(doc.open_amount)) throw new BadRequestException(`${doc.supplier_ref}: the amount must be between 0 and ${doc.open_amount}`);
        return { doc, amount };
      });
    } else chosen = open.filter((d) => !i.dueOnOrBefore || d.due_date <= i.dueOnOrBefore).map((doc) => ({ doc, amount: D(doc.open_amount) }));
    const clash = chosen.find((c) => reservedIds.has(c.doc.id)); if (clash) throw new ConflictException(`${clash.doc.supplier_ref} is already in an unreleased payment batch`);
    const wrongCur = chosen.find((c) => String(c.doc.currency).trim() !== String(bank.currency).trim()); if (wrongCur) throw new BadRequestException(`${wrongCur.doc.supplier_ref} is in ${String(wrongCur.doc.currency).trim()}, the bank account is in ${String(bank.currency).trim()}`);
    if (!chosen.length) throw new BadRequestException('There is nothing to pay');
    // group by supplier
    const bySupplier = new Map<string, typeof chosen>();
    for (const c of chosen) bySupplier.set(c.doc.supplier_id, [...(bySupplier.get(c.doc.supplier_id) ?? []), c]);
    const banks = new Map<string, { id: string; routing: string }>();
    if (i.method === 'ach') {
      const missing: string[] = [];
      for (const [sid, list] of bySupplier) {
        const sb = (await this.q('SELECT id, routing_number FROM md_party_bank_accounts WHERE party_id = $1 AND company_id = $2 AND deleted_at IS NULL AND currency = $3 ORDER BY is_primary DESC, created_at LIMIT 1', [sid, companyId, bank.currency]))[0];
        if (!sb?.routing_number) missing.push(list[0]!.doc.supplier_name as string); else banks.set(sid, { id: sb.id, routing: sb.routing_number });
      }
      if (missing.length) throw new BadRequestException(`No bank account with a routing number on file for: ${missing.join(', ')}`);
    }
    const id = uuidv7(); const total = chosen.reduce((t, c) => t.plus(c.amount), new Decimal(0));
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('INSERT INTO ap_payment_batches (id, company_id, bank_account_id, method, pay_date, currency, total, memo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, bank.id, i.method, i.payDate, String(bank.currency).trim(), total.toFixed(), i.memo ?? null, userId]);
      for (const [sid, list] of bySupplier) {
        const pid = uuidv7();
        await c.query('INSERT INTO ap_payments (id, company_id, batch_id, supplier_id, supplier_bank_id, amount) VALUES ($1,$2,$3,$4,$5,$6)', [pid, companyId, id, sid, banks.get(sid)?.id ?? null, list.reduce((t, x) => t.plus(x.amount), new Decimal(0)).toFixed()]);
        for (const x of list) await c.query('INSERT INTO ap_payment_items (id, payment_id, document_id, amount) VALUES ($1,$2,$3,$4)', [uuidv7(), pid, x.doc.id, x.amount.toFixed()]);
      }
      await this.audit.record({ entity: BATCH_ENTITY, entityId: id, action: 'create', after: { method: i.method, total: total.toFixed(), payments: bySupplier.size }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.get(companyId, id);
  }

  async remove(companyId: string, id: string) {
    const r = await this.pool.query(`UPDATE ap_payment_batches SET deleted_at = now() WHERE id = $1 AND company_id = $2 AND status IN ('draft', 'rejected') AND deleted_at IS NULL`, [id, companyId]);
    if (!r.rowCount) throw new ConflictException('Only draft or rejected batches can be deleted');
    await this.audit.record({ entity: BATCH_ENTITY, entityId: id, action: 'delete', companyId });
    return { id, deleted: true };
  }
  async dropPayment(companyId: string, id: string, paymentId: string) {
    const b = await this.get(companyId, id);
    if (b.status !== 'draft' && b.status !== 'rejected') throw new ConflictException('Only draft or rejected batches can be edited');
    const p = b.payments.find((x: { id: string }) => x.id === paymentId); if (!p) throw new NotFoundException('Payment not found in the batch');
    if (b.payments.length === 1) throw new ConflictException('A batch needs at least one payment; delete the batch instead');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('DELETE FROM ap_payment_items WHERE payment_id = $1', [paymentId]); await c.query('DELETE FROM ap_payments WHERE id = $1', [paymentId]);
      await c.query(`UPDATE ap_payment_batches SET total = total - $2, status = 'draft', version = version + 1, updated_at = now() WHERE id = $1`, [id, p.amount]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.get(companyId, id);
  }

  async submit(companyId: string, user: AuthUser, id: string) {
    const b = await this.get(companyId, id);
    if (b.status !== 'draft' && b.status !== 'rejected') throw new ConflictException(`A ${String(b.status).replace('_', ' ')} batch cannot be submitted`);
    const amount = String(b.total);
    const policy = (await this.q(`SELECT 1 FROM wf_policies WHERE company_id = $1 AND entity_type = $2 AND active AND ($3::numeric >= COALESCE(min_amount, $3::numeric)) AND ($3::numeric <= COALESCE(max_amount, $3::numeric)) LIMIT 1`, [companyId, BATCH_ENTITY, amount]))[0];
    if (!policy) {
      await this.pool.query(`UPDATE ap_payment_batches SET status = 'approved', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: BATCH_ENTITY, entityId: id, action: 'submit', after: { approval: 'not required' }, companyId });
      return this.get(companyId, id);
    }
    await this.pool.query(`UPDATE ap_payment_batches SET status = 'pending_approval', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    try {
      const req = await this.approvals.submit(companyId, user, { entityType: BATCH_ENTITY, entityId: id, amount, summary: `Payment batch ${b.method} · ${b.payments.length} payments` });
      await this.pool.query('UPDATE ap_payment_batches SET approval_id = $2 WHERE id = $1', [id, req.id]);
    } catch (e) { await this.pool.query('UPDATE ap_payment_batches SET status = $2, version = version + 1 WHERE id = $1', [id, b.status]); throw e; }
    await this.audit.record({ entity: BATCH_ENTITY, entityId: id, action: 'submit', after: { approval: 'requested' }, companyId });
    return this.get(companyId, id);
  }

  private async ensureNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'AP_PAY', date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'AP_PAY', format: 'PAY-{YYYY}-{N:5}', reset: 'yearly', gapless: true }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'AP_PAY', date, c);
    }
  }

  /**
   * Releases an approved batch: re-checks the open amounts under lock, assigns check numbers, books one journal per payment
   * (Dr AP control / Cr bank) through the posting engine and marks the documents paid.
   */
  async release(companyId: string, user: AuthUser, id: string) {
    const b = await this.get(companyId, id);
    if (b.status !== 'approved') throw new ConflictException('Only approved batches can be released');
    const per = await this.periods.check(companyId, day(b.pay_date)!, 'gl'); if (!per.ok) throw new BadRequestException(per.reason);
    const settings = await this.ap.getSettings(companyId);
    if (!settings.controlAccountId) throw new BadRequestException('Configure the AP control account in AP settings first');
    const bank = (await this.q('SELECT gl_account_id, currency, account_last4 FROM bank_accounts WHERE id = $1', [b.bank_account_id]))[0];
    const c = await this.pool.connect(); let committed = false;
    try {
      await c.query('BEGIN');
      const locked = (await c.query(`SELECT status FROM ap_payment_batches WHERE id = $1 AND company_id = $2 FOR UPDATE`, [id, companyId])).rows[0];
      if (locked.status !== 'approved') throw new ConflictException('The batch is no longer approved');
      const docIds = b.payments.flatMap((p: { items: { document_id: string }[] }) => p.items.map((i) => i.document_id));
      const docs = (await c.query('SELECT id, kind, status, total, withholding_total, amount_applied, amount_paid, supplier_ref FROM ap_documents WHERE id = ANY($1) ORDER BY id FOR UPDATE', [docIds])).rows;
      const paidNow = new Map<string, Decimal>();
      for (const p of b.payments as { items: { document_id: string; amount: string }[] }[]) for (const it of p.items) paidNow.set(it.document_id, (paidNow.get(it.document_id) ?? new Decimal(0)).plus(it.amount));
      for (const [docId, amt] of paidNow) {
        const d = docs.find((x) => x.id === docId);
        if (!d || d.status !== 'posted') throw new ConflictException('A document in the batch is no longer posted');
        const open = D(d.total).minus(d.withholding_total).minus(d.kind === 'prepayment' ? 0 : d.amount_applied).minus(d.amount_paid);
        if (amt.gt(open)) throw new ConflictException(`${d.supplier_ref} now has only ${open.toFixed()} open; rebuild the batch`);
      }
      let nextCheck: number | null = null;
      if (b.method === 'check') { nextCheck = (await c.query('SELECT next_check_number FROM bank_accounts WHERE id = $1 FOR UPDATE', [b.bank_account_id])).rows[0].next_check_number; }
      const number = await this.ensureNumber(companyId, day(b.pay_date)!, c);
      let seq = 0;
      for (const p of b.payments as { id: string; supplier_name: string; amount: string; items: { document_id: string; amount: string }[] }[]) {
        const checkNo = nextCheck === null ? null : nextCheck + seq++;
        const memo = `Payment ${number}${checkNo ? ` check ${checkNo}` : ''} · ${p.supplier_name}`.slice(0, 200);
        const ev = await this.posting.emit(companyId, { eventType: 'ap.payment.issued', sourceModule: 'ap', sourceRef: p.id, date: day(b.pay_date)!, currency: String(bank.currency).trim(), payload: { paymentId: p.id, batchId: id, supplierId: undefined, amount: String(p.amount), _journal: { description: memo, lines: [{ accountId: settings.controlAccountId, debit: D(p.amount).toFixed(), description: memo }, { accountId: bank.gl_account_id, credit: D(p.amount).toFixed(), description: memo }] } } });
        if (ev.status !== 'posted') throw new BadRequestException(`The accounting entry for ${p.supplier_name} could not be posted: ${ev.error ?? ev.status}`);
        await c.query(`UPDATE ap_payments SET status = 'issued', check_number = $2, journal_id = $3 WHERE id = $1`, [p.id, checkNo, ev.journal_id]);
        for (const it of p.items) await c.query('UPDATE ap_documents SET amount_paid = amount_paid + $2, version = version + 1, updated_at = now() WHERE id = $1', [it.document_id, it.amount]);
      }
      if (nextCheck !== null) await c.query('UPDATE bank_accounts SET next_check_number = $2 WHERE id = $1', [b.bank_account_id, nextCheck + seq]);
      await c.query(`UPDATE ap_payment_batches SET status = 'released', number = $2, released_at = now(), released_by = $3, version = version + 1, updated_at = now() WHERE id = $1`, [id, number, user.id]);
      await this.audit.record({ entity: BATCH_ENTITY, entityId: id, action: 'release', after: { number, total: String(b.total), payments: b.payments.length }, companyId }, c);
      await c.query('COMMIT'); committed = true;
    } catch (e) { if (!committed) await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.get(companyId, id);
  }

  /** Voids an issued payment (lost or stopped check, wire recalled): reverses the entry and reopens the documents. */
  async voidPayment(companyId: string, user: AuthUser, paymentId: string, i: { date?: string; reason: string }) {
    const p = (await this.q(`SELECT p.id, p.status, p.journal_id, p.batch_id, b.method, b.ach_file_at, b.pay_date FROM ap_payments p JOIN ap_payment_batches b ON b.id = p.batch_id WHERE p.id = $1 AND p.company_id = $2`, [paymentId, companyId]))[0];
    if (!p) throw new NotFoundException('Payment not found');
    if (p.status !== 'issued') throw new ConflictException('Only issued payments can be voided');
    if (p.method === 'ach' && p.ach_file_at) throw new ConflictException('The ACH file was already generated; record a return instead of voiding');
    const date = i.date ?? new Date().toISOString().slice(0, 10);
    if (date < day(p.pay_date)!) throw new BadRequestException('The void date cannot precede the payment date');
    await this.journals.reverse(companyId, user.id, p.journal_id, { date, description: `Void payment · ${i.reason}`.slice(0, 200) });
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const items = (await c.query('SELECT document_id, amount FROM ap_payment_items WHERE payment_id = $1', [paymentId])).rows;
      for (const it of items) await c.query('UPDATE ap_documents SET amount_paid = GREATEST(amount_paid - $2, 0), version = version + 1, updated_at = now() WHERE id = $1', [it.document_id, it.amount]);
      await c.query(`UPDATE ap_payments SET status = 'void', voided_at = now(), void_reason = $2 WHERE id = $1`, [paymentId, i.reason]);
      await this.audit.record({ entity: 'ap_payment', entityId: paymentId, action: 'void', after: { reason: i.reason, date }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.get(companyId, p.batch_id);
  }

  // ---- files: ACH, checks, positive pay ------------------------------------------------------------------------
  async achFile(companyId: string, id: string) {
    const b = await this.get(companyId, id);
    if (b.method !== 'ach') throw new BadRequestException('Not an ACH batch');
    if (b.status !== 'released') throw new ConflictException('Release the batch before generating the ACH file');
    const bank = (await this.q('SELECT routing_number, ach_company_id, ach_company_name, bank_name FROM bank_accounts WHERE id = $1', [b.bank_account_id]))[0];
    const company = (await this.q('SELECT name FROM org_companies WHERE id = $1', [companyId]))[0];
    const entries = [];
    for (const p of b.payments as { id: string; status: string; supplier_id: string; supplier_name: string; supplier_bank_id: string; amount: string }[]) {
      if (p.status !== 'issued') continue;
      const sb = (await this.q('SELECT routing_number, account_enc FROM md_party_bank_accounts WHERE id = $1', [p.supplier_bank_id]))[0];
      entries.push({ transactionCode: '22' as const, rdfiRouting: sb.routing_number as string, accountNumber: decryptSecret(sb.account_enc as string), amountCents: D(p.amount).times(100).toNumber(), individualId: p.id.slice(-15), individualName: p.supplier_name });
    }
    if (!entries.length) throw new ConflictException('The batch has no issued payments');
    let out;
    try {
      out = buildNacha({ immediateDestination: bank.routing_number, immediateOrigin: bank.ach_company_id, destinationName: bank.bank_name, originName: bank.ach_company_name ?? company.name, createdAt: new Date(), referenceCode: b.number ?? '',
        batches: [{ companyName: bank.ach_company_name ?? company.name, companyId: bank.ach_company_id, secCode: 'CCD', entryDescription: 'VENDOR PMT', effectiveDate: day(b.pay_date)!, odfiRouting: bank.routing_number, entries }] });
    } catch (e) { throw new BadRequestException((e as Error).message); }
    await this.pool.query('UPDATE ap_payment_batches SET ach_file_at = now() WHERE id = $1', [id]);
    await this.audit.record({ entity: BATCH_ENTITY, entityId: id, action: 'ach_file', after: { entries: out.entryCount, total: out.totalCredit / 100 }, companyId });
    return { filename: `${b.number ?? id}.ach`, ...out };
  }

  async checks(companyId: string, id: string) {
    const b = await this.get(companyId, id);
    if (b.method !== 'check') throw new BadRequestException('Not a check batch');
    if (b.status !== 'released') throw new ConflictException('Release the batch before printing checks');
    const bank = (await this.q('SELECT bank_name, account_last4 FROM bank_accounts WHERE id = $1', [b.bank_account_id]))[0];
    return (b.payments as { id: string; status: string; check_number: number; supplier_name: string; amount: string; items: { supplier_ref: string; amount: string }[] }[]).map((p) => ({
      paymentId: p.id, checkNumber: p.check_number, status: p.status, date: day(b.pay_date), payee: p.supplier_name, amount: D(p.amount).toFixed(2), amountInWords: amountInWords(String(p.amount)), bank: bank.bank_name, accountLast4: bank.account_last4,
      memo: p.items.map((i) => i.supplier_ref).join(', ').slice(0, 80), stub: p.items.map((i) => ({ reference: i.supplier_ref, amount: D(i.amount).toFixed(2) })),
    }));
  }

  async positivePay(companyId: string, id: string) {
    const b = await this.get(companyId, id);
    if (b.method !== 'check') throw new BadRequestException('Positive pay applies to check batches');
    if (b.status !== 'released') throw new ConflictException('Release the batch first');
    const bank = (await this.q('SELECT account_enc FROM bank_accounts WHERE id = $1', [b.bank_account_id]))[0];
    if (!bank.account_enc) throw new BadRequestException('The bank account has no account number on file');
    const acct = decryptSecret(bank.account_enc as string);
    const rows = (b.payments as { check_number: number; status: string; supplier_name: string; amount: string }[]).filter((p) => p.check_number).map((p) => ({ accountNumber: acct, checkNumber: p.check_number, issueDate: day(b.pay_date)!, amount: String(p.amount), payee: p.supplier_name, voided: p.status === 'void' }));
    await this.audit.record({ entity: BATCH_ENTITY, entityId: id, action: 'positive_pay_file', after: { checks: rows.length }, companyId });
    return { filename: `${b.number ?? id}-positive-pay.csv`, text: positivePayCsv(rows), checks: rows.length };
  }

  // ---- year-end information returns (1099 and Puerto Rico 480.6) ------------------------------------------------------------
  private async paid(companyId: string, year: number) {
    return this.q(`SELECT p.supplier_id, s.legal_name, s.tax_id_type, s.tax_id_last4, s.tax_id_enc, pr.form_1099, pr.box_1099, pr.form_480, pr.concept_480, i.amount, d.total AS doc_total, d.withholding_total AS doc_wh, b.pay_date
        FROM ap_payment_items i JOIN ap_payments p ON p.id = i.payment_id JOIN ap_payment_batches b ON b.id = p.batch_id JOIN ap_documents d ON d.id = i.document_id
        JOIN md_parties s ON s.id = p.supplier_id LEFT JOIN ap_supplier_profiles pr ON pr.party_id = p.supplier_id
       WHERE p.company_id = $1 AND p.status = 'issued' AND d.kind <> 'prepayment' AND b.pay_date BETWEEN $2 AND $3 ORDER BY s.legal_name`, [companyId, `${year}-01-01`, `${year}-12-31`]);
  }
  /** Form 1099 candidates: suppliers flagged for 1099 with payments in the calendar year at or above the threshold. */
  async form1099(companyId: string, userId: string, year: number, o: { threshold?: string; reveal?: boolean }) {
    const rows = (await this.paid(companyId, year)).filter((r) => r.form_1099);
    const by = new Map<string, { supplierId: string; name: string; form: string; box: string | null; taxIdType: string | null; last4: string | null; enc: string | null; paid: Decimal }>();
    for (const r of rows) { const k = r.supplier_id as string; const cur = by.get(k) ?? { supplierId: k, name: r.legal_name, form: r.form_1099, box: r.box_1099, taxIdType: r.tax_id_type, last4: r.tax_id_last4, enc: r.tax_id_enc, paid: new Decimal(0) }; cur.paid = cur.paid.plus(r.amount); by.set(k, cur); }
    const threshold = o.threshold ?? threshold1099(year);
    const out = [...by.values()].filter((x) => x.paid.gte(threshold)).map((x) => ({ supplierId: x.supplierId, name: x.name, form: x.form, box: x.box, taxIdType: x.taxIdType, taxId: o.reveal && x.enc ? decryptSecret(x.enc) : x.last4 ? `***-**-${x.last4}` : null, missingTaxId: !x.enc, amountPaid: x.paid.toFixed(2) }));
    if (o.reveal) await this.audit.record({ entity: 'ap_tax_form', entityId: companyId, action: 'reveal_tax_ids', after: { form: '1099', year, suppliers: out.length }, companyId });
    return { year, threshold, rows: out, total: out.reduce((t, r) => t.plus(r.amountPaid), new Decimal(0)).toFixed(2), missingTaxIds: out.filter((r) => r.missingTaxId).length, requestedBy: userId };
  }
  /** Puerto Rico informative returns: 480.6A (income subject to withholding) and 480.6B (not subject). */
  async form480(companyId: string, userId: string, year: number, o: { threshold?: string; reveal?: boolean }) {
    const rows = (await this.paid(companyId, year)).filter((r) => r.form_480);
    const by = new Map<string, { supplierId: string; name: string; form: string; concept: string | null; last4: string | null; enc: string | null; paid: Decimal; gross: Decimal; withheld: Decimal }>();
    for (const r of rows) {
      const s = withheldShare({ supplierId: r.supplier_id, amount: String(r.amount), docTotal: String(r.doc_total), docWithholding: String(r.doc_wh), payDate: day(r.pay_date)! });
      const k = r.supplier_id as string; const cur = by.get(k) ?? { supplierId: k, name: r.legal_name, form: r.form_480, concept: r.concept_480, last4: r.tax_id_last4, enc: r.tax_id_enc, paid: new Decimal(0), gross: new Decimal(0), withheld: new Decimal(0) };
      cur.paid = cur.paid.plus(s.paid); cur.gross = cur.gross.plus(s.gross); cur.withheld = cur.withheld.plus(s.withheld); by.set(k, cur);
    }
    const threshold = o.threshold ?? '500';
    const out = [...by.values()].filter((x) => x.form === '480.6A' || x.gross.gte(threshold)).map((x) => ({ supplierId: x.supplierId, name: x.name, form: x.form, concept: x.concept, taxId: o.reveal && x.enc ? decryptSecret(x.enc) : x.last4 ? `***-**-${x.last4}` : null, missingTaxId: !x.enc, grossAmount: x.gross.toFixed(2), amountPaid: x.paid.toFixed(2), withheld: x.withheld.toFixed(2) }));
    if (o.reveal) await this.audit.record({ entity: 'ap_tax_form', entityId: companyId, action: 'reveal_tax_ids', after: { form: '480.6', year, suppliers: out.length }, companyId });
    return { year, threshold, rows: out, totalGross: out.reduce((t, r) => t.plus(r.grossAmount), new Decimal(0)).toFixed(2), totalWithheld: out.reduce((t, r) => t.plus(r.withheld), new Decimal(0)).toFixed(2), requestedBy: userId };
  }
}
