import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { PostingService } from '../gl/posting.service';
import type { AuthUser } from '../iam/iam.service';
import { InvGlService } from '../inv/inv-gl.service';
import { InvService } from '../inv/inv.service';
import { TermsService } from '../masterdata/terms.service';
import { NumberingService } from '../platform/numbering.service';
import { SalesPricingService } from '../sales/pricing.service';
import { cashVariance, expectedCash, journalBalanced, type Payment, saleJournal, saleTotals, settle } from './pos-rules';

export const POS_SALE = 'pos_sale';
export const POS_SHIFT = 'pos_shift';
export interface PosLineIn { productId: string; qty: string; unitPrice?: string; discountPct?: string }
export interface PosSaleInput { clientId: string; registerId: string; soldAt?: string; customerId?: string | null; lines: PosLineIn[]; payments: Payment[]; expectedTotal?: string }
const SETTING_COLS = { cashAccountId: 'cash_account_id', cardAccountId: 'card_account_id', revenueAccountId: 'revenue_account_id', taxAccountId: 'tax_account_id', overShortAccountId: 'over_short_account_id' } as const;
const EXPECT: Record<keyof typeof SETTING_COLS, string> = { cashAccountId: 'asset', cardAccountId: 'asset', revenueAccountId: 'revenue', taxAccountId: 'liability', overShortAccountId: 'expense' };
const dayOf = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const SALE_COLS = `s.id, s.number, s.client_id, s.register_id, r.code AS register_code, s.shift_id, s.sold_at, s.sale_date, s.customer_id, s.subtotal, s.tax, s.total, s.change_due, s.status, s.offline, s.late, s.warnings, s.void_reason, s.gl_posted, s.created_at`;

