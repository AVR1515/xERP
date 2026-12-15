import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { LicenseService } from '../licensing/license.service';
import type { AuthUser } from '../iam/iam.service';

export type Table = 'org_legal_entities' | 'org_branches' | 'org_departments';

interface Spec {
  entity: string;
  table: Table;
  columns: string[]; // writable columns (snake_case)
  select: string;
}

const SPECS = {
  legalEntity: { entity: 'legal_entity', table: 'org_legal_entities', columns: ['legal_name', 'tax_id', 'country', 'state', 'status'], select: 'id, legal_name, tax_id, country, state, status, version, created_at' },
  branch: { entity: 'branch', table: 'org_branches', columns: ['legal_entity_id', 'code', 'name', 'address', 'status'], select: 'id, legal_entity_id, code, name, address, status, version, created_at' },
  department: { entity: 'department', table: 'org_departments', columns: ['parent_id', 'code', 'name', 'status'], select: 'id, parent_id, code, name, status, version, created_at' },
} satisfies Record<string, Spec>;

export type SpecKey = keyof typeof SPECS;

const COMPANY_SELECT = 'id, code, name, base_currency, country, timezone, fiscal_year_start_month, status, version, created_at';

const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * Every query on company-owned tables carries `company_id = $companyId`, taken from the validated
 * X-Company-Id context, never from the request body. This is what keeps companies isolated.
 */
