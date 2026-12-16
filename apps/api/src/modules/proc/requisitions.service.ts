import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';
import { ApprovalsService, type Decision } from '../workflow/approvals.service';
import { CANCELLABLE, EDITABLE, lineAmount, submitErrors, total, type ReqLineIn } from './requisition-rules';

export const REQ_ENTITY = 'proc_requisition';
export interface ReqInput { departmentId?: string | null; requestDate?: string; requiredDate?: string | null; justification?: string | null; lines: ReqLineIn[] }
const COLS = `r.id, r.number, r.status, r.requester_id, u.email AS requester_email, r.department_id, d.name AS department_name, r.request_date, r.required_date, r.currency, r.justification, r.total, r.approval_id, r.approved_at, r.version, r.created_at`;
const FROM = `FROM proc_requisitions r LEFT JOIN iam_users u ON u.id = r.requester_id LEFT JOIN org_departments d ON d.id = r.department_id`;
const day = (v: Date | string) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class RequisitionsService implements OnModuleInit {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService, private readonly approvals: ApprovalsService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  onModuleInit() { this.approvals.onDecision((d) => this.onDecision(d)); }

  private async onDecision(d: Decision) {
    if (d.entityType !== REQ_ENTITY) return;
    const to = d.status === 'approved' ? 'approved' : d.status === 'rejected' ? 'rejected' : null;
    if (!to) return; // cancellation is handled by cancel()
    const r = await this.pool.query(`UPDATE proc_requisitions SET status = $3, approved_at = CASE WHEN $3 = 'approved' THEN now() ELSE NULL END, version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND status = 'pending_approval'`, [d.entityId, d.companyId, to]);
    if (r.rowCount) await this.audit.record({ entity: REQ_ENTITY, entityId: d.entityId, action: `approval_${to}`, after: { requestId: d.requestId }, companyId: d.companyId, actor: d.decidedBy ? { id: d.decidedBy, email: '' } : null });
  }

  async list(companyId: string, f: { status?: string; mine?: string; q?: string }) {
    const where = ['r.company_id = $1', 'r.deleted_at IS NULL']; const p: unknown[] = [companyId];
    if (f.status) { p.push(f.status); where.push(`r.status = $${p.length}`); }
    if (f.mine) { p.push(f.mine); where.push(`r.requester_id = $${p.length}`); }
    if (f.q) { p.push(`%${f.q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(r.number ILIKE $${p.length} OR r.justification ILIKE $${p.length})`); }
    return this.q(`SELECT ${COLS}, (SELECT count(*)::int FROM proc_requisition_lines l WHERE l.requisition_id = r.id) AS line_count ${FROM} WHERE ${where.join(' AND ')} ORDER BY r.request_date DESC, r.created_at DESC LIMIT 500`, p);
  }
  async get(companyId: string, id: string, db: Pick<Pool, 'query'> = this.pool) {
    const h = (await db.query(`SELECT ${COLS} ${FROM} WHERE r.id = $1 AND r.company_id = $2 AND r.deleted_at IS NULL`, [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Requisition not found');
    const lines = (await db.query(`SELECT l.id, l.line_no, l.product_id, p.sku, l.description, l.qty, l.uom_id, um.code AS uom, l.est_unit_price, l.est_amount, l.suggested_vendor_id, v.legal_name AS vendor_name, l.warehouse_id, l.account_id, l.needed_by, l.ordered_qty
      FROM proc_requisition_lines l LEFT JOIN md_products p ON p.id = l.product_id LEFT JOIN md_uoms um ON um.id = l.uom_id LEFT JOIN md_parties v ON v.id = l.suggested_vendor_id
      WHERE l.requisition_id = $1 ORDER BY l.line_no`, [id])).rows;
    return { ...h, lines };
  }

  private async nextNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'PROC_REQ', date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'PROC_REQ', format: 'PR-{YYYY}-{N:5}', reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'PROC_REQ', date, c);
    }
  }

  /** Validates references and computes line amounts; returns rows ready to insert. */
  private async prepareLines(c: PoolClient, companyId: string, lines: ReqLineIn[]) {
    if (!lines.length) throw new BadRequestException('Add at least one line');
    const out: { l: ReqLineIn; description: string; uomId: string | null; amount: string }[] = [];
    for (const l of lines) {
      let description = l.description?.trim() ?? ''; let uomId = l.uomId ?? null;
      if (l.productId) {
        const p = (await c.query('SELECT name, base_uom_id, is_purchasable, status FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [l.productId, companyId])).rows[0];
        if (!p) throw new BadRequestException('Unknown product');
        if (!p.is_purchasable || p.status !== 'active') throw new BadRequestException(`${p.name} is not available for purchase`);
        description = description || p.name; uomId = uomId ?? p.base_uom_id;
      }
      if (!description) throw new BadRequestException('Each line needs a product or a description');
      if (l.suggestedVendorId && !(await c.query('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [l.suggestedVendorId, companyId])).rowCount) throw new BadRequestException('Unknown vendor');
      if (l.warehouseId && !(await c.query('SELECT 1 FROM inv_warehouses WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [l.warehouseId, companyId])).rowCount) throw new BadRequestException('Unknown warehouse');
      if (l.accountId && !(await c.query(`SELECT 1 FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL AND is_postable AND status = 'active'`, [l.accountId, companyId])).rowCount) throw new BadRequestException('Unknown or non-postable account');
      out.push({ l, description, uomId, amount: lineAmount(l.qty, l.estUnitPrice ?? '0') });
    }
    return out;
  }
  private async writeLines(c: PoolClient, companyId: string, id: string, rows: Awaited<ReturnType<RequisitionsService['prepareLines']>>) {
    await c.query('DELETE FROM proc_requisition_lines WHERE requisition_id = $1', [id]);
    let n = 0;
    for (const r of rows) {
      await c.query(`INSERT INTO proc_requisition_lines (id, requisition_id, company_id, line_no, product_id, description, qty, uom_id, est_unit_price, est_amount, suggested_vendor_id, warehouse_id, account_id, needed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [uuidv7(), id, companyId, ++n, r.l.productId ?? null, r.description, r.l.qty, r.uomId, r.l.estUnitPrice ?? '0', r.amount, r.l.suggestedVendorId ?? null, r.l.warehouseId ?? null, r.l.accountId ?? null, r.l.neededBy ?? null]);
    }
    await c.query('UPDATE proc_requisitions SET total = $2 WHERE id = $1', [id, total(rows.map((r) => r.amount))]);
  }

  async create(companyId: string, user: AuthUser, i: ReqInput) {
    const id = uuidv7();
    await this.tx(async (c) => {
      const date = i.requestDate ?? today();
      const cur = (await c.query('SELECT base_currency FROM org_companies WHERE id = $1', [companyId])).rows[0].base_currency as string;
      if (i.departmentId && !(await c.query('SELECT 1 FROM org_departments WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.departmentId, companyId])).rowCount) throw new BadRequestException('Unknown department');
      const rows = await this.prepareLines(c, companyId, i.lines);
      const number = await this.nextNumber(companyId, date, c);
      await c.query('INSERT INTO proc_requisitions (id, company_id, number, requester_id, department_id, request_date, required_date, currency, justification, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$4)', [id, companyId, number, user.id, i.departmentId ?? null, date, i.requiredDate ?? null, cur, i.justification ?? null]);
      await this.writeLines(c, companyId, id, rows);
      await this.audit.record({ entity: REQ_ENTITY, entityId: id, action: 'create', after: { number, total: total(rows.map((r) => r.amount)) }, companyId, actor: { id: user.id, email: user.email } }, c);
    });
    return this.get(companyId, id);
  }

  private async lock(c: PoolClient, companyId: string, id: string) {
    const h = (await c.query('SELECT id, number, status, requester_id, version, approval_id FROM proc_requisitions WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Requisition not found');
    return h as { id: string; number: string; status: string; requester_id: string; version: number; approval_id: string | null };
  }
  private own(h: { requester_id: string }, user: AuthUser, canManageAll: boolean) {
    if (h.requester_id !== user.id && !canManageAll) throw new ForbiddenException('Only the requester can change this requisition');
  }

  async update(companyId: string, user: AuthUser, id: string, i: Partial<ReqInput> & { version: number }, canManageAll = false) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      this.own(h, user, canManageAll);
      if (!EDITABLE.includes(h.status)) throw new ConflictException(`A ${h.status.replace('_', ' ')} requisition cannot be edited`);
      if (h.version !== i.version) throw new ConflictException('The requisition was changed by someone else');
      if (i.departmentId && !(await c.query('SELECT 1 FROM org_departments WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.departmentId, companyId])).rowCount) throw new BadRequestException('Unknown department');
      const sets = ['version = version + 1', 'updated_at = now()', "status = 'draft'", 'approval_id = NULL']; const p: unknown[] = [id];
      const set = (col: string, v: unknown) => { p.push(v); sets.push(`${col} = $${p.length}`); };
      if (i.departmentId !== undefined) set('department_id', i.departmentId);
      if (i.requestDate !== undefined) set('request_date', i.requestDate);
      if (i.requiredDate !== undefined) set('required_date', i.requiredDate);
      if (i.justification !== undefined) set('justification', i.justification);
      await c.query(`UPDATE proc_requisitions SET ${sets.join(', ')} WHERE id = $1`, p);
      if (i.lines) await this.writeLines(c, companyId, id, await this.prepareLines(c, companyId, i.lines));
      await this.audit.record({ entity: REQ_ENTITY, entityId: id, action: 'update', after: { number: h.number }, companyId, actor: { id: user.id, email: user.email } }, c);
    });
    return this.get(companyId, id);
  }

  /** Validates and routes the requisition through approval; with no matching policy it is approved at once. */
  async submit(companyId: string, user: AuthUser, id: string, canManageAll = false) {
    const r = await this.get(companyId, id);
    this.own(r, user, canManageAll);
    if (!EDITABLE.includes(r.status)) throw new ConflictException(`A ${r.status.replace('_', ' ')} requisition cannot be submitted`);
    const errors = submitErrors(r.lines, r.required_date ? day(r.required_date) : null, today());
    if (errors.length) throw new BadRequestException(errors);
    const amount = String(r.total);
    const policy = (await this.q(`SELECT 1 FROM wf_policies WHERE company_id = $1 AND entity_type = $2 AND active AND ($3::numeric >= COALESCE(min_amount, $3::numeric)) AND ($3::numeric <= COALESCE(max_amount, $3::numeric)) LIMIT 1`, [companyId, REQ_ENTITY, amount]))[0];
    if (!policy) {
      await this.pool.query(`UPDATE proc_requisitions SET status = 'approved', approved_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await this.audit.record({ entity: REQ_ENTITY, entityId: id, action: 'submit', after: { approval: 'not required' }, companyId, actor: { id: user.id, email: user.email } });
      return this.get(companyId, id);
    }
    await this.pool.query(`UPDATE proc_requisitions SET status = 'pending_approval', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    try {
      const req = await this.approvals.submit(companyId, user, { entityType: REQ_ENTITY, entityId: id, amount, summary: `Requisition ${r.number}` });
      await this.pool.query('UPDATE proc_requisitions SET approval_id = $2 WHERE id = $1', [id, req.id]);
    } catch (e) {
      await this.pool.query('UPDATE proc_requisitions SET status = $2, version = version + 1 WHERE id = $1', [id, r.status]);
      throw e;
    }
    await this.audit.record({ entity: REQ_ENTITY, entityId: id, action: 'submit', after: { approval: 'requested' }, companyId, actor: { id: user.id, email: user.email } });
    return this.get(companyId, id);
  }

  async cancel(companyId: string, user: AuthUser, id: string, reason: string | undefined, canManageAll = false) {
    const h = await this.tx((c) => this.lock(c, companyId, id));
    this.own(h, user, canManageAll);
    if (!CANCELLABLE.includes(h.status)) throw new ConflictException(`A ${h.status.replace('_', ' ')} requisition cannot be cancelled`);
    const used = (await this.q('SELECT 1 FROM proc_requisition_lines WHERE requisition_id = $1 AND ordered_qty > 0 LIMIT 1', [id])).length;
    if (used) throw new ConflictException('Part of this requisition has already been ordered');
    if (h.status === 'pending_approval' && h.approval_id) {
      // Only the requester of the approval request may cancel it; a manager cancelling someone else's falls back to closing it directly.
      await this.approvals.cancel(companyId, user, h.approval_id, reason).catch(() => undefined);
    }
    await this.pool.query(`UPDATE proc_requisitions SET status = 'cancelled', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
    await this.audit.record({ entity: REQ_ENTITY, entityId: id, action: 'cancel', after: { reason: reason ?? null }, companyId, actor: { id: user.id, email: user.email } });
    return this.get(companyId, id);
  }
}