/** Point of sale: shifts and cash drawers, walk-in sales that issue stock and post revenue, offline sync and shift close. */
@Injectable()
export class PosService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly inv: InvService, private readonly invGl: InvGlService,
    private readonly posting: PostingService, private readonly terms: TermsService, private readonly pricing: SalesPricingService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }
  private async number(companyId: string, docType: string, format: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, docType, date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType, format, reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, docType, date, c);
    }
  }

  // ---- settings and registers --------------------------------------------------------------
  async getSettings(companyId: string) {
    const r = (await this.q('SELECT * FROM pos_settings WHERE company_id = $1', [companyId]))[0];
    const out: Record<string, string | null> = { taxRate: r ? new Decimal(r.tax_rate).toFixed() : '0' };
    for (const [k, col] of Object.entries(SETTING_COLS)) out[k] = r?.[col] ?? null;
    return out as { taxRate: string } & Record<keyof typeof SETTING_COLS, string | null>;
  }
  async setSettings(companyId: string, i: Partial<Record<keyof typeof SETTING_COLS, string | null>> & { taxRate?: string }) {
    const cur = await this.getSettings(companyId); const next = { ...cur, ...i };
    for (const k of Object.keys(SETTING_COLS) as (keyof typeof SETTING_COLS)[]) {
      const id = next[k]; if (!id) continue;
      const a = (await this.q('SELECT type, is_postable, status FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
      if (!a || !a.is_postable || a.status !== 'active') throw new BadRequestException(`${k}: the account must be an active, postable account`);
      if (a.type !== EXPECT[k]) throw new BadRequestException(`${k}: expected a ${EXPECT[k]} account, got ${a.type}`);
    }
    if (new Decimal(next.taxRate).gt(0) && !next.taxAccountId) throw new BadRequestException('Choose the sales tax payable account for a non-zero tax rate');
    await this.pool.query(`INSERT INTO pos_settings (company_id, cash_account_id, card_account_id, revenue_account_id, tax_account_id, over_short_account_id, tax_rate) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (company_id) DO UPDATE SET cash_account_id = EXCLUDED.cash_account_id, card_account_id = EXCLUDED.card_account_id, revenue_account_id = EXCLUDED.revenue_account_id, tax_account_id = EXCLUDED.tax_account_id, over_short_account_id = EXCLUDED.over_short_account_id, tax_rate = EXCLUDED.tax_rate, updated_at = now()`,
      [companyId, next.cashAccountId, next.cardAccountId, next.revenueAccountId, next.taxAccountId, next.overShortAccountId, next.taxRate]);
    await this.audit.record({ entity: 'pos_settings', entityId: companyId, action: 'update', before: cur, after: next, companyId });
    return next;
  }
  listRegisters(companyId: string) {
    return this.q(`SELECT r.id, r.code, r.name, r.warehouse_id, w.name AS warehouse_name, r.location_id, r.active,
      (SELECT s.id FROM pos_shifts s WHERE s.register_id = r.id AND s.status = 'open') AS open_shift_id FROM pos_registers r JOIN inv_warehouses w ON w.id = r.warehouse_id WHERE r.company_id = $1 ORDER BY r.code`, [companyId]);
  }
  async createRegister(companyId: string, user: AuthUser, i: { code: string; name: string; warehouseId: string; locationId?: string | null }) {
    const w = (await this.q('SELECT id FROM inv_warehouses WHERE id = $1 AND company_id = $2', [i.warehouseId, companyId]))[0];
    if (!w) throw new BadRequestException('Warehouse not found');
    if (i.locationId && !(await this.q('SELECT 1 FROM inv_locations WHERE id = $1 AND warehouse_id = $2', [i.locationId, i.warehouseId]))[0]) throw new BadRequestException('The location does not belong to the warehouse');
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO pos_registers (id, company_id, code, name, warehouse_id, location_id) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, i.code.toUpperCase(), i.name, i.warehouseId, i.locationId ?? null]); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A register with that code already exists'); throw e; }
    await this.audit.record({ entity: 'pos_register', entityId: id, action: 'create', after: i, companyId, actor: this.who(user) });
    return (await this.listRegisters(companyId)).find((r) => r.id === id);
  }
  async updateRegister(companyId: string, user: AuthUser, id: string, i: { name?: string; active?: boolean }) {
    const r = (await this.q('SELECT id FROM pos_registers WHERE id = $1 AND company_id = $2', [id, companyId]))[0];
    if (!r) throw new NotFoundException('Register not found');
    if (i.active === false && (await this.q(`SELECT 1 FROM pos_shifts WHERE register_id = $1 AND status = 'open'`, [id]))[0]) throw new ConflictException('Close the open shift before deactivating the register');
    await this.pool.query('UPDATE pos_registers SET name = COALESCE($2, name), active = COALESCE($3, active) WHERE id = $1', [id, i.name ?? null, i.active ?? null]);
    await this.audit.record({ entity: 'pos_register', entityId: id, action: 'update', after: i, companyId, actor: this.who(user) });
    return (await this.listRegisters(companyId)).find((x) => x.id === id);
  }
  private async register(companyId: string, id: string, c?: PoolClient) {
    const r = (await (c ?? this.pool).query('SELECT id, code, warehouse_id, location_id, active FROM pos_registers WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!r) throw new NotFoundException('Register not found');
    return r as { id: string; code: string; warehouse_id: string; location_id: string | null; active: boolean };
  }

  // ---- shifts --------------------------------------------------------------------------
  async openShift(companyId: string, user: AuthUser, i: { registerId: string; openingCash: string }) {
    const reg = await this.register(companyId, i.registerId);
    if (!reg.active) throw new BadRequestException('The register is inactive');
    const id = uuidv7();
    await this.tx(async (c) => {
      const number = await this.number(companyId, 'POS_SHIFT', 'SH-{YYYY}-{N:6}', new Date().toISOString().slice(0, 10), c);
      try { await c.query('INSERT INTO pos_shifts (id, company_id, register_id, number, opened_by, opening_cash) VALUES ($1,$2,$3,$4,$5,$6)', [id, companyId, i.registerId, number, user.id, i.openingCash]); }
      catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('The register already has an open shift'); throw e; }
      await this.audit.record({ entity: POS_SHIFT, entityId: id, action: 'open', after: { register: reg.code, openingCash: i.openingCash }, companyId, actor: this.who(user) }, c);
    });
    return this.getShift(companyId, id);
  }
  listShifts(companyId: string, f: { registerId?: string; status?: string }) {
    return this.q(`SELECT s.id, s.number, s.status, s.register_id, r.code AS register_code, s.opened_at, s.closed_at, s.opening_cash, s.counted_cash, s.expected_cash, s.variance, u.email AS opened_by_email
      FROM pos_shifts s JOIN pos_registers r ON r.id = s.register_id JOIN iam_users u ON u.id = s.opened_by
      WHERE s.company_id = $1 AND ($2::uuid IS NULL OR s.register_id = $2) AND ($3::text IS NULL OR s.status = $3) ORDER BY s.opened_at DESC LIMIT 300`, [companyId, f.registerId ?? null, f.status ?? null]);
  }
  async getShift(companyId: string, id: string) {
    const s = (await this.q(`SELECT s.id, s.number, s.status, s.register_id, r.code AS register_code, r.name AS register_name, s.opened_at, s.closed_at, s.opening_cash, s.counted_cash, s.expected_cash, s.variance, s.close_notes, u.email AS opened_by_email
      FROM pos_shifts s JOIN pos_registers r ON r.id = s.register_id JOIN iam_users u ON u.id = s.opened_by WHERE s.id = $1 AND s.company_id = $2`, [id, companyId]))[0];
    if (!s) throw new NotFoundException('Shift not found');
    const t = (await this.q(`SELECT
        count(*) FILTER (WHERE s.status = 'completed')::int AS sales, count(*) FILTER (WHERE s.status = 'voided')::int AS voided,
        COALESCE(sum(s.total) FILTER (WHERE s.status = 'completed'), 0) AS total, COALESCE(sum(s.tax) FILTER (WHERE s.status = 'completed'), 0) AS tax,
        COALESCE(sum(s.total) FILTER (WHERE s.status = 'voided'), 0) AS voided_total
      FROM pos_sales s WHERE s.shift_id = $1`, [id]))[0];
    const pay = await this.q(`SELECT p.method, COALESCE(sum(p.amount), 0) AS amount FROM pos_payments p JOIN pos_sales s ON s.id = p.sale_id WHERE s.shift_id = $1 AND s.status = 'completed' GROUP BY p.method`, [id]);
    const change = (await this.q(`SELECT COALESCE(sum(change_due), 0) AS c FROM pos_sales WHERE shift_id = $1 AND status = 'completed'`, [id]))[0].c;
    const mv = (await this.q(`SELECT COALESCE(sum(amount) FILTER (WHERE kind = 'in'), 0) AS pay_in, COALESCE(sum(amount) FILTER (WHERE kind = 'out'), 0) AS pay_out FROM pos_cash_movements WHERE shift_id = $1`, [id]))[0];
    const byMethod = Object.fromEntries(pay.map((p) => [p.method, new Decimal(p.amount).toFixed(2)]));
    const netCash = new Decimal(byMethod.cash ?? 0).minus(change).toFixed(2);
    const expected = expectedCash({ opening: s.opening_cash, netCashSales: netCash, payIn: mv.pay_in, payOut: mv.pay_out });
    const movements = await this.q('SELECT m.id, m.kind, m.amount, m.reason, m.created_at, u.email FROM pos_cash_movements m JOIN iam_users u ON u.id = m.created_by WHERE m.shift_id = $1 ORDER BY m.created_at', [id]);
    return { ...s, summary: { sales: t.sales, voided: t.voided, total: new Decimal(t.total).toFixed(2), tax: new Decimal(t.tax).toFixed(2), voidedTotal: new Decimal(t.voided_total).toFixed(2), byMethod, netCash, payIn: new Decimal(mv.pay_in).toFixed(2), payOut: new Decimal(mv.pay_out).toFixed(2), expectedCash: s.status === 'closed' ? new Decimal(s.expected_cash).toFixed(2) : expected }, movements };
  }
  async currentShift(companyId: string, registerId: string) {
    await this.register(companyId, registerId);
    const s = (await this.q(`SELECT id FROM pos_shifts WHERE register_id = $1 AND status = 'open'`, [registerId]))[0];
    return s ? this.getShift(companyId, s.id) : null;
  }
  async cashMovement(companyId: string, user: AuthUser, shiftId: string, i: { kind: 'in' | 'out'; amount: string; reason: string }) {
    const s = (await this.q('SELECT status FROM pos_shifts WHERE id = $1 AND company_id = $2', [shiftId, companyId]))[0];
    if (!s) throw new NotFoundException('Shift not found');
    if (s.status !== 'open') throw new ConflictException('The shift is closed');
    await this.pool.query('INSERT INTO pos_cash_movements (id, company_id, shift_id, kind, amount, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uuidv7(), companyId, shiftId, i.kind, i.amount, i.reason, user.id]);
    await this.audit.record({ entity: POS_SHIFT, entityId: shiftId, action: `cash_${i.kind}`, after: i, companyId, actor: this.who(user) });
    return this.getShift(companyId, shiftId);
  }
  /** Closing counts the drawer: expected cash comes from the sales, the difference is booked to the cash over/short account. */
  async closeShift(companyId: string, user: AuthUser, shiftId: string, i: { countedCash: string; notes?: string | null }) {
    await this.tx(async (c) => {
      const s = (await c.query('SELECT id, status FROM pos_shifts WHERE id = $1 AND company_id = $2 FOR UPDATE', [shiftId, companyId])).rows[0];
      if (!s) throw new NotFoundException('Shift not found');
      if (s.status !== 'open') throw new ConflictException('The shift is already closed');
      const cur = await this.getShift(companyId, shiftId);
      const expected = cur.summary.expectedCash; const variance = cashVariance(i.countedCash, expected);
      await c.query(`UPDATE pos_shifts SET status = 'closed', closed_by = $2, closed_at = now(), counted_cash = $3, expected_cash = $4, variance = $5, close_notes = $6 WHERE id = $1`, [shiftId, user.id, i.countedCash, expected, variance, i.notes ?? null]);
      await this.audit.record({ entity: POS_SHIFT, entityId: shiftId, action: 'close', after: { counted: i.countedCash, expected, variance }, companyId, actor: this.who(user) }, c);
    });
    await this.postVariance(companyId, shiftId);
    return this.getShift(companyId, shiftId);
  }

  // ---- catalog for the terminal (cached offline) ----------------------------------------------
  async catalog(companyId: string, registerId: string) {
    const reg = await this.register(companyId, registerId);
    const rows = await this.q(`SELECT p.id, p.sku, p.name, p.type, COALESCE((SELECT sum(sl.qty) FROM inv_stock_levels sl JOIN inv_locations l ON l.id = sl.location_id WHERE sl.product_id = p.id AND l.warehouse_id = $2), 0) AS on_hand
      FROM md_products p WHERE p.company_id = $1 AND p.deleted_at IS NULL AND p.status = 'active' AND p.is_sellable ORDER BY p.sku LIMIT 2000`, [companyId, reg.warehouse_id]);
    const settings = await this.getSettings(companyId); const sales = await this.pricing.getSettings(companyId);
    const out = [];
    for (const p of rows) {
      let price: string | null = null;
      try { price = String((await this.terms.resolvePrice(companyId, { productId: p.id, qty: '1', kind: 'sales' })).price); } catch { price = null; }
      if (price !== null) out.push({ id: p.id, sku: p.sku, name: p.name, type: p.type, price, onHand: p.type === 'goods' ? new Decimal(p.on_hand).toFixed() : null });
    }
    return { register: { id: reg.id, code: reg.code }, taxRate: settings.taxRate, maxDiscountPct: sales.maxDiscountPct, generatedAt: new Date().toISOString(), products: out };
  }

  // ---- sales ---------------------------------------------------------------------------
  private async findSale(companyId: string, clientId: string) { return (await this.q('SELECT id FROM pos_sales WHERE company_id = $1 AND client_id = $2', [companyId, clientId]))[0] as { id: string } | undefined; }

  /** Rings up a sale. `offline` sales were rung up while disconnected: the terminal's prices are honoured and they are placed in the shift that was open at that moment. */
  async createSale(companyId: string, user: AuthUser, i: PosSaleInput, o: { offline?: boolean } = {}) {
    const existing = await this.findSale(companyId, i.clientId);
    if (existing) return { ...(await this.getSale(companyId, existing.id)), duplicate: true };
    const offline = !!o.offline;
    const id = uuidv7();
    const soldAt = offline && i.soldAt ? new Date(i.soldAt) : new Date();
    if (Number.isNaN(soldAt.getTime()) || soldAt.getTime() > Date.now() + 5 * 60_000) throw new BadRequestException('Invalid sale time');
    if (!i.lines.length) throw new BadRequestException('Add at least one line');
    try {
      await this.tx(async (c) => {
        const reg = await this.register(companyId, i.registerId, c);
        if (!reg.active) throw new BadRequestException('The register is inactive');
        let late = false;
        let shift = offline ? (await c.query('SELECT id, status FROM pos_shifts WHERE register_id = $1 AND opened_at <= $2 AND (closed_at IS NULL OR closed_at >= $2) ORDER BY opened_at DESC LIMIT 1 FOR SHARE', [reg.id, soldAt])).rows[0] : null;
        if (!shift || shift.status !== 'open') {
          const open = (await c.query(`SELECT id, status FROM pos_shifts WHERE register_id = $1 AND status = 'open' FOR SHARE`, [reg.id])).rows[0];
          if (!open) throw new ConflictException('Open a shift on the register before selling');
          late = offline && !!shift; shift = open;
        }
        const settings = await this.getSettings(companyId); const salesSettings = await this.pricing.getSettings(companyId);
        const canOverride = user.permissions.has('pos.price.override');
        const warnings: string[] = [];
        const prepared: { productId: string; sku: string; description: string; goods: boolean; qty: string; unitPrice: string; list: string | null; discountPct: string }[] = [];
        for (const l of i.lines) {
          const p = (await c.query('SELECT id, sku, name, type, is_sellable, status FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [l.productId, companyId])).rows[0];
          if (!p || p.status !== 'active' || !p.is_sellable) throw new BadRequestException('A product on the sale is not available for sale');
          let list: string | null = null;
          try { list = String((await this.terms.resolvePrice(companyId, { productId: p.id, qty: l.qty, kind: 'sales', date: soldAt.toISOString().slice(0, 10) })).price); } catch { list = null; }
          let unit = l.unitPrice ?? list;
          if (unit === null || unit === undefined) throw new BadRequestException(`${p.sku} has no price`);
          if (l.unitPrice !== undefined && (list === null || !new Decimal(l.unitPrice).eq(list))) {
            if (offline) warnings.push(`${p.sku}: sold at ${new Decimal(l.unitPrice).toFixed()} while the list price is ${list ?? 'none'}`);
            else if (!canOverride) throw new ForbiddenException(`Changing the price of ${p.sku} requires the pos.price.override permission`);
          }
          unit = new Decimal(unit).toFixed();
          const disc = l.discountPct ?? '0';
          if (new Decimal(disc).gt(salesSettings.maxDiscountPct) && !offline && !canOverride) throw new ForbiddenException(`A discount over ${new Decimal(salesSettings.maxDiscountPct).toFixed()}% requires the pos.price.override permission`);
          prepared.push({ productId: p.id, sku: p.sku, description: p.name, goods: p.type === 'goods', qty: l.qty, unitPrice: unit, list, discountPct: disc });
        }
        const totals = saleTotals(prepared.map((p) => ({ qty: p.qty, unitPrice: p.unitPrice, discountPct: p.discountPct })), settings.taxRate);
        if (i.expectedTotal !== undefined && !new Decimal(i.expectedTotal).eq(totals.total)) throw new BadRequestException(`The terminal total ${i.expectedTotal} differs from the server total ${totals.total}`);
        const st = settle(totals.total, i.payments);
        if (!st.ok) throw new BadRequestException(st.error);
        const date = soldAt.toISOString().slice(0, 10);
        const number = await this.number(companyId, 'POS_SALE', 'POS-{YYYY}-{N:6}', date, c);
        if (i.customerId && !(await c.query('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2', [i.customerId, companyId])).rows[0]) throw new BadRequestException('Customer not found');
        await c.query(`INSERT INTO pos_sales (id, company_id, number, client_id, register_id, shift_id, sold_at, sale_date, customer_id, subtotal, tax, total, change_due, offline, late, warnings, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [id, companyId, number, i.clientId, reg.id, shift.id, soldAt, date, i.customerId ?? null, totals.subtotal, totals.tax, totals.total, st.change, offline, late, JSON.stringify(warnings), user.id]);
        const location = reg.location_id ?? (await c.query(`SELECT id FROM inv_locations WHERE warehouse_id = $1 AND company_id = $2 AND deleted_at IS NULL AND status = 'active' AND is_storable ORDER BY (code = 'MAIN') DESC, code LIMIT 1`, [reg.warehouse_id, companyId])).rows[0]?.id;
        const goods = prepared.filter((p) => p.goods);
        if (goods.length && !location) throw new BadRequestException('The register has no stock location');
        const moves = goods.length ? await this.inv.postMoveIn(c, companyId, user, { movementType: 'ISSUE', date, memo: `POS ${number}`, sourceType: POS_SALE, sourceId: id, lines: goods.map((p) => ({ productId: p.productId, locationId: location!, qty: p.qty })) }) : { moveIds: [] as string[] };
        let n = 0, k = 0;
        for (const [idx, p] of prepared.entries()) {
          const moveId = p.goods ? moves.moveIds[k++]! : null;
          const cost = moveId ? (await c.query(`SELECT value FROM inv_cost_entries WHERE move_id = $1 AND kind = 'issue' LIMIT 1`, [moveId])).rows[0] : null;
          const unitCost = cost ? new Decimal(cost.value).abs().div(p.qty).toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN).toFixed() : null;
          await c.query('INSERT INTO pos_sale_lines (id, sale_id, company_id, line_no, product_id, description, qty, unit_price, list_price, discount_pct, amount, location_id, move_id, unit_cost) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
            [uuidv7(), id, companyId, ++n, p.productId, p.description, p.qty, p.unitPrice, p.list, p.discountPct, totals.amounts[idx], p.goods ? location : null, moveId, unitCost]);
        }
        for (const p of i.payments) await c.query('INSERT INTO pos_payments (id, sale_id, company_id, method, amount) VALUES ($1,$2,$3,$4,$5)', [uuidv7(), id, companyId, p.method, p.amount]);
        await this.audit.record({ entity: POS_SALE, entityId: id, action: 'sale', after: { number, total: totals.total, offline, late }, companyId, actor: this.who(user) }, c);
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') { const dup = await this.findSale(companyId, i.clientId); if (dup) return { ...(await this.getSale(companyId, dup.id)), duplicate: true }; }
      throw e;
    }
    await this.invGl.autoPost(companyId);
    await this.postSaleGl(companyId, id);
    return { ...(await this.getSale(companyId, id)), duplicate: false };
  }

  /** Uploads sales rung up offline. Each one is independent and idempotent by its client id: the result says which synced, which were already known and which were rejected (and why). */
  async sync(companyId: string, user: AuthUser, sales: PosSaleInput[]) {
    const results: { clientId: string; status: 'synced' | 'duplicate' | 'rejected'; saleId?: string; number?: string; error?: string }[] = [];
    for (const s of [...sales].sort((a, b) => String(a.soldAt ?? '').localeCompare(String(b.soldAt ?? '')))) {
      try {
        const r = await this.createSale(companyId, user, s, { offline: true });
        results.push({ clientId: s.clientId, status: r.duplicate ? 'duplicate' : 'synced', saleId: r.id, number: r.number });
      } catch (e) {
        const resp = (e as { getResponse?: () => { message?: string | string[] } }).getResponse?.();
        results.push({ clientId: s.clientId, status: 'rejected', error: [resp?.message ?? (e as Error).message].flat().join('; ').slice(0, 300) });
      }
    }
    return { synced: results.filter((r) => r.status === 'synced').length, duplicates: results.filter((r) => r.status === 'duplicate').length, rejected: results.filter((r) => r.status === 'rejected').length, results };
  }

  listSales(companyId: string, f: { shiftId?: string; registerId?: string; status?: string }) {
    return this.q(`SELECT ${SALE_COLS} FROM pos_sales s JOIN pos_registers r ON r.id = s.register_id WHERE s.company_id = $1 AND ($2::uuid IS NULL OR s.shift_id = $2) AND ($3::uuid IS NULL OR s.register_id = $3) AND ($4::text IS NULL OR s.status = $4) ORDER BY s.sold_at DESC LIMIT 500`, [companyId, f.shiftId ?? null, f.registerId ?? null, f.status ?? null]);
  }
  async getSale(companyId: string, id: string) {
    const s = (await this.q(`SELECT ${SALE_COLS} FROM pos_sales s JOIN pos_registers r ON r.id = s.register_id WHERE s.id = $1 AND s.company_id = $2`, [id, companyId]))[0];
    if (!s) throw new NotFoundException('Sale not found');
    const lines = await this.q('SELECT l.id, l.line_no, p.sku, l.description, l.qty, l.unit_price, l.list_price, l.discount_pct, l.amount, l.unit_cost FROM pos_sale_lines l JOIN md_products p ON p.id = l.product_id WHERE l.sale_id = $1 ORDER BY l.line_no', [id]);
    const payments = await this.q('SELECT method, amount FROM pos_payments WHERE sale_id = $1 ORDER BY method', [id]);
    return { ...s, lines, payments };
  }

  async voidSale(companyId: string, user: AuthUser, id: string, reason: string) {
    await this.tx(async (c) => {
      const s = (await c.query(`SELECT s.id, s.number, s.status, s.sale_date, sh.status AS shift_status FROM pos_sales s JOIN pos_shifts sh ON sh.id = s.shift_id WHERE s.id = $1 AND s.company_id = $2 FOR UPDATE OF s`, [id, companyId])).rows[0];
      if (!s) throw new NotFoundException('Sale not found');
      if (s.status !== 'completed') throw new ConflictException('The sale is already voided');
      if (s.shift_status !== 'open') throw new ConflictException('Only sales of an open shift can be voided; use a customer return afterwards');
      const lines = (await c.query('SELECT product_id, qty, location_id, unit_cost FROM pos_sale_lines WHERE sale_id = $1 AND move_id IS NOT NULL ORDER BY line_no', [id])).rows;
      if (lines.length) await this.inv.postMoveIn(c, companyId, user, { movementType: 'CUSTOMER_RETURN', date: new Date().toISOString().slice(0, 10), memo: `Void ${s.number}`, sourceType: POS_SALE, sourceId: id,
        lines: lines.map((l) => ({ productId: l.product_id, locationId: l.location_id, qty: String(l.qty), unitCost: l.unit_cost })) });
      await c.query(`UPDATE pos_sales SET status = 'voided', void_reason = $2, voided_at = now(), voided_by = $3 WHERE id = $1`, [id, reason, user.id]);
      await this.audit.record({ entity: POS_SALE, entityId: id, action: 'void', after: { number: s.number, reason }, companyId, actor: this.who(user) }, c);
    });
    await this.invGl.autoPost(companyId);
    await this.postSaleGl(companyId, id);
    return this.getSale(companyId, id);
  }

  // ---- ledger ---------------------------------------------------------------------------
  private async accounts(companyId: string) {
    const s = await this.getSettings(companyId);
    return s.cashAccountId && s.cardAccountId && s.revenueAccountId && (!new Decimal(s.taxRate).gt(0) || s.taxAccountId) ? { cash: s.cashAccountId, card: s.cardAccountId, revenue: s.revenueAccountId, tax: s.taxAccountId } : null;
  }
  /** Posts the sale's journal (or the reversal of a voided one) once the accounts are configured. Never fails the sale: pending sales are retried by `postPending`. */
  private async postSaleGl(companyId: string, saleId: string): Promise<boolean> {
    try {
      const a = await this.accounts(companyId); if (!a) return false;
      const s = (await this.q('SELECT id, number, sale_date, subtotal, tax, change_due, status, gl_posted, gl_void_posted FROM pos_sales WHERE id = $1 AND company_id = $2', [saleId, companyId]))[0];
      if (!s) return false;
      const payments = (await this.q('SELECT method, amount FROM pos_payments WHERE sale_id = $1', [saleId])).map((p) => ({ method: p.method as Payment['method'], amount: new Decimal(p.amount).toFixed(2) }));
      const sale = { subtotal: new Decimal(s.subtotal).toFixed(2), tax: new Decimal(s.tax).toFixed(2), payments, change: new Decimal(s.change_due).toFixed(2) };
      const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
      const emit = async (type: string, reverse: boolean) => {
        const lines = saleJournal(sale, a, `POS ${s.number}${reverse ? ' · void' : ''}`, reverse);
        if (!journalBalanced(lines)) return false;
        const ev = await this.posting.emit(companyId, { eventType: type, sourceModule: 'pos', sourceRef: saleId, date: dayOf(s.sale_date), currency: base.trim(), payload: { saleId, _journal: { description: `POS sale ${s.number}${reverse ? ' (void)' : ''}`, lines } } });
        return ev.status === 'posted';
      };
      if (!s.gl_posted && s.status === 'completed' && await emit('pos.sale', false)) await this.pool.query('UPDATE pos_sales SET gl_posted = true WHERE id = $1', [saleId]);
      if (s.status === 'voided' && s.gl_posted && !s.gl_void_posted && await emit('pos.sale_void', true)) await this.pool.query('UPDATE pos_sales SET gl_void_posted = true WHERE id = $1', [saleId]);
      return true;
    } catch { return false; }
  }
  private async postVariance(companyId: string, shiftId: string) {
    try {
      const s = (await this.q(`SELECT s.number, s.variance, s.closed_at FROM pos_shifts s WHERE s.id = $1 AND s.status = 'closed'`, [shiftId]))[0];
      if (!s || new Decimal(s.variance).isZero()) return;
      const st = await this.getSettings(companyId);
      if (!st.cashAccountId || !st.overShortAccountId) return;
      const v = new Decimal(s.variance); const abs = v.abs().toFixed(2); const memo = `Cash ${v.gt(0) ? 'over' : 'short'} · ${s.number}`;
      const lines = v.gt(0) ? [{ accountId: st.cashAccountId, debit: abs, description: memo }, { accountId: st.overShortAccountId, credit: abs, description: memo }] : [{ accountId: st.overShortAccountId, debit: abs, description: memo }, { accountId: st.cashAccountId, credit: abs, description: memo }];
      const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
      await this.posting.emit(companyId, { eventType: 'pos.shift_variance', sourceModule: 'pos', sourceRef: shiftId, date: dayOf(s.closed_at), currency: base.trim(), payload: { shiftId, _journal: { description: memo, lines } } });
    } catch { /* retried by postPending */ }
  }
  /** Posts every sale, void and cash difference that is still waiting (accounts were not configured yet, or a period was closed). */
  async postPending(companyId: string) {
    const ids = await this.q(`SELECT id FROM pos_sales WHERE company_id = $1 AND ((status = 'completed' AND NOT gl_posted) OR (status = 'voided' AND gl_posted AND NOT gl_void_posted)) ORDER BY sold_at LIMIT 500`, [companyId]);
    let posted = 0;
    for (const r of ids) if (await this.postSaleGl(companyId, r.id)) posted++;
    const shifts = await this.q(`SELECT id FROM pos_shifts s WHERE company_id = $1 AND status = 'closed' AND variance <> 0 AND NOT EXISTS (SELECT 1 FROM gl_events g WHERE g.company_id = s.company_id AND g.event_type = 'pos.shift_variance' AND g.source_ref = s.id::text AND g.status = 'posted')`, [companyId]);
    for (const s of shifts) await this.postVariance(companyId, s.id);
    return { pendingSales: ids.length, posted, pendingShifts: shifts.length, configured: !!(await this.accounts(companyId)) };
  }
}
