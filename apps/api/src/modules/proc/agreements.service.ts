import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { NumberingService } from '../platform/numbering.service';

export const AGR_ENTITY = 'proc_agreement';
export interface AgrInput { vendorId: string; startDate: string; endDate: string; totalLimit?: string | null; paymentTermsId?: string | null; notes?: string | null; lines: { productId: string; unitPrice: string; maxQty?: string | null }[] }
const today = () => new Date().toISOString().slice(0, 10);
const day = (v: Date | string) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));

@Injectable()
export class AgreementsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly numbering: NumberingService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }
  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
    finally { c.release(); }
  }
  private who(u: AuthUser) { return { id: u.id, email: u.email }; }
  private async nextNumber(companyId: string, date: string, c: PoolClient) {
    try { return await this.numbering.allocate(companyId, 'PROC_AGR', date, c); }
    catch (e) {
      if (!(e instanceof NotFoundException)) throw e;
      await this.numbering.create(companyId, { docType: 'PROC_AGR', format: 'BPA-{YYYY}-{N:4}', reset: 'yearly', gapless: false }).catch((x) => { if (!(x instanceof ConflictException)) throw x; });
      return this.numbering.allocate(companyId, 'PROC_AGR', date, c);
    }
  }
  /** An active agreement past its end date is reported as expired. */
  private view<T extends { status: string; end_date: Date | string }>(a: T) { return { ...a, effective_status: a.status === 'active' && day(a.end_date) < today() ? 'expired' : a.status }; }

  async list(companyId: string, f: { status?: string; vendorId?: string }) {
    const where = ['a.company_id = $1', 'a.deleted_at IS NULL']; const p: unknown[] = [companyId];
    if (f.status) { p.push(f.status); where.push(`a.status = $${p.length}`); }
    if (f.vendorId) { p.push(f.vendorId); where.push(`a.vendor_id = $${p.length}`); }
    return (await this.q(`SELECT a.id, a.number, a.status, a.vendor_id, v.legal_name AS vendor_name, a.start_date, a.end_date, a.currency, a.total_limit, a.released_amount, a.version FROM proc_agreements a JOIN md_parties v ON v.id = a.vendor_id WHERE ${where.join(' AND ')} ORDER BY a.start_date DESC, a.number DESC LIMIT 500`, p)).map((a) => this.view(a));
  }
  async get(companyId: string, id: string) {
    const h = (await this.q(`SELECT a.id, a.number, a.status, a.vendor_id, v.legal_name AS vendor_name, a.start_date, a.end_date, a.currency, a.total_limit, a.released_amount, a.payment_terms_id, a.notes, a.version FROM proc_agreements a JOIN md_parties v ON v.id = a.vendor_id WHERE a.id = $1 AND a.company_id = $2 AND a.deleted_at IS NULL`, [id, companyId]))[0];
    if (!h) throw new NotFoundException('Agreement not found');
    const lines = await this.q(`SELECT l.id, l.line_no, l.product_id, p.sku, p.name AS product_name, l.unit_price, l.max_qty, l.released_qty, CASE WHEN l.max_qty IS NULL THEN NULL ELSE l.max_qty - l.released_qty END AS remaining_qty FROM proc_agreement_lines l JOIN md_products p ON p.id = l.product_id WHERE l.agreement_id = $1 ORDER BY l.line_no`, [id]);
    const releases = await this.q(`SELECT o.id, o.number, o.status, o.order_date, o.total FROM proc_purchase_orders o WHERE o.agreement_id = $1 AND o.deleted_at IS NULL ORDER BY o.order_date DESC, o.number DESC`, [id]);
    return { ...this.view(h), lines, releases, remaining_amount: h.total_limit === null ? null : (Number(h.total_limit) - Number(h.released_amount)).toFixed(2) };
  }

  private async writeLines(c: PoolClient, companyId: string, id: string, lines: AgrInput['lines']) {
    if (!lines.length) throw new BadRequestException('Add at least one line');
    if (new Set(lines.map((l) => l.productId)).size !== lines.length) throw new BadRequestException('A product can only appear once');
    for (const l of lines) if (!(await c.query('SELECT 1 FROM md_products WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [l.productId, companyId])).rowCount) throw new BadRequestException('Unknown product');
    await c.query('DELETE FROM proc_agreement_lines WHERE agreement_id = $1', [id]);
    let n = 0;
    for (const l of lines) await c.query('INSERT INTO proc_agreement_lines (id, agreement_id, company_id, line_no, product_id, unit_price, max_qty) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uuidv7(), id, companyId, ++n, l.productId, l.unitPrice, l.maxQty ?? null]);
  }

  async create(companyId: string, user: AuthUser, i: AgrInput) {
    if (i.endDate < i.startDate) throw new BadRequestException('The end date is before the start date');
    const id = uuidv7();
    await this.tx(async (c) => {
      if (!(await c.query('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND is_supplier AND deleted_at IS NULL', [i.vendorId, companyId])).rowCount) throw new BadRequestException('Unknown vendor');
      const cur = (await c.query('SELECT base_currency FROM org_companies WHERE id = $1', [companyId])).rows[0].base_currency as string;
      const number = await this.nextNumber(companyId, i.startDate, c);
      await c.query('INSERT INTO proc_agreements (id, company_id, number, vendor_id, start_date, end_date, currency, total_limit, payment_terms_id, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [id, companyId, number, i.vendorId, i.startDate, i.endDate, cur, i.totalLimit ?? null, i.paymentTermsId ?? null, i.notes ?? null, user.id]);
      await this.writeLines(c, companyId, id, i.lines);
      await this.audit.record({ entity: AGR_ENTITY, entityId: id, action: 'create', after: { number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }

  private async lock(c: PoolClient, companyId: string, id: string) {
    const h = (await c.query('SELECT id, number, status, version FROM proc_agreements WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL FOR UPDATE', [id, companyId])).rows[0];
    if (!h) throw new NotFoundException('Agreement not found');
    return h as { id: string; number: string; status: string; version: number };
  }

  async update(companyId: string, user: AuthUser, id: string, i: Partial<Omit<AgrInput, 'vendorId'>> & { version: number }) {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (h.status !== 'draft') throw new ConflictException('Only a draft agreement can be edited');
      if (h.version !== i.version) throw new ConflictException('The agreement was changed by someone else');
      const sets = ['version = version + 1', 'updated_at = now()']; const p: unknown[] = [id];
      const set = (col: string, v: unknown) => { p.push(v); sets.push(`${col} = $${p.length}`); };
      if (i.startDate !== undefined) set('start_date', i.startDate);
      if (i.endDate !== undefined) set('end_date', i.endDate);
      if (i.totalLimit !== undefined) set('total_limit', i.totalLimit);
      if (i.paymentTermsId !== undefined) set('payment_terms_id', i.paymentTermsId);
      if (i.notes !== undefined) set('notes', i.notes);
      try { await c.query(`UPDATE proc_agreements SET ${sets.join(', ')} WHERE id = $1`, p); } catch (e) { if ((e as { code?: string }).code === '23514') throw new BadRequestException('The end date is before the start date'); throw e; }
      if (i.lines) await this.writeLines(c, companyId, id, i.lines);
      await this.audit.record({ entity: AGR_ENTITY, entityId: id, action: 'update', after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }

  async setStatus(companyId: string, user: AuthUser, id: string, to: 'active' | 'closed') {
    await this.tx(async (c) => {
      const h = await this.lock(c, companyId, id);
      if (to === 'active' && h.status !== 'draft') throw new ConflictException(`A ${h.status} agreement cannot be activated`);
      if (to === 'closed' && h.status !== 'active') throw new ConflictException(`A ${h.status} agreement cannot be closed`);
      await c.query('UPDATE proc_agreements SET status = $2, version = version + 1, updated_at = now() WHERE id = $1', [id, to]);
      await this.audit.record({ entity: AGR_ENTITY, entityId: id, action: to === 'active' ? 'activate' : 'close', after: { number: h.number }, companyId, actor: this.who(user) }, c);
    });
    return this.get(companyId, id);
  }
}
