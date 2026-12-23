import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { InvGlService } from '../inv/inv-gl.service';
import { InvService } from '../inv/inv.service';
import { NumberingService } from '../platform/numbering.service';
import { addDays, laborCost, nextDue, reliability } from './mnt-rules';

type Row = Record<string, unknown>;
const D = (v: Decimal.Value) => new Decimal(v);
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class MntService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly inv: InvService, private readonly invGl: InvGlService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
  }
  private async number(companyId: string, c: PoolClient) {
    const date = today();
    try { return await this.numbering.allocate(companyId, 'MNT_ORDER', date, c); } catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'MNT_ORDER', format: 'MT-{N:5}', reset: 'never', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'MNT_ORDER', date, c);
    }
  }

  // ---- assets ----------------------------------------------------------------------------------------------
  assets(companyId: string) {
    return this.q(`SELECT a.id, a.code, a.name, a.work_center_id, w.code AS work_center, a.serial_no, a.location_note, a.labor_rate_hour::text AS labor_rate_hour, a.status, a.version,
        EXISTS (SELECT 1 FROM mnt_orders o WHERE o.asset_id = a.id AND o.stopped AND o.status IN ('open', 'in_progress')) AS down,
        (SELECT count(*)::int FROM mnt_orders o WHERE o.asset_id = a.id AND o.status IN ('open', 'in_progress')) AS open_orders,
        (SELECT min(next_due)::text FROM mnt_plans p WHERE p.asset_id = a.id AND p.active) AS next_due
      FROM mnt_assets a LEFT JOIN mfg_work_centers w ON w.id = a.work_center_id WHERE a.company_id = $1 ORDER BY a.code`, [companyId]);
  }
  private async asset(companyId: string, id: string, c?: PoolClient) {
    const a = (await this.q('SELECT id, code, name, labor_rate_hour::text AS rate, status FROM mnt_assets WHERE id = $1 AND company_id = $2', [id, companyId], c))[0];
    if (!a) throw new NotFoundException('Asset not found');
    return a;
  }
  async createAsset(companyId: string, user: AuthUser, i: { code: string; name: string; workCenterId?: string | null; serialNo?: string | null; locationNote?: string | null; laborRateHour?: string }) {
    if (i.workCenterId && !(await this.q('SELECT 1 FROM mfg_work_centers WHERE id = $1 AND company_id = $2', [i.workCenterId, companyId]))[0]) throw new BadRequestException('Unknown work center');
    const id = uuidv7();
    try { await this.q('INSERT INTO mnt_assets (id, company_id, code, name, work_center_id, serial_no, location_note, labor_rate_hour) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.code, i.name, i.workCenterId ?? null, i.serialNo ?? null, i.locationNote ?? null, i.laborRateHour ?? '0']); } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('An asset with this code already exists'); throw e; }
    await this.audit.record({ entity: 'mnt_asset', entityId: id, action: 'create', after: { code: i.code }, companyId, actor: who(user) });
    return (await this.assets(companyId)).find((a) => a.id === id)!;
  }
  async retireAsset(companyId: string, user: AuthUser, id: string) {
    await this.asset(companyId, id);
    if ((await this.q(`SELECT 1 FROM mnt_orders WHERE asset_id = $1 AND status IN ('open', 'in_progress') LIMIT 1`, [id]))[0]) throw new ConflictException('Close or cancel the open work orders first');
    await this.q(`UPDATE mnt_assets SET status = 'retired', version = version + 1 WHERE id = $1`, [id]); await this.q('UPDATE mnt_plans SET active = false WHERE asset_id = $1', [id]);
    await this.audit.record({ entity: 'mnt_asset', entityId: id, action: 'retire', after: {}, companyId, actor: who(user) });
    return (await this.assets(companyId)).find((a) => a.id === id)!;
  }

  // ---- preventive plans ------------------------------------------------------------------------------------
  plans(companyId: string) {
    return this.q(`SELECT p.id, p.asset_id, a.code AS asset_code, a.name AS asset_name, p.name, p.instructions, p.interval_days, p.next_due::text AS next_due, p.last_done::text AS last_done, p.active, p.version FROM mnt_plans p JOIN mnt_assets a ON a.id = p.asset_id WHERE p.company_id = $1 ORDER BY p.next_due`, [companyId]);
  }
  async createPlan(companyId: string, user: AuthUser, i: { assetId: string; name: string; instructions?: string | null; intervalDays: number; firstDue: string }) {
    const a = await this.asset(companyId, i.assetId); if (a.status !== 'active') throw new ConflictException('The asset is retired');
    const id = uuidv7();
    await this.q('INSERT INTO mnt_plans (id, company_id, asset_id, name, instructions, interval_days, next_due) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.assetId, i.name, i.instructions ?? null, i.intervalDays, i.firstDue]);
    await this.audit.record({ entity: 'mnt_plan', entityId: id, action: 'create', after: { assetId: i.assetId, every: i.intervalDays }, companyId, actor: who(user) });
    return (await this.plans(companyId)).find((p) => p.id === id)!;
  }
  async setPlanActive(companyId: string, user: AuthUser, id: string, active: boolean) {
    const r = await this.q('UPDATE mnt_plans SET active = $3, version = version + 1 WHERE id = $1 AND company_id = $2 RETURNING id', [id, companyId, active]);
    if (!r[0]) throw new NotFoundException('Plan not found');
    await this.audit.record({ entity: 'mnt_plan', entityId: id, action: active ? 'activate' : 'deactivate', after: {}, companyId, actor: who(user) });
    return (await this.plans(companyId)).find((p) => p.id === id)!;
  }
  /** Opens a preventive work order for every active plan that is due within `leadDays` and has none open. */
  async generateDue(companyId: string, user: AuthUser, leadDays = 0) {
    const limit = addDays(today(), leadDays);
    const due = await this.q(`SELECT p.id, p.asset_id, p.name, p.instructions, p.next_due::text AS next_due FROM mnt_plans p JOIN mnt_assets a ON a.id = p.asset_id WHERE p.company_id = $1 AND p.active AND a.status = 'active' AND p.next_due <= $2 AND NOT EXISTS (SELECT 1 FROM mnt_orders o WHERE o.plan_id = p.id AND o.status IN ('open', 'in_progress')) ORDER BY p.next_due`, [companyId, limit]);
    const ids: string[] = [];
    for (const p of due) {
      const id = await this.tx(async (c) => {
        const oid = uuidv7(); const no = await this.number(companyId, c);
        await this.q(`INSERT INTO mnt_orders (id, company_id, number, asset_id, plan_id, kind, priority, title, description, due_date, created_by) VALUES ($1,$2,$3,$4,$5,'preventive','normal',$6,$7,$8,$9)`, [oid, companyId, no, p.asset_id, p.id, p.name, p.instructions, p.next_due, user.id], c);
        await this.audit.record({ entity: 'mnt_order', entityId: oid, action: 'create', after: { number: no, plan: p.id }, companyId, actor: who(user) }, c);
        return oid;
      });
      ids.push(id);
    }
    return { generated: ids.length, orderIds: ids };
  }

  // ---- work orders -------------------------------------------------------------------------------------------
  orders(companyId: string, status?: string) {
    return this.q(`SELECT o.id, o.number, o.asset_id, a.code AS asset_code, a.name AS asset_name, o.kind, o.priority, o.title, o.status, o.stopped, o.due_date::text AS due_date, o.downtime_minutes, o.labor_minutes,
        (o.labor_cost + o.parts_cost)::text AS total_cost, o.reported_at, (o.due_date < CURRENT_DATE AND o.status IN ('open', 'in_progress')) AS overdue
      FROM mnt_orders o JOIN mnt_assets a ON a.id = o.asset_id WHERE o.company_id = $1 AND ($2::text IS NULL OR o.status = $2)
      ORDER BY CASE o.status WHEN 'in_progress' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, CASE o.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, o.reported_at DESC LIMIT 300`, [companyId, status ?? null]);
  }
  async order(companyId: string, id: string): Promise<Row & { parts: Row[] }> {
    const o = (await this.q(`SELECT o.id, o.number, o.asset_id, a.code AS asset_code, a.name AS asset_name, o.plan_id, o.kind, o.priority, o.title, o.description, o.status, o.stopped, o.due_date::text AS due_date, o.reported_at, o.started_at, o.completed_at, o.downtime_minutes, o.labor_minutes, o.labor_cost::text AS labor_cost, o.parts_cost::text AS parts_cost, o.resolution, o.version FROM mnt_orders o JOIN mnt_assets a ON a.id = o.asset_id WHERE o.id = $1 AND o.company_id = $2`, [id, companyId]))[0];
    if (!o) throw new NotFoundException('Work order not found');
    return { ...o, parts: await this.q('SELECT x.id, x.product_id, p.sku, p.name, x.quantity::text AS quantity, x.cost::text AS cost FROM mnt_order_parts x JOIN md_products p ON p.id = x.product_id WHERE x.order_id = $1 ORDER BY x.created_at', [id]) };
  }
  async createOrder(companyId: string, user: AuthUser, i: { assetId: string; kind: string; priority?: string; title: string; description?: string | null; stopped?: boolean; dueDate?: string | null }) {
    const a = await this.asset(companyId, i.assetId); if (a.status !== 'active') throw new ConflictException('The asset is retired');
    const id = uuidv7();
    await this.tx(async (c) => {
      const no = await this.number(companyId, c);
      await this.q('INSERT INTO mnt_orders (id, company_id, number, asset_id, kind, priority, title, description, stopped, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, no, i.assetId, i.kind, i.priority ?? (i.kind === 'corrective' && i.stopped ? 'high' : 'normal'), i.title, i.description ?? null, i.stopped ?? false, i.dueDate ?? null, user.id], c);
      await this.audit.record({ entity: 'mnt_order', entityId: id, action: 'create', after: { number: no, kind: i.kind, stopped: i.stopped ?? false }, companyId, actor: who(user) }, c);
    });
    return this.order(companyId, id);
  }
  private async lock(c: PoolClient, companyId: string, id: string) {
    const o = (await this.q('SELECT id, number, asset_id, plan_id, kind, status, stopped, reported_at, labor_cost::text AS labor_cost, parts_cost::text AS parts_cost FROM mnt_orders WHERE id = $1 AND company_id = $2 FOR UPDATE', [id, companyId], c))[0];
    if (!o) throw new NotFoundException('Work order not found');
    return o;
  }
  async start(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const o = await this.lock(c, companyId, id); if (o.status !== 'open') throw new ConflictException('Only open work orders can be started');
      await this.q(`UPDATE mnt_orders SET status = 'in_progress', started_at = now(), version = version + 1 WHERE id = $1`, [id], c);
      await this.audit.record({ entity: 'mnt_order', entityId: id, action: 'start', after: {}, companyId, actor: who(user) }, c);
    });
    return this.order(companyId, id);
  }
  /** Issues a spare part from stock to the work order at its inventory cost. */
  async addPart(companyId: string, user: AuthUser, id: string, i: { productId: string; locationId: string; quantity: string }) {
    await this.tx(async (c) => {
      const o = await this.lock(c, companyId, id); if (!['open', 'in_progress'].includes(o.status as string)) throw new ConflictException('Parts can only be issued to open work orders');
      const loc = (await this.q('SELECT is_storable, status FROM inv_locations WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.locationId, companyId], c))[0];
      if (!loc || !loc.is_storable || loc.status !== 'active') throw new BadRequestException('Choose an active storable location');
      const moves = await this.inv.postMoveIn(c, companyId, user, { movementType: 'MAINTENANCE_ISSUE', date: today(), memo: `Maintenance ${o.number as string}`, sourceType: 'mnt_order', sourceId: id, lines: [{ productId: i.productId, locationId: i.locationId, qty: i.quantity }] });
      const cost = D((await this.q('SELECT COALESCE(sum(abs(value)), 0)::text AS v FROM inv_cost_entries WHERE move_id = ANY($1)', [moves.moveIds], c))[0]!.v as string);
      await this.q('INSERT INTO mnt_order_parts (id, order_id, company_id, product_id, quantity, cost) VALUES ($1,$2,$3,$4,$5,$6)', [uuidv7(), id, companyId, i.productId, i.quantity, cost.toFixed(2)], c);
      await this.q(`UPDATE mnt_orders SET parts_cost = parts_cost + $2, status = 'in_progress', started_at = COALESCE(started_at, now()), version = version + 1 WHERE id = $1`, [id, cost.toFixed(2)], c);
      await this.audit.record({ entity: 'mnt_order', entityId: id, action: 'add_part', after: { productId: i.productId, quantity: i.quantity, cost: cost.toFixed(2) }, companyId, actor: who(user) }, c);
    });
    void this.invGl.autoPost(companyId);
    return this.order(companyId, id);
  }
  async complete(companyId: string, user: AuthUser, id: string, i: { resolution: string; laborMinutes: number; downtimeMinutes?: number; date?: string }) {
    await this.tx(async (c) => {
      const o = await this.lock(c, companyId, id); if (!['open', 'in_progress'].includes(o.status as string)) throw new ConflictException('The work order is already closed');
      const a = await this.asset(companyId, o.asset_id as string, c); const done = i.date ?? today(); const lc = laborCost(i.laborMinutes, a.rate as string);
      await this.q(`UPDATE mnt_orders SET status = 'completed', completed_at = now(), resolution = $2, labor_minutes = $3, labor_cost = $4, downtime_minutes = $5, version = version + 1 WHERE id = $1`, [id, i.resolution, i.laborMinutes, lc, i.downtimeMinutes ?? 0], c);
      if (o.plan_id) { const p = (await this.q('SELECT interval_days FROM mnt_plans WHERE id = $1', [o.plan_id], c))[0]!; await this.q('UPDATE mnt_plans SET last_done = $2, next_due = $3, version = version + 1 WHERE id = $1', [o.plan_id, done, nextDue(done, p.interval_days as number)], c); }
      await this.audit.record({ entity: 'mnt_order', entityId: id, action: 'complete', after: { laborMinutes: i.laborMinutes, downtime: i.downtimeMinutes ?? 0, total: D(lc).plus(o.parts_cost as string).toFixed(2) }, companyId, actor: who(user) }, c);
    });
    return this.order(companyId, id);
  }
  async cancel(companyId: string, user: AuthUser, id: string) {
    await this.tx(async (c) => {
      const o = await this.lock(c, companyId, id); if (o.status !== 'open') throw new ConflictException('Only open work orders without parts issued can be cancelled');
      await this.q(`UPDATE mnt_orders SET status = 'cancelled', version = version + 1 WHERE id = $1`, [id], c);
      await this.audit.record({ entity: 'mnt_order', entityId: id, action: 'cancel', after: {}, companyId, actor: who(user) }, c);
    });
    return this.order(companyId, id);
  }

  /** Reliability and cost per asset over the last `days` days. */
  async metrics(companyId: string, days = 90) {
    const from = addDays(today(), -days);
    const assets = await this.q(`SELECT id, code, name FROM mnt_assets WHERE company_id = $1 AND status = 'active' ORDER BY code`, [companyId]);
    const fails = await this.q(`SELECT asset_id, downtime_minutes FROM mnt_orders WHERE company_id = $1 AND kind = 'corrective' AND status = 'completed' AND completed_at::date >= $2`, [companyId, from]);
    const costs = await this.q(`SELECT asset_id, sum(labor_cost)::text AS labor, sum(parts_cost)::text AS parts, count(*)::int AS orders, count(*) FILTER (WHERE kind = 'preventive')::int AS preventive FROM mnt_orders WHERE company_id = $1 AND status = 'completed' AND completed_at::date >= $2 GROUP BY asset_id`, [companyId, from]);
    return assets.map((a) => {
      const r = reliability(days, fails.filter((f) => f.asset_id === a.id).map((f) => ({ downtimeMinutes: f.downtime_minutes as number })));
      const c = costs.find((x) => x.asset_id === a.id);
      return { assetId: a.id, code: a.code, name: a.name, days, ...r, orders: (c?.orders as number) ?? 0, preventiveOrders: (c?.preventive as number) ?? 0, laborCost: D((c?.labor as string) ?? 0).toFixed(2), partsCost: D((c?.parts as string) ?? 0).toFixed(2) };
    });
  }
}
