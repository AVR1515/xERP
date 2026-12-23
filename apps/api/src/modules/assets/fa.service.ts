import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { PostingService } from '../gl/posting.service';
import type { LineIn } from '../gl/journal-rules';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { addMonthsFirst, canDispose, disposalResult, firstOfMonth, lastOfMonth, monthlyDepreciation, monthsBetween, schedule, type Method } from './fa-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);
const ASSET_COLS = `a.id, a.number, a.name, a.status, a.class_id, k.code AS class, a.acquisition_date::text AS acquisition_date, a.in_service_date::text AS in_service_date, a.cost::text AS cost, a.serial_no, a.location, a.cost_center_id, a.disposed_on::text AS disposed_on, a.proceeds::text AS proceeds, a.version`;
interface ClassIn { code: string; name: string; assetAccountId: string; accumAccountId: string; expenseAccountId: string; gainLossAccountId: string; method?: Method; lifeMonths: number; salvagePct?: string; dbFactor?: string }

@Injectable()
export class FaService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly posting: PostingService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'FA_ASSET', today(), c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'FA_ASSET', format: 'FA-{N:4}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'FA_ASSET', today(), c);
    }
  }
  private tr(c: PoolClient | undefined, companyId: string, assetId: string, type: string, date: string, amount: string | null, detail: object, user?: AuthUser, journalId?: string | null) {
    return this.q('INSERT INTO fa_transactions (company_id, asset_id, type, tx_date, amount, detail, journal_id, actor_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [companyId, assetId, type, date, amount, JSON.stringify(detail), journalId ?? null, user?.id ?? null], c);
  }
  private async accounts(companyId: string, ids: string[]) {
    const r = await this.q('SELECT id FROM gl_accounts WHERE company_id = $1 AND id = ANY($2) AND is_postable', [companyId, ids]);
    if (r.length !== new Set(ids).size) throw new BadRequestException('Unknown or non-postable GL account');
  }
  private async post(companyId: string, eventType: string, ref: string, date: string, description: string, lines: LineIn[]) {
    const ev = await this.posting.emit(companyId, { eventType, sourceModule: 'fa', sourceRef: ref, date, payload: { _journal: { description, lines } } });
    if (ev.status !== 'posted' || !ev.journal_id) throw new ConflictException(`The journal could not be posted: ${ev.error ?? ev.status}`);
    return ev.journal_id as string;
  }

  // ---- books and classes -----------------------------------------------------------------------------------------------
  async books(companyId: string): Promise<Row[]> {
    if (!(await this.q('SELECT 1 FROM fa_books WHERE company_id = $1 LIMIT 1', [companyId]))[0]) await this.q(`INSERT INTO fa_books (id, company_id, code, name, is_primary) VALUES ($1,$2,'CORP','Corporate (GL)',true) ON CONFLICT DO NOTHING`, [uuidv7(), companyId]);
    return this.q('SELECT id, code, name, is_primary FROM fa_books WHERE company_id = $1 ORDER BY is_primary DESC, code', [companyId]);
  }
  async addBook(companyId: string, user: AuthUser, i: { code: string; name: string }) {
    await this.books(companyId); const id = uuidv7();
    try { await this.q('INSERT INTO fa_books (id, company_id, code, name) VALUES ($1,$2,$3,$4)', [id, companyId, i.code, i.name]); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('Book code already exists'); throw e; }
    await this.audit.record({ entity: 'fa_book', entityId: id, action: 'create', after: i, companyId, actor: who(user) });
    return (await this.books(companyId)).find((b) => b.id === id)!;
  }
  classes(companyId: string) { return this.q('SELECT id, code, name, asset_account_id, accum_account_id, expense_account_id, gain_loss_account_id, method, life_months, salvage_pct::text AS salvage_pct, db_factor::text AS db_factor, active FROM fa_classes WHERE company_id = $1 ORDER BY code', [companyId]); }
  async addClass(companyId: string, user: AuthUser, i: ClassIn) {
    await this.accounts(companyId, [i.assetAccountId, i.accumAccountId, i.expenseAccountId, i.gainLossAccountId]); const id = uuidv7();
    try { await this.q('INSERT INTO fa_classes (id, company_id, code, name, asset_account_id, accum_account_id, expense_account_id, gain_loss_account_id, method, life_months, salvage_pct, db_factor) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [id, companyId, i.code, i.name, i.assetAccountId, i.accumAccountId, i.expenseAccountId, i.gainLossAccountId, i.method ?? 'straight_line', i.lifeMonths, i.salvagePct ?? '0', i.dbFactor ?? '2']); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('Class code already exists'); throw e; }
    await this.audit.record({ entity: 'fa_class', entityId: id, action: 'create', after: { code: i.code }, companyId, actor: who(user) });
    return (await this.classes(companyId)).find((c) => c.id === id)!;
  }

  // ---- assets ------------------------------------------------------------------------------------------------------------------
  async list(companyId: string, status?: string): Promise<Row[]> {
    const rows = await this.q(`SELECT ${ASSET_COLS} FROM fa_assets a JOIN fa_classes k ON k.id = a.class_id WHERE a.company_id = $1 AND ($2::text IS NULL OR a.status = $2) ORDER BY a.number DESC LIMIT 1000`, [companyId, status ?? null]);
    const dep = await this.q(`SELECT d.asset_id, COALESCE(sum(d.amount), 0)::text AS acc FROM fa_depreciation d JOIN fa_books b ON b.id = d.book_id AND b.is_primary WHERE d.company_id = $1 GROUP BY d.asset_id`, [companyId]);
    const cost = await this.q(`SELECT ab.asset_id, ab.cost::text AS cost FROM fa_asset_books ab JOIN fa_books b ON b.id = ab.book_id AND b.is_primary JOIN fa_assets a ON a.id = ab.asset_id WHERE a.company_id = $1`, [companyId]);
    return rows.map((a): Row => { const acc = (dep.find((d) => d.asset_id === a.id)?.acc as string) ?? '0'; const c = (cost.find((x) => x.asset_id === a.id)?.cost as string) ?? (a.cost as string); return { ...a, bookCost: c, accumulated: D(acc).toFixed(2), nbv: D(c).minus(acc).toFixed(2) }; });
  }
  async get(companyId: string, id: string): Promise<Row> {
    const a = (await this.q(`SELECT ${ASSET_COLS} FROM fa_assets a JOIN fa_classes k ON k.id = a.class_id WHERE a.id = $1 AND a.company_id = $2`, [id, companyId]))[0]; if (!a) throw new NotFoundException('Asset not found');
    const books = await this.q(`SELECT ab.id, ab.book_id, b.code AS book, b.is_primary, ab.method, ab.life_months, ab.db_factor::text AS db_factor, ab.cost::text AS cost, ab.salvage_value::text AS salvage_value, ab.start_period::text AS start_period,
        COALESCE((SELECT sum(amount) FROM fa_depreciation d WHERE d.asset_id = ab.asset_id AND d.book_id = ab.book_id), 0)::text AS accumulated, (SELECT count(*) FROM fa_depreciation d WHERE d.asset_id = ab.asset_id AND d.book_id = ab.book_id)::int AS periods
      FROM fa_asset_books ab JOIN fa_books b ON b.id = ab.book_id WHERE ab.asset_id = $1 ORDER BY b.is_primary DESC, b.code`, [id]);
    const out = books.map((b): Row => ({ ...b, accumulated: D(b.accumulated as string).toFixed(2), nbv: D(b.cost as string).minus(b.accumulated as string).toFixed(2),
      schedule: a.status === 'in_service' ? schedule({ method: b.method as Method, cost: b.cost as string, salvage: b.salvage_value as string, lifeMonths: b.life_months as number, dbFactor: b.db_factor as string }, b.start_period as string, b.periods as number, b.accumulated as string) : [] }));
    const transactions = await this.q('SELECT seq::text AS seq, type, tx_date::text AS tx_date, amount::text AS amount, detail, journal_id FROM fa_transactions WHERE asset_id = $1 ORDER BY seq', [id]);
    return { ...a, books: out, transactions };
  }
  async create(companyId: string, user: AuthUser, i: { name: string; classId: string; acquisitionDate: string; cost: string; serialNo?: string | null; location?: string | null; costCenterId?: string | null }) {
    if (!(await this.q('SELECT 1 FROM fa_classes WHERE id = $1 AND company_id = $2 AND active', [i.classId, companyId]))[0]) throw new BadRequestException('Unknown asset class');
    if (i.costCenterId && !(await this.q('SELECT 1 FROM gl_cost_centers WHERE id = $1 AND company_id = $2', [i.costCenterId, companyId]))[0]) throw new BadRequestException('Unknown cost center');
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, c);
      await this.q('INSERT INTO fa_assets (id, company_id, number, name, class_id, acquisition_date, cost, serial_no, location, cost_center_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, no, i.name, i.classId, i.acquisitionDate, i.cost, i.serialNo ?? null, i.location ?? null, i.costCenterId ?? null, user.id], c);
      await this.tr(c, companyId, id, 'acquired', i.acquisitionDate, i.cost, { number: no }, user);
      await this.audit.record({ entity: 'fa_asset', entityId: id, action: 'create', after: { number: no, cost: i.cost }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  /** Capitalization is booked by AP/journals; placing in service only starts depreciation in each book. */
  async inService(companyId: string, user: AuthUser, id: string, i: { inServiceDate: string; books?: { bookId: string; method?: Method; lifeMonths?: number; salvageValue?: string }[] }) {
    const a = await this.get(companyId, id); if (a.status !== 'draft') throw new ConflictException('The asset is already in service or disposed');
    if (i.inServiceDate < (a.acquisition_date as string)) throw new BadRequestException('The in-service date cannot precede the acquisition date');
    const k = (await this.q('SELECT method, life_months, salvage_pct::text AS salvage_pct, db_factor::text AS db_factor FROM fa_classes WHERE id = $1', [a.class_id]))[0]!; const books = await this.books(companyId);
    for (const o of i.books ?? []) if (!books.some((b) => b.id === o.bookId)) throw new BadRequestException('Unknown depreciation book');
    await this.tx(async (c) => {
      for (const b of books) {
        const o = i.books?.find((x) => x.bookId === b.id); const salvage = o?.salvageValue ?? D(a.cost as string).times(k.salvage_pct as string).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2);
        if (D(salvage).gt(a.cost as string)) throw new BadRequestException('Salvage value exceeds the cost');
        await this.q('INSERT INTO fa_asset_books (id, asset_id, book_id, method, life_months, db_factor, cost, salvage_value, start_period) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [uuidv7(), id, b.id, o?.method ?? k.method, o?.lifeMonths ?? k.life_months, k.db_factor, a.cost, salvage, firstOfMonth(i.inServiceDate)], c);
      }
      await this.q(`UPDATE fa_assets SET status = 'in_service', in_service_date = $2, version = version + 1 WHERE id = $1`, [id, i.inServiceDate], c);
      await this.tr(c, companyId, id, 'in_service', i.inServiceDate, null, { books: books.length }, user);
      await this.audit.record({ entity: 'fa_asset', entityId: id, action: 'in_service', after: { inServiceDate: i.inServiceDate }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }

  // ---- depreciation ----------------------------------------------------------------------------------------------------------------
  /** Depreciates every pending month up to `period` (YYYY-MM) in all books; the primary book posts one journal per month. */
  async runDepreciation(companyId: string, user: AuthUser, period: string) {
    const upTo = `${period}-01`; await this.books(companyId);
    const abs = await this.q(`SELECT ab.id, ab.asset_id, ab.book_id, b.is_primary, ab.method, ab.life_months, ab.db_factor::text AS db_factor, ab.cost::text AS cost, ab.salvage_value::text AS salvage, ab.start_period::text AS start_period, a.class_id, a.cost_center_id, a.number,
        (SELECT count(*) FROM fa_depreciation d WHERE d.asset_id = ab.asset_id AND d.book_id = ab.book_id)::int AS done, COALESCE((SELECT sum(amount) FROM fa_depreciation d WHERE d.asset_id = ab.asset_id AND d.book_id = ab.book_id), 0)::text AS acc
      FROM fa_asset_books ab JOIN fa_assets a ON a.id = ab.asset_id JOIN fa_books b ON b.id = ab.book_id WHERE a.company_id = $1 AND a.status = 'in_service' ORDER BY a.number`, [companyId]);
    interface P { ab: Row; period: string; amount: string; accumulated: string }
    const pending: P[] = [];
    for (const ab of abs) {
      let acc = D(ab.acc as string); let idx = ab.done as number;
      for (;;) {
        const p = addMonthsFirst(ab.start_period as string, idx); if (p > upTo || idx >= (ab.life_months as number)) break;
        const amount = monthlyDepreciation({ method: ab.method as Method, cost: ab.cost as string, salvage: ab.salvage as string, lifeMonths: ab.life_months as number, index: idx, accumulated: acc.toFixed(2), dbFactor: ab.db_factor as string });
        if (D(amount).lte(0)) break; acc = acc.plus(amount); pending.push({ ab, period: p, amount, accumulated: acc.toFixed(2) }); idx++;
      }
    }
    if (!pending.length) throw new ConflictException(`There is nothing to depreciate up to ${period}`);
    const runId = uuidv7(); await this.q('INSERT INTO fa_runs (id, company_id, period, created_by) VALUES ($1,$2,$3,$4)', [runId, companyId, upTo, user.id]);
    const cls = new Map((await this.q('SELECT id, expense_account_id, accum_account_id FROM fa_classes WHERE company_id = $1', [companyId])).map((r) => [r.id as string, r]));
    const periods = [...new Set(pending.map((p) => p.period))].sort(); let total = D(0); const journals: { period: string; journalId: string | null; amount: string }[] = [];
    for (const per of periods) {
      const rows = pending.filter((p) => p.period === per); const prim = rows.filter((r) => r.ab.is_primary);
      let jid: string | null = null; const agg = new Map<string, { cls: string; cc: string | null; amt: Decimal }>();
      for (const r of prim) { const key = `${r.ab.class_id as string}|${(r.ab.cost_center_id as string) ?? ''}`; const e = agg.get(key) ?? { cls: r.ab.class_id as string, cc: (r.ab.cost_center_id as string) ?? null, amt: D(0) }; e.amt = e.amt.plus(r.amount); agg.set(key, e); }
      const lines: LineIn[] = []; for (const e of agg.values()) { const k = cls.get(e.cls)!; lines.push({ accountId: k.expense_account_id as string, debit: e.amt.toFixed(2), costCenterId: e.cc, description: 'Depreciation expense' }, { accountId: k.accum_account_id as string, credit: e.amt.toFixed(2), description: 'Accumulated depreciation' }); }
      if (lines.length) jid = await this.post(companyId, 'fa.depreciation.posted', `${runId}:${per}`, lastOfMonth(per), `Depreciation ${per.slice(0, 7)}`, lines);
      await this.tx(async (c) => { for (const r of rows) await this.q('INSERT INTO fa_depreciation (id, company_id, asset_id, book_id, period, amount, accumulated, run_id, journal_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [uuidv7(), companyId, r.ab.asset_id, r.ab.book_id, per, r.amount, r.accumulated, runId, r.ab.is_primary ? jid : null], c); });
      const sum = prim.reduce((a, r) => a.plus(r.amount), D(0)); total = total.plus(sum); journals.push({ period: per.slice(0, 7), journalId: jid, amount: sum.toFixed(2) });
    }
    await this.audit.record({ entity: 'fa_run', entityId: runId, action: 'run', after: { period, entries: pending.length, total: total.toFixed(2) }, companyId, actor: who(user) });
    return { runId, entries: pending.length, total: total.toFixed(2), journals };
  }
  runs(companyId: string) { return this.q(`SELECT r.id, r.period::text AS period, r.created_at, count(d.id)::int AS entries, COALESCE(sum(d.amount) FILTER (WHERE d.journal_id IS NOT NULL), 0)::text AS posted FROM fa_runs r LEFT JOIN fa_depreciation d ON d.run_id = r.id WHERE r.company_id = $1 GROUP BY r.id ORDER BY r.created_at DESC LIMIT 100`, [companyId]); }

  // ---- lifecycle ---------------------------------------------------------------------------------------------------------------------
  async transfer(companyId: string, user: AuthUser, id: string, i: { date: string; costCenterId?: string | null; location?: string | null }) {
    const a = await this.get(companyId, id); if (a.status === 'disposed') throw new ConflictException('A disposed asset cannot be transferred');
    if (i.costCenterId && !(await this.q('SELECT 1 FROM gl_cost_centers WHERE id = $1 AND company_id = $2', [i.costCenterId, companyId]))[0]) throw new BadRequestException('Unknown cost center');
    await this.tx(async (c) => {
      await this.q('UPDATE fa_assets SET cost_center_id = CASE WHEN $2 THEN $3::uuid ELSE cost_center_id END, location = CASE WHEN $4 THEN $5 ELSE location END, version = version + 1 WHERE id = $1', [id, i.costCenterId !== undefined, i.costCenterId ?? null, i.location !== undefined, i.location ?? null], c);
      await this.tr(c, companyId, id, 'transfer', i.date, null, { fromCostCenter: a.cost_center_id, toCostCenter: i.costCenterId, fromLocation: a.location, toLocation: i.location }, user);
      await this.audit.record({ entity: 'fa_asset', entityId: id, action: 'transfer', after: i, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  /** Revaluation of the primary (GL) book: the cost changes by the difference against a surplus account; depreciation continues over the remaining life. */
  async revalue(companyId: string, user: AuthUser, id: string, i: { date: string; newCost: string; surplusAccountId: string }) {
    const a = await this.get(companyId, id); if (a.status !== 'in_service') throw new ConflictException('Only an asset in service can be revalued');
    await this.accounts(companyId, [i.surplusAccountId]);
    const p = (a.books as Row[]).find((b) => b.is_primary)!; const delta = D(i.newCost).minus(p.cost as string);
    if (delta.isZero()) throw new BadRequestException('The new cost equals the current cost');
    if (D(i.newCost).lt(D(p.salvage_value as string).plus(p.accumulated as string))) throw new BadRequestException('The new cost cannot fall below accumulated depreciation plus salvage');
    const k = (await this.q('SELECT asset_account_id FROM fa_classes WHERE id = $1', [a.class_id]))[0]!; const amt = delta.abs().toFixed(2); const up = delta.gt(0);
    const jid = await this.post(companyId, 'fa.revaluation.posted', `${id}:${i.date}:${i.newCost}`, i.date, `Revaluation ${a.number as string}`, [{ accountId: k.asset_account_id as string, ...(up ? { debit: amt } : { credit: amt }), description: 'Revaluation' }, { accountId: i.surplusAccountId, ...(up ? { credit: amt } : { debit: amt }), description: 'Revaluation surplus' }]);
    await this.tx(async (c) => {
      await this.q('UPDATE fa_asset_books SET cost = $2 WHERE id = $1', [p.id, i.newCost], c);
      await this.tr(c, companyId, id, 'revaluation', i.date, delta.toFixed(2), { from: p.cost, to: i.newCost }, user, jid);
      await this.audit.record({ entity: 'fa_asset', entityId: id, action: 'revalue', after: { from: p.cost, to: i.newCost, journalId: jid }, companyId, actor: who(user) }, c);
    });
    return this.get(companyId, id);
  }
  async dispose(companyId: string, user: AuthUser, id: string, i: { date: string; proceeds?: string; proceedsAccountId?: string }) {
    const a = await this.get(companyId, id); if (!canDispose(a.status as string)) throw new ConflictException('Only an asset in service can be disposed');
    if (i.date < (a.in_service_date as string)) throw new BadRequestException('The disposal date cannot precede the in-service date');
    const proceeds = D(i.proceeds ?? 0); if (proceeds.gt(0) && !i.proceedsAccountId) throw new BadRequestException('Give the account that receives the proceeds');
    const dm = firstOfMonth(i.date);
    for (const b of a.books as Row[]) {
      const expected = Math.min(b.life_months as number, monthsBetween(b.start_period as string, dm)); const full = D(b.accumulated as string).gte(D(b.cost as string).minus(b.salvage_value as string));
      if (!full && (b.periods as number) < expected) throw new ConflictException(`Run depreciation through ${addMonthsFirst(dm, -1).slice(0, 7)} before disposing (${b.book as string} book)`);
      if ((b.periods as number) > expected) throw new ConflictException('Depreciation was already taken beyond the disposal month');
    }
    const p = (a.books as Row[]).find((b) => b.is_primary)!; const k = (await this.q('SELECT asset_account_id, accum_account_id, gain_loss_account_id FROM fa_classes WHERE id = $1', [a.class_id]))[0]!;
    if (i.proceedsAccountId) await this.accounts(companyId, [i.proceedsAccountId]);
    const res = disposalResult(p.cost as string, p.accumulated as string, proceeds.toFixed(2)); const gain = D(res.gain);
    const lines: LineIn[] = [];
    if (D(p.accumulated as string).gt(0)) lines.push({ accountId: k.accum_account_id as string, debit: D(p.accumulated as string).toFixed(2), description: 'Remove accumulated depreciation' });
    if (proceeds.gt(0)) lines.push({ accountId: i.proceedsAccountId!, debit: proceeds.toFixed(2), description: 'Disposal proceeds' });
    if (gain.lt(0)) lines.push({ accountId: k.gain_loss_account_id as string, debit: gain.abs().toFixed(2), description: 'Loss on disposal' });
    lines.push({ accountId: k.asset_account_id as string, credit: D(p.cost as string).toFixed(2), description: 'Remove asset cost' });
    if (gain.gt(0)) lines.push({ accountId: k.gain_loss_account_id as string, credit: gain.toFixed(2), description: 'Gain on disposal' });
    const jid = await this.post(companyId, 'fa.disposal.posted', id, i.date, `Disposal ${a.number as string}`, lines);
    await this.tx(async (c) => {
      await this.q(`UPDATE fa_assets SET status = 'disposed', disposed_on = $2, proceeds = $3, disposal_journal_id = $4, version = version + 1 WHERE id = $1`, [id, i.date, proceeds.toFixed(2), jid], c);
      await this.tr(c, companyId, id, 'disposal', i.date, proceeds.toFixed(2), { nbv: res.nbv, gain: res.gain }, user, jid);
      await this.audit.record({ entity: 'fa_asset', entityId: id, action: 'dispose', after: { ...res, journalId: jid }, companyId, actor: who(user) }, c);
    });
    return { ...(await this.get(companyId, id)), nbvAtDisposal: res.nbv, gain: res.gain };
  }
  async summary(companyId: string) {
    const rows = await this.list(companyId, 'in_service'); const by = new Map<string, { cost: Decimal; acc: Decimal; n: number }>();
    for (const r of rows) { const e = by.get(r.class as string) ?? { cost: D(0), acc: D(0), n: 0 }; e.cost = e.cost.plus(r.bookCost as string); e.acc = e.acc.plus(r.accumulated as string); e.n++; by.set(r.class as string, e); }
    const byClass = [...by.entries()].map(([cls, e]) => ({ class: cls, assets: e.n, cost: e.cost.toFixed(2), accumulated: e.acc.toFixed(2), nbv: e.cost.minus(e.acc).toFixed(2) }));
    const t = byClass.reduce((a, c) => ({ cost: a.cost.plus(c.cost), acc: a.acc.plus(c.accumulated) }), { cost: D(0), acc: D(0) });
    return { assets: rows.length, cost: t.cost.toFixed(2), accumulated: t.acc.toFixed(2), nbv: t.cost.minus(t.acc).toFixed(2), byClass };
  }
}
