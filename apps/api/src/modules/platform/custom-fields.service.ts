import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { checkValue, validateConfig, type FieldConfig, type FieldDef, type FieldType } from './custom-fields';

interface DefRow extends FieldDef { id: string; entity_type: string; sort_order: number; active: boolean; version: number }
const SELECT = 'id, entity_type, key, label, type, required, config, sort_order, active, version';

@Injectable()
export class CustomFieldsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  async definitions(companyId: string, entityType?: string, includeInactive = false): Promise<DefRow[]> {
    return (await this.pool.query(
      `SELECT ${SELECT} FROM cf_definitions WHERE company_id = $1 AND ($2::text IS NULL OR entity_type = $2) AND ($3::boolean OR active) ORDER BY entity_type, sort_order, key`,
      [companyId, entityType ?? null, includeInactive])).rows;
  }

  async createDefinition(companyId: string, i: { entityType: string; key: string; label: string; type: FieldType; required?: boolean; config?: FieldConfig; sortOrder?: number }) {
    const err = validateConfig(i.type, i.config ?? {});
    if (err) throw new BadRequestException(err);
    const id = uuidv7();
    try {
      await this.pool.query('INSERT INTO cf_definitions (id, company_id, entity_type, key, label, type, required, config, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [id, companyId, i.entityType, i.key, i.label, i.type, i.required ?? false, JSON.stringify(i.config ?? {}), i.sortOrder ?? 0]);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('A field with that key already exists for this record type');
      throw e;
    }
    const row = (await this.pool.query(`SELECT ${SELECT} FROM cf_definitions WHERE id = $1`, [id])).rows[0];
    await this.audit.record({ entity: 'custom_field', entityId: id, action: 'create', after: row, companyId });
    return row;
  }

  /** Key and type are permanent (values depend on them); everything else can change. Deactivating hides a field without losing data. */
  async updateDefinition(companyId: string, id: string, i: { label?: string; required?: boolean; config?: FieldConfig; sortOrder?: number; active?: boolean; version: number }) {
    const cur = (await this.pool.query(`SELECT ${SELECT} FROM cf_definitions WHERE id = $1 AND company_id = $2`, [id, companyId])).rows[0] as DefRow | undefined;
    if (!cur) throw new NotFoundException('Field not found');
    const config = i.config ?? cur.config;
    const err = validateConfig(cur.type, config);
    if (err) throw new BadRequestException(err);
    const r = await this.pool.query(
      `UPDATE cf_definitions SET label = $4, required = $5, config = $6, sort_order = $7, active = $8, version = version + 1, updated_at = now()
        WHERE id = $1 AND company_id = $2 AND version = $3 RETURNING ${SELECT}`,
      [id, companyId, i.version, i.label ?? cur.label, i.required ?? cur.required, JSON.stringify(config), i.sortOrder ?? cur.sort_order, i.active ?? cur.active]);
    if (!r.rows[0]) throw new ConflictException('The field was modified by someone else; reload and retry');
    await this.audit.record({ entity: 'custom_field', entityId: id, action: 'update', before: cur, after: r.rows[0], companyId });
    return r.rows[0];
  }

  /** Values of one record keyed by field key (only active fields). */
  async get(companyId: string, entityType: string, entityId: string): Promise<Record<string, unknown>> {
    return (await this.getMany(companyId, entityType, [entityId])).get(entityId) ?? {};
  }

  /** Bulk read for lists, exports and reports: entityId -> { key: value }. */
  async getMany(companyId: string, entityType: string, ids: string[]): Promise<Map<string, Record<string, unknown>>> {
    const out = new Map<string, Record<string, unknown>>();
    if (!ids.length) return out;
    const rows = (await this.pool.query(
      `SELECT v.entity_id, d.key, v.value FROM cf_values v JOIN cf_definitions d ON d.id = v.definition_id
        WHERE v.company_id = $1 AND v.entity_type = $2 AND v.entity_id = ANY($3::uuid[]) AND d.active`, [companyId, entityType, ids])).rows;
    for (const r of rows) { const m = out.get(r.entity_id) ?? {}; m[r.key] = r.value; out.set(r.entity_id, m); }
    return out;
  }

  /**
   * Validates and stores the given keys (`null` clears one). Unknown keys are rejected. Required fields must end up with a value.
   * Returns the full set of values for the record.
   */
  async set(companyId: string, entityType: string, entityId: string, input: Record<string, unknown>) {
    const defs = new Map((await this.definitions(companyId, entityType)).map((d) => [d.key, d]));
    const current = await this.get(companyId, entityType, entityId);
    const errors: string[] = [];
    const writes: [DefRow, unknown][] = [];
    for (const [key, v] of Object.entries(input)) {
      const def = defs.get(key);
      if (!def) { errors.push(`${key}: unknown field`); continue; }
      const r = checkValue({ ...def, required: false }, v);
      if (!r.ok) errors.push(r.error); else writes.push([def, r.value]);
    }
    const merged = { ...current };
    for (const [d, v] of writes) { if (v === null) delete merged[d.key]; else merged[d.key] = v; }
    for (const d of defs.values()) if (d.required && merged[d.key] === undefined) errors.push(`${d.key}: is required`);
    if (errors.length) throw new BadRequestException(errors);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      for (const [d, v] of writes) {
        if (v === null) await c.query('DELETE FROM cf_values WHERE entity_type = $1 AND entity_id = $2 AND definition_id = $3 AND company_id = $4', [entityType, entityId, d.id, companyId]);
        else await c.query(
          `INSERT INTO cf_values (company_id, entity_type, entity_id, definition_id, value) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (entity_type, entity_id, definition_id) DO UPDATE SET value = EXCLUDED.value, updated_at = now() WHERE cf_values.company_id = $1`,
          [companyId, entityType, entityId, d.id, JSON.stringify(v)]);
      }
      if (writes.length) await this.audit.record({ entity: entityType, entityId, action: 'custom_fields', before: current, after: merged, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return merged;
  }
}
