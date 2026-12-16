import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { allocateProportional, fifoConsume, issueValue, r2, splitLanded, type Method } from './valuation-rules';

const D = (v: unknown) => new Decimal(String(v ?? 0));

export interface CostInput { moveId: string; productId: string; qty: string; date: string; unitCost?: string | null; kind: 'receipt' | 'issue' | 'adjust_in' | 'adjust_out'; userId: string | null }

@Injectable()
export class ValuationService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }

  private async config(c: PoolClient | Pool, companyId: string, productId: string): Promise<{ method: Method; standard: string | null }> {
    const r = (await c.query('SELECT method, standard_cost FROM inv_product_valuation WHERE product_id = $1 AND company_id = $2', [productId, companyId])).rows[0];
    return r ? { method: r.method, standard: r.standard_cost === null ? null : D(r.standard_cost).toFixed() } : { method: 'avg', standard: null };
  }
  /** Locks (creating if needed) the product's valuation position. */
  private async lockPosition(c: PoolClient, companyId: string, productId: string) {
    await c.query('INSERT INTO inv_valuation_positions (product_id, company_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [productId, companyId]);
    return (await c.query('SELECT qty, value, last_cost FROM inv_valuation_positions WHERE product_id = $1 AND company_id = $2 FOR UPDATE', [productId, companyId])).rows[0] as { qty: string; value: string; last_cost: string | null };
  }
  private async entry(c: PoolClient, companyId: string, e: { productId: string; moveId?: string | null; kind: string; date: string; qty?: string; unitCost?: string | null; value: string; variance?: string; refType?: string; refId?: string; memo?: string | null; userId: string | null }) {
    await c.query(`INSERT INTO inv_cost_entries (id, company_id, product_id, move_id, kind, entry_date, qty, unit_cost, value, variance, reference_type, reference_id, memo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [uuidv7(), companyId, e.productId, e.moveId ?? null, e.kind, e.date, e.qty ?? '0', e.unitCost ?? null, e.value, e.variance ?? '0', e.refType ?? null, e.refId ?? null, e.memo ?? null, e.userId]);
  }

  /** Costs one stock movement inside the caller's transaction (transfers are never costed: they do not change company-wide quantity or value). */
  async costMove(c: PoolClient, companyId: string, i: CostInput) {
    const cfg = await this.config(c, companyId, i.productId);
    const pos = await this.lockPosition(c, companyId, i.productId);
    const q = new Decimal(i.qty);
    if (q.gt(0)) {
      let unit = i.unitCost ?? null;
      if (cfg.method === 'standard') unit = unit ?? cfg.standard;
      else if (unit === null) unit = D(pos.qty).gt(0) && cfg.method === 'avg' ? D(pos.value).div(pos.qty).toDecimalPlaces(6).toFixed() : pos.last_cost;
      const actual = r2(q.mul(unit ?? 0));
      const value = cfg.method === 'standard' ? r2(q.mul(cfg.standard ?? 0)) : actual;
      const variance = cfg.method === 'standard' ? actual.minus(value) : new Decimal(0);
      await c.query('INSERT INTO inv_cost_layers (id, company_id, product_id, move_id, received_date, qty_in, qty_remaining, value_remaining) VALUES ($1,$2,$3,$4,$5,$6,$6,$7)', [uuidv7(), companyId, i.productId, i.moveId, i.date, q.toFixed(), value.toFixed(2)]);
      await c.query('UPDATE inv_valuation_positions SET qty = qty + $3, value = value + $4, last_cost = $5, updated_at = now() WHERE product_id = $1 AND company_id = $2', [i.productId, companyId, q.toFixed(), value.toFixed(2), unit ?? pos.last_cost]);
      await this.entry(c, companyId, { productId: i.productId, moveId: i.moveId, kind: i.kind, date: i.date, qty: q.toFixed(), unitCost: cfg.method === 'standard' ? cfg.standard : unit, value: value.toFixed(2), variance: variance.toFixed(2), userId: i.userId });
      return;
    }
    const out = q.neg();
    if (D(pos.qty).lt(out)) throw new ConflictException(`Insufficient valued stock: ${D(pos.qty).toFixed()} on hand company-wide, ${out.toFixed()} requested`);
    const layers = (await c.query('SELECT id, qty_remaining, value_remaining FROM inv_cost_layers WHERE company_id = $1 AND product_id = $2 AND qty_remaining > 0 ORDER BY received_date, created_at, id FOR UPDATE', [companyId, i.productId])).rows;
    const used = fifoConsume(layers.map((l) => ({ id: l.id, remaining: D(l.qty_remaining).toFixed(), value: D(l.value_remaining).toFixed(2) })), out.toFixed());
    if (!D(used.shortfall).isZero()) throw new ConflictException('Cost layers are inconsistent with the quantity on hand');
    for (const u of used.used) await c.query('UPDATE inv_cost_layers SET qty_remaining = qty_remaining - $2, value_remaining = value_remaining - $3 WHERE id = $1', [u.id, u.qty, u.value]);
    const value = cfg.method === 'fifo' && out.lt(pos.qty) ? used.total : issueValue(cfg.method, out.toFixed(), { qty: D(pos.qty).toFixed(), value: D(pos.value).toFixed(2) }, cfg.standard);
    await c.query('UPDATE inv_valuation_positions SET qty = qty - $3, value = value - $4, updated_at = now() WHERE product_id = $1 AND company_id = $2', [i.productId, companyId, out.toFixed(), value]);
    await this.entry(c, companyId, { productId: i.productId, moveId: i.moveId, kind: i.kind, date: i.date, qty: q.toFixed(), unitCost: D(value).div(out).toDecimalPlaces(6).toFixed(), value: D(value).neg().toFixed(2), userId: i.userId });
  }

  // ---- configuration ----------------------------------------------------------------------
  async getConfig(companyId: string, productId: string) {
    const p = (await this.q('SELECT id, sku, name FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [productId, companyId]))[0];
    if (!p) throw new NotFoundException('Product not found');
    return { productId, sku: p.sku, name: p.name, ...(await this.config(this.pool, companyId, productId)) };
  }
  async setConfig(companyId: string, productId: string, i: { method: Method; standardCost?: string | null }) {
    if (i.method === 'standard' && !i.standardCost) throw new BadRequestException('A standard cost is required for standard costing');
    const before = await this.getConfig(companyId, productId);
    const pos = (await this.q('SELECT qty FROM inv_valuation_positions WHERE product_id = $1', [productId]))[0];
    if (before.method !== i.method && pos && D(pos.qty).gt(0)) throw new ConflictException('Cannot change the costing method while the product has stock; revalue after selling it through or use a zero-stock window');
    if (i.method === 'standard' && before.method === 'standard' && before.standard !== D(i.standardCost).toFixed() && pos && D(pos.qty).gt(0)) throw new ConflictException('Use a revaluation to change the standard cost of a product with stock');
    await this.pool.query(`INSERT INTO inv_product_valuation (product_id, company_id, method, standard_cost) VALUES ($1,$2,$3,$4)
      ON CONFLICT (product_id) DO UPDATE SET method = EXCLUDED.method, standard_cost = EXCLUDED.standard_cost, updated_at = now()`, [productId, companyId, i.method, i.method === 'standard' ? i.standardCost : null]);
    await this.audit.record({ entity: 'inv_product_valuation', entityId: productId, action: 'update', before, after: i, companyId });
    return this.getConfig(companyId, productId);
  }

  // ---- reports -------------------------------------------------------------------------------
  async valuation(companyId: string) {
    const rows = await this.q(`SELECT p.id AS product_id, p.sku, p.name, COALESCE(v.method, 'avg') AS method, v.standard_cost, pos.qty, pos.value, u.code AS uom
      FROM inv_valuation_positions pos JOIN md_products p ON p.id = pos.product_id JOIN md_uoms u ON u.id = p.base_uom_id LEFT JOIN inv_product_valuation v ON v.product_id = p.id
      WHERE pos.company_id = $1 AND (pos.qty <> 0 OR pos.value <> 0) ORDER BY p.sku`, [companyId]);
    const items = rows.map((r) => ({ ...r, unit_cost: D(r.qty).isZero() ? null : D(r.value).div(r.qty).toDecimalPlaces(6).toFixed() }));
    return { total: items.reduce((a, r) => a.plus(r.value), new Decimal(0)).toFixed(2), items };
  }
  layers(companyId: string, productId: string) {
    return this.q(`SELECT id, move_id, received_date, qty_in, qty_remaining, value_remaining FROM inv_cost_layers WHERE company_id = $1 AND product_id = $2 AND qty_remaining > 0 ORDER BY received_date, created_at, id`, [companyId, productId]);
  }
  entries(companyId: string, f: { productId?: string; from?: string; to?: string; limit?: number }) {
    return this.q(`SELECT e.id, e.entry_no, e.product_id, p.sku, e.move_id, e.kind, e.entry_date, e.qty, e.unit_cost, e.value, e.variance, e.reference_type, e.reference_id, e.memo
      FROM inv_cost_entries e JOIN md_products p ON p.id = e.product_id
      WHERE e.company_id = $1 AND ($2::uuid IS NULL OR e.product_id = $2) AND ($3::date IS NULL OR e.entry_date >= $3) AND ($4::date IS NULL OR e.entry_date <= $4) ORDER BY e.entry_no DESC LIMIT $5`,
      [companyId, f.productId ?? null, f.from ?? null, f.to ?? null, Math.min(f.limit ?? 200, 1000)]);
  }

  // ---- revaluation -----------------------------------------------------------------------------
  /** Standard costing: set a new standard cost and revalue stock on hand. FIFO / average: add or remove a total amount of value, spread over the remaining layers. */
  async revalue(companyId: string, user: AuthUser, productId: string, i: { date: string; memo?: string | null; newStandardCost?: string; valueAdjustment?: string }) {
    const cfg = await this.getConfig(companyId, productId);
    return this.tx(async (c) => {
      const pos = await this.lockPosition(c, companyId, productId);
      const layers = (await c.query('SELECT id, qty_remaining FROM inv_cost_layers WHERE company_id = $1 AND product_id = $2 AND qty_remaining > 0 ORDER BY received_date, created_at, id FOR UPDATE', [companyId, productId])).rows;
      let delta: Decimal;
      if (cfg.method === 'standard') {
        if (i.newStandardCost === undefined || i.valueAdjustment !== undefined) throw new BadRequestException('Provide newStandardCost for a standard-cost product');
        const total = r2(D(pos.qty).mul(i.newStandardCost));
        delta = total.minus(pos.value);
        const vals = layers.map((l) => r2(D(l.qty_remaining).mul(i.newStandardCost!)));
        const diff = total.minus(vals.reduce((a, b) => a.plus(b), new Decimal(0)));
        if (vals.length) vals[vals.length - 1] = vals[vals.length - 1]!.plus(diff);
        for (let k = 0; k < layers.length; k++) await c.query('UPDATE inv_cost_layers SET value_remaining = $2 WHERE id = $1', [layers[k].id, vals[k]!.toFixed(2)]);
        await c.query('UPDATE inv_product_valuation SET standard_cost = $2, updated_at = now() WHERE product_id = $1', [productId, i.newStandardCost]);
      } else {
        if (i.valueAdjustment === undefined || i.newStandardCost !== undefined) throw new BadRequestException('Provide valueAdjustment for FIFO or average-cost products');
        if (!layers.length) throw new ConflictException('There is no stock on hand to revalue');
        delta = D(i.valueAdjustment);
        if (D(pos.value).plus(delta).lt(0)) throw new ConflictException('The adjustment would make the inventory value negative');
        const parts = allocateProportional(delta.abs().toFixed(2), layers.map((l) => D(l.qty_remaining).toFixed()));
        for (let k = 0; k < layers.length; k++) await c.query('UPDATE inv_cost_layers SET value_remaining = value_remaining + $2 WHERE id = $1', [layers[k].id, delta.isNeg() ? `-${parts[k]}` : parts[k]]);
      }
      if (delta.isZero()) throw new BadRequestException('The revaluation changes nothing');
      await c.query('UPDATE inv_valuation_positions SET value = value + $3, updated_at = now() WHERE product_id = $1 AND company_id = $2', [productId, companyId, delta.toFixed(2)]);
      await this.entry(c, companyId, { productId, kind: 'revaluation', date: i.date, value: delta.toFixed(2), memo: i.memo ?? null, userId: user.id });
      await this.audit.record({ entity: 'inv_valuation', entityId: productId, action: 'revalue', after: { ...i, delta: delta.toFixed(2) }, companyId }, c);
      return { productId, delta: delta.toFixed(2), newValue: D(pos.value).plus(delta).toFixed(2) };
    });
  }

  // ---- landed costs ------------------------------------------------------------------------------
  private async nextNumber(companyId: string, date: string) {
    try { return await this.numbering.allocate(companyId, 'INV_LC', date); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'INV_LC', format: 'LC-{YYYY}-{N:5}', reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'INV_LC', date);
    }
  }

  /** Allocates freight, duties, insurance… over receipt movements. Units still on hand are capitalised; units already sold are expensed. */
  async createLandedCost(companyId: string, user: AuthUser, i: { date: string; memo?: string | null; basis: 'qty' | 'value'; charges: { description: string; amount: string }[]; moveIds: string[] }) {
    const total = i.charges.reduce((a, ch) => a.plus(ch.amount), new Decimal(0));
    if (total.lte(0)) throw new BadRequestException('The total of the charges must be positive');
    if (new Set(i.moveIds).size !== i.moveIds.length) throw new BadRequestException('Duplicate receipt movements');
    const number = await this.nextNumber(companyId, i.date);
    const id = uuidv7();
    return this.tx(async (c) => {
      const targets = (await c.query(`SELECT m.id AS move_id, m.product_id, m.qty, l.id AS layer_id, l.qty_in, l.qty_remaining, (SELECT e.value FROM inv_cost_entries e WHERE e.move_id = m.id AND e.kind = 'receipt' LIMIT 1) AS receipt_value
        FROM inv_stock_moves m JOIN inv_cost_layers l ON l.move_id = m.id WHERE m.company_id = $1 AND m.id = ANY($2) ORDER BY m.move_no`, [companyId, i.moveIds])).rows;
      if (targets.length !== i.moveIds.length) throw new BadRequestException('Every movement must be a costed receipt of this company');
      const weights = targets.map((t) => (i.basis === 'qty' ? D(t.qty).toFixed() : D(t.receipt_value ?? 0).toFixed(2)));
      if (weights.every((w) => D(w).isZero())) throw new BadRequestException('The selected receipts have no value to allocate over; use the quantity basis');
      const shares = allocateProportional(total.toFixed(2), weights);
      await c.query('INSERT INTO inv_landed_costs (id, company_id, number, cost_date, basis, total, memo, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, number, i.date, i.basis, total.toFixed(2), i.memo ?? null, user.id]);
      for (const ch of i.charges) await c.query('INSERT INTO inv_landed_cost_charges (id, landed_id, description, amount) VALUES ($1,$2,$3,$4)', [uuidv7(), id, ch.description, ch.amount]);
      for (let k = 0; k < targets.length; k++) {
        const t = targets[k]!;
        await this.lockPosition(c, companyId, t.product_id);
        const cfg = await this.config(c, companyId, t.product_id);
        const split = cfg.method === 'standard' ? { inventory: '0.00', expensed: shares[k]! } : splitLanded(shares[k]!, D(t.qty_in).toFixed(), D(t.qty_remaining).toFixed());
        if (!D(split.inventory).isZero()) {
          await c.query('UPDATE inv_cost_layers SET value_remaining = value_remaining + $2 WHERE id = $1', [t.layer_id, split.inventory]);
          await c.query('UPDATE inv_valuation_positions SET value = value + $3, updated_at = now() WHERE product_id = $1 AND company_id = $2', [t.product_id, companyId, split.inventory]);
        }
        await c.query('INSERT INTO inv_landed_cost_targets (landed_id, move_id, product_id, allocated, inventory_part, expensed_part) VALUES ($1,$2,$3,$4,$5,$6)', [id, t.move_id, t.product_id, shares[k], split.inventory, split.expensed]);
        await this.entry(c, companyId, { productId: t.product_id, moveId: t.move_id, kind: 'landed', date: i.date, value: split.inventory, variance: split.expensed, refType: 'inv_landed_cost', refId: id, memo: number, userId: user.id });
      }
      await this.audit.record({ entity: 'inv_landed_cost', entityId: id, action: 'create', after: { number, total: total.toFixed(2), basis: i.basis, receipts: targets.length }, companyId }, c);
      return this.getLandedCost(companyId, id, c);
    });
  }
  async getLandedCost(companyId: string, id: string, c: PoolClient | Pool = this.pool) {
    const h = (await c.query('SELECT id, number, cost_date, basis, total, memo, created_at FROM inv_landed_costs WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Landed cost not found');
    h.charges = (await c.query('SELECT description, amount FROM inv_landed_cost_charges WHERE landed_id = $1', [id])).rows;
    h.targets = (await c.query('SELECT t.move_id, p.sku, t.allocated, t.inventory_part, t.expensed_part FROM inv_landed_cost_targets t JOIN md_products p ON p.id = t.product_id JOIN inv_stock_moves m ON m.id = t.move_id WHERE t.landed_id = $1 ORDER BY m.move_no', [id])).rows;
    return h;
  }
  listLandedCosts(companyId: string) { return this.q('SELECT id, number, cost_date, basis, total, memo FROM inv_landed_costs WHERE company_id = $1 ORDER BY created_at DESC LIMIT 200', [companyId]); }

  /** Receipt movements that can receive landed cost (for pickers). */
  receipts(companyId: string, productId?: string) {
    return this.q(`SELECT m.id AS move_id, m.move_no, m.move_date, p.sku, m.qty, e.value, l.qty_remaining FROM inv_stock_moves m JOIN inv_cost_layers l ON l.move_id = m.id JOIN md_products p ON p.id = m.product_id
      LEFT JOIN inv_cost_entries e ON e.move_id = m.id AND e.kind = 'receipt' WHERE m.company_id = $1 AND ($2::uuid IS NULL OR m.product_id = $2) ORDER BY m.move_no DESC LIMIT 300`, [companyId, productId ?? null]);
  }
}