@Injectable()
export class OrgService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly license: LicenseService) {}

  // ---- companies ----------------------------------------------------------------

  async listCompanies(user: AuthUser) {
    const { rows } = await this.pool.query(
      `SELECT ${COMPANY_SELECT} FROM org_companies WHERE deleted_at IS NULL AND ($1::boolean OR id = ANY($2::uuid[])) ORDER BY name`,
      [user.companyAccess === 'all', user.companyAccess === 'all' ? [] : user.companyAccess],
    );
    return rows;
  }

  async getCompany(companyId: string) {
    const { rows } = await this.pool.query(`SELECT ${COMPANY_SELECT} FROM org_companies WHERE id = $1 AND deleted_at IS NULL`, [companyId]);
    if (!rows[0]) throw new NotFoundException('Company not found');
    return rows[0];
  }

  async createCompany(user: AuthUser, input: { code: string; name: string; baseCurrency?: string; country?: string; timezone?: string; fiscalYearStartMonth?: number }) {
    if (user.companyAccess !== 'all') throw new ForbiddenException('Creating companies requires instance-wide access');
    await this.license.assertCompanyCapacity();
    const id = uuidv7();
    try {
      await this.pool.query(
        `INSERT INTO org_companies (id, code, name, base_currency, country, timezone, fiscal_year_start_month)
         VALUES ($1, $2, $3, COALESCE($4, 'USD'), COALESCE($5, 'US'), COALESCE($6, 'America/New_York'), COALESCE($7, 1))`,
        [id, input.code, input.name, input.baseCurrency ?? null, input.country ?? null, input.timezone ?? null, input.fiscalYearStartMonth ?? null],
      );
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('Company code already exists');
      if ((e as { code?: string }).code === '23503') throw new BadRequestException('Unknown base currency');
      throw e;
    }
    const created = await this.getCompany(id);
    await this.audit.record({ entity: 'company', entityId: id, action: 'create', after: created, companyId: id });
    return created;
  }

  async updateCompany(companyId: string, patch: { name?: string; baseCurrency?: string; timezone?: string; fiscalYearStartMonth?: number; status?: 'active' | 'inactive'; version: number }) {
    const before = await this.getCompany(companyId);
    const r = await this.pool
      .query(
      `UPDATE org_companies SET name = COALESCE($2, name), base_currency = COALESCE($3, base_currency), timezone = COALESCE($4, timezone),
         fiscal_year_start_month = COALESCE($5, fiscal_year_start_month), status = COALESCE($6, status), version = version + 1, updated_at = now()
       WHERE id = $1 AND version = $7 AND deleted_at IS NULL`,
      [companyId, patch.name ?? null, patch.baseCurrency ?? null, patch.timezone ?? null, patch.fiscalYearStartMonth ?? null, patch.status ?? null, patch.version],
      )
      .catch((e: { code?: string }) => {
        if (e.code === '23503') throw new BadRequestException('Unknown base currency');
        throw e;
      });
    if (!r.rowCount) throw new ConflictException('The company was modified by someone else; reload and retry');
    const after = await this.getCompany(companyId);
    await this.audit.record({ entity: 'company', entityId: companyId, action: 'update', before, after, companyId });
    return after;
  }

  // ---- structure (legal entities, branches, departments) -------------------------

  list(key: SpecKey, companyId: string) {
    const s = SPECS[key];
    return this.pool.query(`SELECT ${s.select} FROM ${s.table} WHERE company_id = $1 AND deleted_at IS NULL ORDER BY created_at`, [companyId]).then((r) => r.rows);
  }

  async get(key: SpecKey, companyId: string, id: string) {
    const s = SPECS[key];
    const { rows } = await this.pool.query(`SELECT ${s.select} FROM ${s.table} WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [id, companyId]);
    if (!rows[0]) throw new NotFoundException(`${s.entity} not found`);
    return rows[0];
  }

  /** Rejects references (legal entity, parent department) that belong to another company. */
  private async assertSameCompany(table: Table, id: string | null | undefined, companyId: string, label: string) {
    if (!id) return;
    const r = await this.pool.query(`SELECT 1 FROM ${table} WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [id, companyId]);
    if (!r.rowCount) throw new BadRequestException(`${label} does not exist in this company`);
  }

  private async checkRefs(key: SpecKey, companyId: string, data: Record<string, unknown>) {
    if (key === 'branch') await this.assertSameCompany('org_legal_entities', data.legal_entity_id as string | undefined, companyId, 'legalEntityId');
    if (key === 'department') await this.assertSameCompany('org_departments', data.parent_id as string | undefined, companyId, 'parentId');
  }

  async create(key: SpecKey, companyId: string, input: Record<string, unknown>) {
    const s = SPECS[key];
    const data = Object.fromEntries(Object.entries(input).map(([k, v]) => [snake(k), v]).filter(([k]) => s.columns.includes(k as string)));
    await this.checkRefs(key, companyId, data);
    const cols = Object.keys(data);
    const id = uuidv7();
    try {
      await this.pool.query(
        `INSERT INTO ${s.table} (id, company_id${cols.map((c) => `, ${c}`).join('')}) VALUES ($1, $2${cols.map((_, i) => `, $${i + 3}`).join('')})`,
        [id, companyId, ...cols.map((c) => data[c])],
      );
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('Code already exists in this company');
      throw e;
    }
    const created = await this.get(key, companyId, id);
    await this.audit.record({ entity: s.entity, entityId: id, action: 'create', after: created, companyId });
    return created;
  }

  async update(key: SpecKey, companyId: string, id: string, input: Record<string, unknown> & { version: number }) {
    const s = SPECS[key];
    const before = await this.get(key, companyId, id);
    const { version, ...rest } = input;
    const data = Object.fromEntries(Object.entries(rest).map(([k, v]) => [snake(k), v]).filter(([k, v]) => s.columns.includes(k as string) && v !== undefined));
    await this.checkRefs(key, companyId, data);
    if (key === 'department' && data.parent_id === id) throw new BadRequestException('A department cannot be its own parent');
    const cols = Object.keys(data);
    const sets = cols.map((c, i) => `${c} = $${i + 4}`).concat(['version = version + 1', 'updated_at = now()']);
    const r = await this.pool.query(
      `UPDATE ${s.table} SET ${sets.join(', ')} WHERE id = $1 AND company_id = $2 AND version = $3 AND deleted_at IS NULL`,
      [id, companyId, version, ...cols.map((c) => data[c])],
    );
    if (!r.rowCount) throw new ConflictException('Modified by someone else; reload and retry');
    const after = await this.get(key, companyId, id);
    await this.audit.record({ entity: s.entity, entityId: id, action: 'update', before, after, companyId });
    return after;
  }

  async remove(key: SpecKey, companyId: string, id: string) {
    const s = SPECS[key];
    const before = await this.get(key, companyId, id);
    await this.pool.query(`UPDATE ${s.table} SET deleted_at = now(), version = version + 1 WHERE id = $1 AND company_id = $2`, [id, companyId]);
    await this.audit.record({ entity: s.entity, entityId: id, action: 'delete', before, companyId });
  }
}
