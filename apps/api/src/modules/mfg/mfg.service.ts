import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { explode, routingLoad, wouldCycle, type BomDef } from './bom-rules';

type Row = Record<string, unknown>;
export interface BomLineIn { componentId: string; quantity: string; scrapPct?: string; phantom?: boolean; note?: string | null }
export interface OutputIn { productId: string; quantity: string }
export interface OpIn { seq: number; name: string; workCenterId: string; setupMinutes?: string; runMinutes?: string }
const who = (u: AuthUser) => ({ id: u.id, email: u.email });
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class MfgService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  }
  private async product(companyId: string, id: string, what: string) {
    const p = (await this.q(`SELECT id, type, status FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [id, companyId]))[0];
    if (!p) throw new BadRequestException(`${what}: unknown product`);
    if (p.status !== 'active') throw new BadRequestException(`${what}: the product is inactive`);
    if (p.type !== 'goods') throw new BadRequestException(`${what}: only stocked goods can be manufactured or consumed`);
  }

  // ---- work centers ---------------------------------------------------------------------------------
  workCenters(companyId: string) { return this.q(`SELECT id, code, name, warehouse_id, capacity_hours_day::text AS capacity_hours_day, efficiency_pct::text AS efficiency_pct, labor_rate_hour::text AS labor_rate_hour, overhead_rate_hour::text AS overhead_rate_hour, status, version FROM mfg_work_centers WHERE company_id = $1 ORDER BY code`, [companyId]); }
  async createWorkCenter(companyId: string, user: AuthUser, i: { code: string; name: string; warehouseId?: string | null; capacityHoursDay?: string; efficiencyPct?: string; laborRateHour?: string; overheadRateHour?: string }) {
    if (i.warehouseId && !(await this.q('SELECT 1 FROM inv_warehouses WHERE id = $1 AND company_id = $2', [i.warehouseId, companyId]))[0]) throw new BadRequestException('Unknown warehouse');
    const id = uuidv7();
    try { await this.q('INSERT INTO mfg_work_centers (id, company_id, code, name, warehouse_id, capacity_hours_day, efficiency_pct, labor_rate_hour, overhead_rate_hour) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, i.code, i.name, i.warehouseId ?? null, i.capacityHoursDay ?? '8', i.efficiencyPct ?? '100', i.laborRateHour ?? '0', i.overheadRateHour ?? '0']); }
    catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A work center with that code already exists'); throw e; }
    await this.audit.record({ entity: 'mfg_work_center', entityId: id, action: 'create', after: { code: i.code }, companyId, actor: who(user) });
    return (await this.workCenters(companyId)).find((w) => w.id === id);
  }
  async updateWorkCenter(companyId: string, user: AuthUser, id: string, i: { name?: string; capacityHoursDay?: string; efficiencyPct?: string; laborRateHour?: string; overheadRateHour?: string; status?: 'active' | 'inactive'; version: number }) {
    const r = await this.q(`UPDATE mfg_work_centers SET name = COALESCE($3, name), capacity_hours_day = COALESCE($4, capacity_hours_day), efficiency_pct = COALESCE($5, efficiency_pct), labor_rate_hour = COALESCE($6, labor_rate_hour), overhead_rate_hour = COALESCE($7, overhead_rate_hour), status = COALESCE($8, status), version = version + 1 WHERE id = $1 AND company_id = $2 AND version = $9 RETURNING id`,
      [id, companyId, i.name ?? null, i.capacityHoursDay ?? null, i.efficiencyPct ?? null, i.laborRateHour ?? null, i.overheadRateHour ?? null, i.status ?? null, i.version]);
    if (!r.length) throw new ConflictException('The work center changed or does not exist; reload and retry');
    await this.audit.record({ entity: 'mfg_work_center', entityId: id, action: 'update', after: { ...i }, companyId, actor: who(user) });
    return (await this.workCenters(companyId)).find((w) => w.id === id);
  }

  // ---- BOMs -------------------------------------------------------------------------------------------
  private static readonly BOM_SELECT = `b.id, b.product_id, p.sku, p.name AS product_name, b.version_no, b.description, b.base_quantity::text AS base_quantity, b.routing_id, b.status, b.effective_from::text AS effective_from, b.effective_to::text AS effective_to, b.version`;
  boms(companyId: string, f: { productId?: string; status?: string }) {
    const params: unknown[] = [companyId]; let w = 'b.company_id = $1';
    if (f.productId) { params.push(f.productId); w += ` AND b.product_id = $${params.length}`; }
    if (f.status) { params.push(f.status); w += ` AND b.status = $${params.length}`; }
    return this.q(`SELECT ${MfgService.BOM_SELECT}, (SELECT count(*)::int FROM mfg_bom_lines l WHERE l.bom_id = b.id) AS line_count FROM mfg_boms b JOIN md_products p ON p.id = b.product_id WHERE ${w} ORDER BY p.sku, b.version_no DESC LIMIT 500`, params);
  }
  async bom(companyId: string, id: string): Promise<Row & { lines: Row[]; outputs: Row[] }> {
    const b = (await this.q(`SELECT ${MfgService.BOM_SELECT} FROM mfg_boms b JOIN md_products p ON p.id = b.product_id WHERE b.id = $1 AND b.company_id = $2`, [id, companyId]))[0];
    if (!b) throw new NotFoundException('BOM not found');
    const lines = await this.q(`SELECT l.id, l.line_no, l.component_id, c.sku AS component_sku, c.name AS component_name, l.quantity::text AS quantity, l.scrap_pct::text AS scrap_pct, l.phantom, l.note FROM mfg_bom_lines l JOIN md_products c ON c.id = l.component_id WHERE l.bom_id = $1 ORDER BY l.line_no`, [id]);
    const outputs = await this.q(`SELECT o.id, o.product_id, p.sku, p.name, o.quantity::text AS quantity FROM mfg_bom_outputs o JOIN md_products p ON p.id = o.product_id WHERE o.bom_id = $1 ORDER BY p.sku`, [id]);
    return { ...b, lines, outputs };
  }
  private async checkOutputs(companyId: string, productId: string, outputs: OutputIn[]) {
    const ids = outputs.map((o) => o.productId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('A by-product appears twice');
    if (ids.includes(productId)) throw new BadRequestException('The main product cannot also be a by-product');
    for (const id of ids) await this.product(companyId, id, 'By-product');
  }
  private async writeOutputs(companyId: string, bomId: string, outputs: OutputIn[], c: PoolClient) {
    await this.q('DELETE FROM mfg_bom_outputs WHERE bom_id = $1', [bomId], c);
    for (const o of outputs) await this.q('INSERT INTO mfg_bom_outputs (id, bom_id, company_id, product_id, quantity) VALUES ($1,$2,$3,$4,$5)', [uuidv7(), bomId, companyId, o.productId, o.quantity], c);
  }
  private async checkLines(companyId: string, productId: string, lines: BomLineIn[]) {
    if (!lines.length) throw new BadRequestException('A BOM needs at least one component');
    const ids = lines.map((l) => l.componentId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('A component appears twice; merge the quantities');
    if (ids.includes(productId)) throw new BadRequestException('A product cannot be a component of itself');
    for (const id of ids) await this.product(companyId, id, 'Component');
  }
  private async writeLines(companyId: string, bomId: string, lines: BomLineIn[], c: PoolClient) {
    await this.q('DELETE FROM mfg_bom_lines WHERE bom_id = $1', [bomId], c);
    let n = 0;
    for (const l of lines) await this.q('INSERT INTO mfg_bom_lines (id, bom_id, company_id, line_no, component_id, quantity, scrap_pct, phantom, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [uuidv7(), bomId, companyId, ++n, l.componentId, l.quantity, l.scrapPct ?? '0', l.phantom ?? false, l.note ?? null], c);
  }
  private async checkRouting(companyId: string, productId: string, routingId: string | null | undefined) {
    if (!routingId) return;
    const r = (await this.q('SELECT product_id, status FROM mfg_routings WHERE id = $1 AND company_id = $2', [routingId, companyId]))[0];
    if (!r || r.product_id !== productId) throw new BadRequestException('The routing must belong to the same product');
    if (r.status === 'obsolete') throw new BadRequestException('The routing is obsolete');
  }
  async createBom(companyId: string, user: AuthUser, i: { productId: string; description?: string | null; baseQuantity?: string; routingId?: string | null; lines: BomLineIn[]; outputs?: OutputIn[] }) {
    await this.product(companyId, i.productId, 'Product'); await this.checkLines(companyId, i.productId, i.lines); await this.checkOutputs(companyId, i.productId, i.outputs ?? []); await this.checkRouting(companyId, i.productId, i.routingId);
    const id = await this.tx(async (c) => {
      const next = (await this.q('SELECT COALESCE(max(version_no), 0) + 1 AS n FROM mfg_boms WHERE company_id = $1 AND product_id = $2', [companyId, i.productId], c))[0]!.n as number;
      const bid = uuidv7();
      await this.q('INSERT INTO mfg_boms (id, company_id, product_id, version_no, description, base_quantity, routing_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [bid, companyId, i.productId, next, i.description ?? null, i.baseQuantity ?? '1', i.routingId ?? null, user.id], c);
      await this.writeLines(companyId, bid, i.lines, c); await this.writeOutputs(companyId, bid, i.outputs ?? [], c);
      await this.audit.record({ entity: 'mfg_bom', entityId: bid, action: 'create', after: { productId: i.productId, versionNo: next, lines: i.lines.length }, companyId, actor: who(user) }, c);
      return bid;
    });
    return this.bom(companyId, id);
  }
  async updateBom(companyId: string, user: AuthUser, id: string, i: { description?: string | null; baseQuantity?: string; routingId?: string | null; lines?: BomLineIn[]; outputs?: OutputIn[]; version: number }) {
    const b = await this.bom(companyId, id);
    if (b.status !== 'draft') throw new ConflictException('Only draft BOMs can be edited; create a new version');
    if (b.version !== i.version) throw new ConflictException('The BOM changed; reload and retry');
    if (i.lines) await this.checkLines(companyId, b.product_id as string, i.lines);
    if (i.outputs) await this.checkOutputs(companyId, b.product_id as string, i.outputs);
    if (i.routingId !== undefined) await this.checkRouting(companyId, b.product_id as string, i.routingId);
    await this.tx(async (c) => {
      await this.q(`UPDATE mfg_boms SET description = CASE WHEN $2::boolean THEN $3 ELSE description END, base_quantity = COALESCE($4, base_quantity), routing_id = CASE WHEN $5::boolean THEN $6::uuid ELSE routing_id END, version = version + 1 WHERE id = $1`, [id, i.description !== undefined, i.description ?? null, i.baseQuantity ?? null, i.routingId !== undefined, i.routingId ?? null], c);
      if (i.lines) await this.writeLines(companyId, id, i.lines, c);
      if (i.outputs) await this.writeOutputs(companyId, id, i.outputs, c);
      await this.audit.record({ entity: 'mfg_bom', entityId: id, action: 'update', after: { lines: i.lines?.length }, companyId, actor: who(user) }, c);
    });
    return this.bom(companyId, id);
  }
  /** Active BOM structures of the company, keyed by product (the base for explosions and cycle checks). */
  private async activeDefs(companyId: string, c?: PoolClient): Promise<Map<string, BomDef>> {
    const rows = await this.q(`SELECT b.id, b.product_id, b.base_quantity::text AS base FROM mfg_boms b WHERE b.company_id = $1 AND b.status = 'active'`, [companyId], c);
    const lines = await this.q(`SELECT l.bom_id, l.component_id, l.quantity::text AS quantity, l.scrap_pct::text AS scrap, l.phantom FROM mfg_bom_lines l JOIN mfg_boms b ON b.id = l.bom_id WHERE b.company_id = $1 AND b.status = 'active' ORDER BY l.line_no`, [companyId], c);
    const m = new Map<string, BomDef>();
    for (const r of rows) m.set(r.product_id as string, { productId: r.product_id as string, baseQuantity: r.base as string, lines: [] });
    const byBom = new Map(rows.map((r) => [r.id as string, r.product_id as string]));
    for (const l of lines) m.get(byBom.get(l.bom_id as string)!)!.lines.push({ componentId: l.component_id as string, quantity: l.quantity as string, scrapPct: l.scrap as string, phantom: l.phantom as boolean });
    return m;
  }
  /** Releases a draft: it becomes the only active version of the product; the previous one is made obsolete. */
  async releaseBom(companyId: string, user: AuthUser, id: string, i: { version: number }) {
    const b = await this.bom(companyId, id);
    if (b.status !== 'draft') throw new ConflictException('Only draft BOMs can be released');
    if (b.version !== i.version) throw new ConflictException('The BOM changed; reload and retry');
    await this.product(companyId, b.product_id as string, 'Product');
    await this.checkLines(companyId, b.product_id as string, b.lines.map((l) => ({ componentId: l.component_id as string, quantity: l.quantity as string })));
    if (b.routing_id) await this.checkRouting(companyId, b.product_id as string, b.routing_id as string);
    await this.tx(async (c) => {
      const defs = await this.activeDefs(companyId, c); defs.delete(b.product_id as string);
      if (wouldCycle(b.product_id as string, b.lines.map((l) => l.component_id as string), defs)) throw new BadRequestException('This BOM creates a circular structure: a component already contains this product');
      await this.q(`UPDATE mfg_boms SET status = 'obsolete', effective_to = $3, version = version + 1 WHERE company_id = $1 AND product_id = $2 AND status = 'active'`, [companyId, b.product_id, today()], c);
      await this.q(`UPDATE mfg_boms SET status = 'active', effective_from = $2, released_by = $3, version = version + 1 WHERE id = $1`, [id, today(), user.id], c);
      if (b.routing_id) await this.q(`UPDATE mfg_routings SET status = 'active', version = version + 1 WHERE id = $1 AND status = 'draft'`, [b.routing_id], c);
      await this.audit.record({ entity: 'mfg_bom', entityId: id, action: 'release', after: { productId: b.product_id, versionNo: b.version_no }, companyId, actor: who(user) }, c);
    });
    return this.bom(companyId, id);
  }
  async retireBom(companyId: string, user: AuthUser, id: string) {
    const r = await this.q(`UPDATE mfg_boms SET status = 'obsolete', effective_to = $3, version = version + 1 WHERE id = $1 AND company_id = $2 AND status = 'active' RETURNING id`, [id, companyId, today()]);
    if (!r.length) throw new ConflictException('Only an active BOM can be retired');
    await this.audit.record({ entity: 'mfg_bom', entityId: id, action: 'retire', after: {}, companyId, actor: who(user) });
    return this.bom(companyId, id);
  }
  /** Draft copy of an existing version, ready to edit and release as the next version. */
  async newVersion(companyId: string, user: AuthUser, id: string) {
    const b = await this.bom(companyId, id);
    if ((await this.q(`SELECT 1 FROM mfg_boms WHERE company_id = $1 AND product_id = $2 AND status = 'draft'`, [companyId, b.product_id]))[0]) throw new ConflictException('The product already has a draft BOM; finish or discard it first');
    return this.createBom(companyId, user, { productId: b.product_id as string, description: b.description as string | null, baseQuantity: b.base_quantity as string, routingId: (b.routing_id as string | null) ?? null, lines: b.lines.map((l) => ({ componentId: l.component_id as string, quantity: l.quantity as string, scrapPct: l.scrap_pct as string, phantom: l.phantom as boolean, note: l.note as string | null })), outputs: b.outputs.map((o) => ({ productId: o.product_id as string, quantity: o.quantity as string })) });
  }
  async discardBom(companyId: string, user: AuthUser, id: string) {
    const b = await this.bom(companyId, id);
    if (b.status !== 'draft') throw new ConflictException('Only drafts can be discarded');
    await this.q('DELETE FROM mfg_bom_lines WHERE bom_id = $1', [id]); await this.q('DELETE FROM mfg_bom_outputs WHERE bom_id = $1', [id]); await this.q('DELETE FROM mfg_boms WHERE id = $1', [id]);
    await this.audit.record({ entity: 'mfg_bom', entityId: id, action: 'delete', after: {}, companyId, actor: who(user) });
    return { id };
  }
  /** Multi-level explosion of the active structure plus the routing load for the quantity. */
  async explode(companyId: string, productId: string, quantity: string) {
    const defs = await this.activeDefs(companyId);
    if (!defs.has(productId)) throw new NotFoundException('The product has no active BOM');
    let res; try { res = explode(productId, quantity, defs); } catch (e) { throw new BadRequestException((e as Error).message); }
    const names = new Map((await this.q('SELECT id, sku, name FROM md_products WHERE company_id = $1 AND id = ANY($2)', [companyId, [...new Set([productId, ...defs.keys(), ...res.requirements.map((r) => r.productId), ...[...defs.values()].flatMap((d) => d.lines.map((l) => l.componentId))])]])).map((p) => [p.id as string, p]));
    const label = (id: string) => ({ sku: names.get(id)?.sku, name: names.get(id)?.name });
    const decorate = (n: typeof res.tree): unknown => ({ ...n, ...label(n.productId), children: n.children.map(decorate) });
    const bomRow = (await this.q(`SELECT routing_id FROM mfg_boms WHERE company_id = $1 AND product_id = $2 AND status = 'active'`, [companyId, productId]))[0];
    const routing = bomRow?.routing_id ? await this.load(companyId, bomRow.routing_id as string, quantity) : null;
    return { productId, quantity, tree: decorate(res.tree), requirements: res.requirements.map((r) => ({ ...r, ...label(r.productId) })), routing };
  }
  async whereUsed(companyId: string, productId: string) {
    return this.q(`SELECT b.id AS bom_id, b.product_id, p.sku, p.name AS product_name, b.version_no, b.status, l.quantity::text AS quantity, l.scrap_pct::text AS scrap_pct FROM mfg_bom_lines l JOIN mfg_boms b ON b.id = l.bom_id JOIN md_products p ON p.id = b.product_id WHERE l.component_id = $1 AND b.company_id = $2 AND b.status IN ('active', 'draft') ORDER BY p.sku`, [productId, companyId]);
  }

  // ---- routings ------------------------------------------------------------------------------------------
  routings(companyId: string, productId?: string) {
    const params: unknown[] = [companyId]; let w = 'r.company_id = $1'; if (productId) { params.push(productId); w += ` AND r.product_id = $2`; }
    return this.q(`SELECT r.id, r.product_id, p.sku, p.name AS product_name, r.version_no, r.description, r.status, r.version, (SELECT count(*)::int FROM mfg_routing_ops o WHERE o.routing_id = r.id) AS op_count FROM mfg_routings r JOIN md_products p ON p.id = r.product_id WHERE ${w} ORDER BY p.sku, r.version_no DESC LIMIT 500`, params);
  }
  async routing(companyId: string, id: string): Promise<Row & { ops: Row[] }> {
    const r = (await this.q(`SELECT r.id, r.product_id, p.sku, p.name AS product_name, r.version_no, r.description, r.status, r.version FROM mfg_routings r JOIN md_products p ON p.id = r.product_id WHERE r.id = $1 AND r.company_id = $2`, [id, companyId]))[0];
    if (!r) throw new NotFoundException('Routing not found');
    const ops = await this.q(`SELECT o.id, o.seq, o.name, o.work_center_id, w.code AS work_center_code, w.name AS work_center_name, o.setup_minutes::text AS setup_minutes, o.run_minutes::text AS run_minutes FROM mfg_routing_ops o JOIN mfg_work_centers w ON w.id = o.work_center_id WHERE o.routing_id = $1 ORDER BY o.seq`, [id]);
    return { ...r, ops };
  }
  private async checkOps(companyId: string, ops: OpIn[]) {
    if (!ops.length) throw new BadRequestException('A routing needs at least one operation');
    if (new Set(ops.map((o) => o.seq)).size !== ops.length) throw new BadRequestException('Operation sequence numbers must be unique');
    for (const o of ops) { const w = (await this.q('SELECT status FROM mfg_work_centers WHERE id = $1 AND company_id = $2', [o.workCenterId, companyId]))[0]; if (!w || w.status !== 'active') throw new BadRequestException(`Operation ${o.seq}: unknown or inactive work center`); }
  }
  private async writeOps(companyId: string, rid: string, ops: OpIn[], c: PoolClient) {
    await this.q('DELETE FROM mfg_routing_ops WHERE routing_id = $1', [rid], c);
    for (const o of ops) await this.q('INSERT INTO mfg_routing_ops (id, routing_id, company_id, seq, name, work_center_id, setup_minutes, run_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [uuidv7(), rid, companyId, o.seq, o.name, o.workCenterId, o.setupMinutes ?? '0', o.runMinutes ?? '0'], c);
  }
  async createRouting(companyId: string, user: AuthUser, i: { productId: string; description?: string | null; ops: OpIn[] }) {
    await this.product(companyId, i.productId, 'Product'); await this.checkOps(companyId, i.ops);
    const id = await this.tx(async (c) => {
      const next = (await this.q('SELECT COALESCE(max(version_no), 0) + 1 AS n FROM mfg_routings WHERE company_id = $1 AND product_id = $2', [companyId, i.productId], c))[0]!.n as number; const rid = uuidv7();
      await this.q('INSERT INTO mfg_routings (id, company_id, product_id, version_no, description, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [rid, companyId, i.productId, next, i.description ?? null, user.id], c);
      await this.writeOps(companyId, rid, i.ops, c);
      await this.audit.record({ entity: 'mfg_routing', entityId: rid, action: 'create', after: { productId: i.productId, versionNo: next }, companyId, actor: who(user) }, c);
      return rid;
    });
    return this.routing(companyId, id);
  }
  async updateRouting(companyId: string, user: AuthUser, id: string, i: { description?: string | null; ops?: OpIn[]; version: number }) {
    const r = await this.routing(companyId, id);
    if (r.status !== 'draft') throw new ConflictException('Only draft routings can be edited; create a new version');
    if (r.version !== i.version) throw new ConflictException('The routing changed; reload and retry');
    if (i.ops) await this.checkOps(companyId, i.ops);
    await this.tx(async (c) => {
      await this.q(`UPDATE mfg_routings SET description = CASE WHEN $2::boolean THEN $3 ELSE description END, version = version + 1 WHERE id = $1`, [id, i.description !== undefined, i.description ?? null], c);
      if (i.ops) await this.writeOps(companyId, id, i.ops, c);
      await this.audit.record({ entity: 'mfg_routing', entityId: id, action: 'update', after: { ops: i.ops?.length }, companyId, actor: who(user) }, c);
    });
    return this.routing(companyId, id);
  }
  /** Activating a routing makes the previous active version obsolete. */
  async releaseRouting(companyId: string, user: AuthUser, id: string) {
    const r = await this.routing(companyId, id);
    if (r.status !== 'draft') throw new ConflictException('Only draft routings can be released');
    await this.checkOps(companyId, r.ops.map((o) => ({ seq: o.seq as number, name: o.name as string, workCenterId: o.work_center_id as string })));
    await this.tx(async (c) => {
      await this.q(`UPDATE mfg_routings SET status = 'obsolete', version = version + 1 WHERE company_id = $1 AND product_id = $2 AND status = 'active'`, [companyId, r.product_id], c);
      await this.q(`UPDATE mfg_routings SET status = 'active', version = version + 1 WHERE id = $1`, [id], c);
      await this.audit.record({ entity: 'mfg_routing', entityId: id, action: 'release', after: { versionNo: r.version_no }, companyId, actor: who(user) }, c);
    });
    return this.routing(companyId, id);
  }
  async load(companyId: string, routingId: string, quantity: string) {
    const ops = await this.q(`SELECT o.seq, o.setup_minutes::text AS s, o.run_minutes::text AS r, w.efficiency_pct::text AS e, w.labor_rate_hour::text AS l, w.overhead_rate_hour::text AS o, w.capacity_hours_day::text AS c, o.name, w.code FROM mfg_routing_ops o JOIN mfg_work_centers w ON w.id = o.work_center_id WHERE o.routing_id = $1 AND o.company_id = $2 ORDER BY o.seq`, [routingId, companyId]);
    const res = routingLoad(ops.map((o) => ({ seq: o.seq as number, setupMinutes: o.s as string, runMinutes: o.r as string, efficiencyPct: o.e as string, laborRate: o.l as string, overheadRate: o.o as string, capacityHoursDay: o.c as string })), quantity);
    return { ...res, operations: res.operations.map((x, i) => ({ ...x, name: ops[i]!.name, workCenter: ops[i]!.code })) };
  }
  async routingLoad(companyId: string, id: string, quantity: string) {
    if (new Decimal(quantity).lte(0)) throw new BadRequestException('Quantity must be greater than zero');
    await this.routing(companyId, id); return this.load(companyId, id, quantity);
  }
}
