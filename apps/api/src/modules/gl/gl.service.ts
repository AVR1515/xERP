import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { buildTree, checkDimensions, checkParent, defaultNormal, STANDARD_US, wouldCycle, type AccountType, type PostingDims, type Side } from './gl-rules';

const dup = (e: unknown, msg: string) => { if ((e as { code?: string }).code === '23505') throw new ConflictException(msg); throw e; };
const CONTRA: Record<string, Side> = { '1250': 'credit', '1590': 'credit', '4900': 'debit' };
const ACC = 'id, code, name, parent_id, type, normal_balance, is_postable, is_control, is_fx_revalue, description, status, version';

export interface AccountInput { code: string; name: string; parentId?: string | null; type: AccountType; normalBalance?: Side; isPostable?: boolean; isControl?: boolean; isFxRevalue?: boolean; description?: string | null; status?: 'active' | 'inactive' }

@Injectable()
export class GlService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  // ---- books -----------------------------------------------------------------------
  listBooks(companyId: string) { return this.q('SELECT id, code, name, kind, currency, is_primary, status FROM gl_books WHERE company_id = $1 ORDER BY is_primary DESC, code', [companyId]); }
  async createBook(companyId: string, i: { code: string; name: string; kind: string; currency?: string; isPrimary?: boolean }) {
    const id = uuidv7();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const first = !(await c.query('SELECT 1 FROM gl_books WHERE company_id = $1', [companyId])).rowCount;
      const primary = first || !!i.isPrimary;
      if (primary) await c.query('UPDATE gl_books SET is_primary = false WHERE company_id = $1', [companyId]);
      await c.query('INSERT INTO gl_books (id, company_id, code, name, kind, currency, is_primary) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, companyId, i.code, i.name, i.kind, i.currency ?? 'USD', primary]);
      await this.audit.record({ entity: 'gl_book', entityId: id, action: 'create', after: { ...i, isPrimary: primary }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); dup(e, 'A book with that code already exists'); } finally { c.release(); }
    return (await this.listBooks(companyId)).find((b) => b.id === id);
  }
  async updateBook(companyId: string, id: string, i: { name?: string; isPrimary?: true; status?: 'active' | 'inactive' }) {
    const cur = (await this.q('SELECT id, is_primary FROM gl_books WHERE id = $1 AND company_id = $2', [id, companyId]))[0];
    if (!cur) throw new NotFoundException('Book not found');
    if (i.status === 'inactive' && cur.is_primary) throw new BadRequestException('The primary book cannot be deactivated');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      if (i.isPrimary) await c.query('UPDATE gl_books SET is_primary = false WHERE company_id = $1', [companyId]);
      await c.query('UPDATE gl_books SET name = COALESCE($2, name), status = COALESCE($3, status), is_primary = is_primary OR $4 WHERE id = $1', [id, i.name ?? null, i.status ?? null, !!i.isPrimary]);
      await this.audit.record({ entity: 'gl_book', entityId: id, action: 'update', before: cur, after: i, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return (await this.listBooks(companyId)).find((b) => b.id === id);
  }

  // ---- chart of accounts -------------------------------------------------------------
  async listAccounts(companyId: string, tree = false) {
    const rows = await this.q(`SELECT ${ACC} FROM gl_accounts WHERE company_id = $1 AND deleted_at IS NULL ORDER BY code`, [companyId]);
    return tree ? buildTree(rows) : rows;
  }
  async getAccount(companyId: string, id: string) {
    const a = (await this.q(`SELECT ${ACC} FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [id, companyId]))[0];
    if (!a) throw new NotFoundException('Account not found');
    const dims = await this.q('SELECT d.id AS dimension_id, d.code AS dimension_code, ad.requirement FROM gl_account_dimensions ad JOIN gl_dimensions d ON d.id = ad.dimension_id WHERE ad.account_id = $1 ORDER BY d.code', [id]);
    return { ...a, dimensions: dims };
  }
  private async parentOf(companyId: string) { return new Map((await this.q('SELECT id, parent_id FROM gl_accounts WHERE company_id = $1 AND deleted_at IS NULL', [companyId])).map((r) => [r.id as string, r.parent_id as string | null])); }

  private async checkTree(companyId: string, id: string | null, type: AccountType, parentId: string | null | undefined, postable: boolean) {
    if (parentId) {
      const p = (await this.q('SELECT type, is_postable, status FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [parentId, companyId]))[0];
      if (!p) throw new BadRequestException('Parent account not found');
      const err = checkParent({ type }, p); if (err) throw new BadRequestException(err);
      if (p.is_postable && !(id && (await this.q('SELECT 1 FROM gl_accounts WHERE parent_id = $1 AND deleted_at IS NULL LIMIT 1', [parentId])).length)) {
        throw new BadRequestException('A postable account cannot have children; make the parent a header account first');
      }
      if (id && wouldCycle(id, parentId, await this.parentOf(companyId))) throw new BadRequestException('That parent would create a loop');
    }
    if (postable && id && (await this.q('SELECT 1 FROM gl_accounts WHERE parent_id = $1 AND deleted_at IS NULL LIMIT 1', [id])).length) throw new BadRequestException('An account with children cannot be postable');
  }

  async createAccount(companyId: string, i: AccountInput) {
    const postable = i.isPostable ?? true;
    await this.checkTree(companyId, null, i.type, i.parentId, postable);
    const id = uuidv7();
    try {
      await this.pool.query(`INSERT INTO gl_accounts (id, company_id, code, name, parent_id, type, normal_balance, is_postable, is_control, description, status, is_fx_revalue) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id, companyId, i.code, i.name, i.parentId ?? null, i.type, i.normalBalance ?? defaultNormal(i.type), postable, i.isControl ?? false, i.description ?? null, i.status ?? 'active', i.isFxRevalue ?? false]);
    } catch (e) { dup(e, 'An account with that code already exists'); }
    const a = await this.getAccount(companyId, id);
    await this.audit.record({ entity: 'gl_account', entityId: id, action: 'create', after: a, companyId });
    return a;
  }

  async updateAccount(companyId: string, id: string, i: Partial<AccountInput> & { version: number }) {
    const before = await this.getAccount(companyId, id);
    const type = i.type ?? before.type, parentId = i.parentId === undefined ? before.parent_id : i.parentId, postable = i.isPostable ?? before.is_postable;
    await this.checkTree(companyId, id, type, parentId, postable);
    if (i.type && i.type !== before.type && (await this.q('SELECT 1 FROM gl_accounts WHERE parent_id = $1 AND deleted_at IS NULL LIMIT 1', [id])).length) throw new BadRequestException('Change the type of the children first');
    if (i.status === 'inactive' && (await this.q(`SELECT 1 FROM gl_accounts WHERE parent_id = $1 AND status = 'active' AND deleted_at IS NULL LIMIT 1`, [id])).length) throw new BadRequestException('Deactivate the child accounts first');
    try {
      const r = await this.pool.query(
        `UPDATE gl_accounts SET code = COALESCE($3, code), name = COALESCE($4, name), parent_id = $5, type = $6, normal_balance = COALESCE($7, normal_balance), is_postable = $8,
                is_control = COALESCE($9, is_control), description = COALESCE($10, description), status = COALESCE($11, status), is_fx_revalue = COALESCE($13, is_fx_revalue), version = version + 1, updated_at = now()
          WHERE id = $1 AND company_id = $2 AND version = $12 AND deleted_at IS NULL`,
        [id, companyId, i.code ?? null, i.name ?? null, parentId ?? null, type, i.normalBalance ?? (i.type ? defaultNormal(i.type) : null), postable, i.isControl ?? null, i.description ?? null, i.status ?? null, i.version, i.isFxRevalue ?? null]);
      if (!r.rowCount) throw new ConflictException('The account was modified by someone else; reload and retry');
    } catch (e) { dup(e, 'An account with that code already exists'); }
    const a = await this.getAccount(companyId, id);
    await this.audit.record({ entity: 'gl_account', entityId: id, action: 'update', before, after: a, companyId });
    return a;
  }

  async deleteAccount(companyId: string, id: string) {
    const before = await this.getAccount(companyId, id);
    if ((await this.q('SELECT 1 FROM gl_accounts WHERE parent_id = $1 AND deleted_at IS NULL LIMIT 1', [id])).length) throw new ConflictException('The account has child accounts');
    await this.pool.query('UPDATE gl_accounts SET deleted_at = now() WHERE id = $1', [id]);
    await this.audit.record({ entity: 'gl_account', entityId: id, action: 'delete', before, companyId });
  }

  async setAccountDimensions(companyId: string, id: string, rules: { dimensionId: string; requirement: 'required' | 'forbidden' }[]) {
    await this.getAccount(companyId, id);
    const ids = [...new Set(rules.map((r) => r.dimensionId))];
    if (ids.length !== rules.length) throw new BadRequestException('Duplicate dimension in rules');
    if (ids.length && (await this.q('SELECT 1 FROM gl_dimensions WHERE company_id = $1 AND id = ANY($2)', [companyId, ids])).length !== ids.length) throw new BadRequestException('Unknown dimension');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('DELETE FROM gl_account_dimensions WHERE account_id = $1', [id]);
      for (const r of rules) await c.query('INSERT INTO gl_account_dimensions (account_id, dimension_id, requirement) VALUES ($1,$2,$3)', [id, r.dimensionId, r.requirement]);
      await this.audit.record({ entity: 'gl_account', entityId: id, action: 'set_dimensions', after: rules, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.getAccount(companyId, id);
  }

  /** Idempotent: adds the standard US chart and a primary GAAP book; existing codes are left untouched. */
  async seedStandard(companyId: string) {
    const ids = new Map((await this.q('SELECT code, id FROM gl_accounts WHERE company_id = $1 AND deleted_at IS NULL', [companyId])).map((r) => [r.code as string, r.id as string]));
    let added = 0;
    for (const [code, name, type, parent, postable] of STANDARD_US) {
      if (ids.has(code)) continue;
      const id = uuidv7();
      await this.pool.query(`INSERT INTO gl_accounts (id, company_id, code, name, parent_id, type, normal_balance, is_postable) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, companyId, code, name, parent ? ids.get(parent) ?? null : null, type, CONTRA[code] ?? defaultNormal(type), postable]);
      ids.set(code, id); added++;
    }
    let book = false;
    if (!(await this.q('SELECT 1 FROM gl_books WHERE company_id = $1', [companyId])).length) { await this.createBook(companyId, { code: 'GAAP', name: 'US GAAP (primary)', kind: 'gaap', isPrimary: true }); book = true; }
    await this.audit.record({ entity: 'gl_account', entityId: companyId, action: 'seed_standard', after: { added, book }, companyId });
    return { added, bookCreated: book };
  }

  // ---- dimensions --------------------------------------------------------------------
  listDimensions(companyId: string) { return this.q(`SELECT d.id, d.code, d.name, d.status, COALESCE(json_agg(json_build_object('id', v.id, 'code', v.code, 'name', v.name, 'status', v.status) ORDER BY v.code) FILTER (WHERE v.id IS NOT NULL), '[]') AS "values" FROM gl_dimensions d LEFT JOIN gl_dimension_values v ON v.dimension_id = d.id WHERE d.company_id = $1 GROUP BY d.id ORDER BY d.code`, [companyId]); }
  async createDimension(companyId: string, i: { code: string; name: string }) {
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO gl_dimensions (id, company_id, code, name) VALUES ($1,$2,$3,$4)', [id, companyId, i.code, i.name]); } catch (e) { dup(e, 'A dimension with that code already exists'); }
    await this.audit.record({ entity: 'gl_dimension', entityId: id, action: 'create', after: i, companyId });
    return (await this.listDimensions(companyId)).find((d) => d.id === id);
  }
  async addDimensionValue(companyId: string, dimensionId: string, i: { code: string; name: string }) {
    if (!(await this.q('SELECT 1 FROM gl_dimensions WHERE id = $1 AND company_id = $2', [dimensionId, companyId])).length) throw new NotFoundException('Dimension not found');
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO gl_dimension_values (id, company_id, dimension_id, code, name) VALUES ($1,$2,$3,$4,$5)', [id, companyId, dimensionId, i.code, i.name]); } catch (e) { dup(e, 'A value with that code already exists in this dimension'); }
    await this.audit.record({ entity: 'gl_dimension_value', entityId: id, action: 'create', after: { dimensionId, ...i }, companyId });
    return (await this.listDimensions(companyId)).find((d) => d.id === dimensionId);
  }
  async setDimensionValueStatus(companyId: string, valueId: string, status: 'active' | 'inactive') {
    const r = await this.pool.query('UPDATE gl_dimension_values SET status = $3 WHERE id = $1 AND company_id = $2 RETURNING dimension_id', [valueId, companyId, status]);
    if (!r.rowCount) throw new NotFoundException('Value not found');
    await this.audit.record({ entity: 'gl_dimension_value', entityId: valueId, action: 'update', after: { status }, companyId });
    return { ok: true };
  }

  // ---- cost centers ------------------------------------------------------------------
  async listCostCenters(companyId: string, tree = false) { const r = await this.q('SELECT id, code, name, parent_id, status FROM gl_cost_centers WHERE company_id = $1 AND deleted_at IS NULL ORDER BY code', [companyId]); return tree ? buildTree(r) : r; }
  async createCostCenter(companyId: string, i: { code: string; name: string; parentId?: string | null }) {
    if (i.parentId && !(await this.q('SELECT 1 FROM gl_cost_centers WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.parentId, companyId])).length) throw new BadRequestException('Parent cost center not found');
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO gl_cost_centers (id, company_id, code, name, parent_id) VALUES ($1,$2,$3,$4,$5)', [id, companyId, i.code, i.name, i.parentId ?? null]); } catch (e) { dup(e, 'A cost center with that code already exists'); }
    await this.audit.record({ entity: 'gl_cost_center', entityId: id, action: 'create', after: i, companyId });
    return (await this.listCostCenters(companyId)).find((c) => c.id === id);
  }
  async updateCostCenter(companyId: string, id: string, i: { name?: string; parentId?: string | null; status?: 'active' | 'inactive' }) {
    const cur = (await this.q('SELECT id, name, parent_id, status FROM gl_cost_centers WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId]))[0];
    if (!cur) throw new NotFoundException('Cost center not found');
    const parentId = i.parentId === undefined ? cur.parent_id : i.parentId;
    if (parentId) {
      if (!(await this.q('SELECT 1 FROM gl_cost_centers WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [parentId, companyId])).length) throw new BadRequestException('Parent cost center not found');
      const map = new Map((await this.q('SELECT id, parent_id FROM gl_cost_centers WHERE company_id = $1 AND deleted_at IS NULL', [companyId])).map((r) => [r.id as string, r.parent_id as string | null]));
      if (wouldCycle(id, parentId, map)) throw new BadRequestException('That parent would create a loop');
    }
    await this.pool.query('UPDATE gl_cost_centers SET name = COALESCE($3, name), parent_id = $4, status = COALESCE($5, status) WHERE id = $1 AND company_id = $2', [id, companyId, i.name ?? null, parentId, i.status ?? null]);
    await this.audit.record({ entity: 'gl_cost_center', entityId: id, action: 'update', before: cur, after: i, companyId });
    return (await this.listCostCenters(companyId)).find((c) => c.id === id);
  }

  // ---- funds -------------------------------------------------------------------------
  listFunds(companyId: string) { return this.q('SELECT id, code, name, restriction, purpose, valid_from, valid_to, status FROM gl_funds WHERE company_id = $1 ORDER BY code', [companyId]); }
  async createFund(companyId: string, i: { code: string; name: string; restriction?: string; purpose?: string | null; validFrom?: string | null; validTo?: string | null }) {
    if (i.validFrom && i.validTo && i.validTo < i.validFrom) throw new BadRequestException('validTo cannot be before validFrom');
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO gl_funds (id, company_id, code, name, restriction, purpose, valid_from, valid_to) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, i.code, i.name, i.restriction ?? 'unrestricted', i.purpose ?? null, i.validFrom ?? null, i.validTo ?? null]); } catch (e) { dup(e, 'A fund with that code already exists'); }
    await this.audit.record({ entity: 'gl_fund', entityId: id, action: 'create', after: i, companyId });
    return (await this.listFunds(companyId)).find((f) => f.id === id);
  }
  async setFundStatus(companyId: string, id: string, status: 'active' | 'inactive') {
    const r = await this.pool.query('UPDATE gl_funds SET status = $3 WHERE id = $1 AND company_id = $2', [id, companyId, status]);
    if (!r.rowCount) throw new NotFoundException('Fund not found');
    await this.audit.record({ entity: 'gl_fund', entityId: id, action: 'update', after: { status }, companyId });
    return (await this.listFunds(companyId)).find((f) => f.id === id);
  }

  // ---- posting-line validation (used by journal entries, T3.3) ---------------------------
  /** Checks an account + analytical coordinates for one posting line on `date`; returns every problem found. */
  async validateLine(companyId: string, accountId: string, dims: PostingDims, date?: string, manual = false): Promise<string[]> {
    const acc = (await this.q('SELECT is_postable, is_control, status FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [accountId, companyId]))[0];
    if (!acc) return ['Account not found'];
    const errors: string[] = [];
    if (!acc.is_postable) errors.push('Header accounts cannot be posted to');
    if (acc.status !== 'active') errors.push('Account is inactive');
    if (manual && acc.is_control) errors.push('Control accounts only accept postings from their subledger');
    if (dims.costCenterId && !(await this.q(`SELECT 1 FROM gl_cost_centers WHERE id = $1 AND company_id = $2 AND status = 'active' AND deleted_at IS NULL`, [dims.costCenterId, companyId])).length) errors.push('Cost center not found or inactive');
    if (dims.fundId) {
      const f = (await this.q('SELECT status, valid_from, valid_to FROM gl_funds WHERE id = $1 AND company_id = $2', [dims.fundId, companyId]))[0];
      if (!f || f.status !== 'active') errors.push('Fund not found or inactive');
      else if (date) {
        const d = (v: Date | null) => (v ? v.toISOString().slice(0, 10) : null);
        if ((d(f.valid_from) && date < d(f.valid_from)!) || (d(f.valid_to) && date > d(f.valid_to)!)) errors.push('Posting date is outside the fund validity period');
      }
    }
    for (const [dimCode, valCode] of Object.entries(dims.dimensions ?? {})) {
      const ok = (await this.q(`SELECT 1 FROM gl_dimension_values v JOIN gl_dimensions d ON d.id = v.dimension_id WHERE v.company_id = $1 AND lower(d.code) = lower($2) AND lower(v.code) = lower($3) AND v.status = 'active' AND d.status = 'active'`, [companyId, dimCode, valCode])).length;
      if (!ok) errors.push(`Dimension value ${dimCode}=${valCode} not found or inactive`);
    }
    const rules = (await this.q('SELECT d.code AS "dimensionCode", ad.requirement FROM gl_account_dimensions ad JOIN gl_dimensions d ON d.id = ad.dimension_id WHERE ad.account_id = $1', [accountId])) as { dimensionCode: string; requirement: 'required' | 'forbidden' }[];
    const given = Object.fromEntries(Object.entries(dims.dimensions ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    errors.push(...checkDimensions(rules, { dimensions: Object.fromEntries(rules.map((r) => [r.dimensionCode, given[r.dimensionCode.toLowerCase()] ?? ''])) }));
    return errors;
  }
}
