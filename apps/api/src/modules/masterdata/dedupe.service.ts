import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { findPairs, groupPairs } from './dedupe-rules';

/** Fields the survivor takes from the absorbed record when it has none of its own. */
const FILL = ['trade_name', 'email', 'phone', 'website', 'notes', 'payment_terms_id', 'payment_method_id', 'sales_price_list_id', 'purchase_price_list_id', 'delivery_terms_id'] as const;
const TAX = ['tax_id_type', 'tax_id_enc', 'tax_id_last4', 'tax_id_hash'] as const;
const CHILDREN = ['md_party_contacts', 'md_party_addresses', 'md_party_bank_accounts'] as const;

@Injectable()
export class DedupeService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  async findPartyDuplicates(companyId: string, threshold?: number) {
    const rows = (await this.pool.query(
      `SELECT id, code, legal_name, trade_name, email, phone, tax_id_type, tax_id_last4, tax_id_hash, is_customer, is_supplier, is_employee, is_other, status
         FROM md_parties WHERE company_id = $1 AND deleted_at IS NULL LIMIT 20000`, [companyId])).rows;
    const pairs = findPairs(rows.map((r) => ({ id: r.id as string, name: r.legal_name as string, email: r.email as string | null, taxHash: r.tax_id_hash as string | null })), threshold);
    const byId = new Map(rows.map((r) => [r.id as string, r]));
    return groupPairs(pairs).map((g) => ({
      score: g.score, reasons: g.reasons,
      parties: g.ids.map((id) => { const { tax_id_hash, ...p } = byId.get(id)!; void tax_id_hash; return { ...p, tax_id_masked: p.tax_id_last4 ? `***${p.tax_id_last4}` : null }; }),
    }));
  }

  /**
   * Absorbs `sourceId` into `survivorId` atomically: children and every foreign key pointing at
   * the source are repointed, empty survivor fields are filled, the source is soft-deleted with
   * `merged_into`, and a merge log keeps a full trace.
   */
  async mergeParties(companyId: string, userId: string, survivorId: string, sourceId: string) {
    if (survivorId === sourceId) throw new BadRequestException('Cannot merge a party with itself');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const rows = (await c.query('SELECT * FROM md_parties WHERE id = ANY($1) AND company_id = $2 AND deleted_at IS NULL ORDER BY id FOR UPDATE', [[survivorId, sourceId], companyId])).rows;
      const surv = rows.find((r) => r.id === survivorId), src = rows.find((r) => r.id === sourceId);
      if (!surv || !src) throw new NotFoundException('Party not found');
      const moved: Record<string, string[]> = {};
      // Children first: demoted from primary so the survivor keeps its own primary contact/address/bank account.
      for (const t of CHILDREN) {
        const r = await c.query(`UPDATE ${t} SET party_id = $1, is_primary = false WHERE party_id = $2 RETURNING id`, [survivorId, sourceId]);
        if (r.rowCount) moved[`${t}.party_id`] = r.rows.map((x) => x.id as string);
      }
      // Any other table (now or in future modules) holding a foreign key to md_parties.
      const fks = (await c.query(
        `SELECT cl.relname AS tbl, a.attname AS col, EXISTS (SELECT 1 FROM pg_attribute i WHERE i.attrelid = cl.oid AND i.attname = 'id' AND NOT i.attisdropped) AS has_id
           FROM pg_constraint k JOIN pg_class cl ON cl.oid = k.conrelid JOIN pg_namespace n ON n.oid = cl.relnamespace
           JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
          WHERE k.contype = 'f' AND k.confrelid = 'md_parties'::regclass AND cardinality(k.conkey) = 1 AND n.nspname = current_schema()
            AND cl.relname <> 'md_parties' AND cl.relname <> ALL($1)`, [[...CHILDREN]])).rows as { tbl: string; col: string; has_id: boolean }[];
      for (const f of fks) {
        const r = await c.query(`UPDATE "${f.tbl}" SET "${f.col}" = $1 WHERE "${f.col}" = $2${f.has_id ? ' RETURNING id' : ''}`, [survivorId, sourceId]);
        if (r.rowCount) moved[`${f.tbl}.${f.col}`] = f.has_id ? r.rows.map((x) => x.id as string) : [`${r.rowCount} rows`];
      }
      // Survivor fills what it lacks; roles are the union.
      const set: string[] = [], vals: unknown[] = [], filled: Record<string, unknown> = {};
      const fill = (col: string) => { vals.push(src[col]); set.push(`${col} = $${vals.length}`); filled[col] = col.endsWith('_enc') ? '[encrypted]' : src[col]; };
      for (const col of FILL) if (surv[col] === null && src[col] !== null) fill(col);
      if (!surv.tax_id_enc && src.tax_id_enc) for (const col of TAX) fill(col);
      for (const role of ['is_customer', 'is_supplier', 'is_employee', 'is_other']) if (src[role] && !surv[role]) { set.push(`${role} = true`); filled[role] = true; }
      vals.push(survivorId);
      await c.query(`UPDATE md_parties SET ${[...set, 'version = version + 1', 'updated_at = now()'].join(', ')} WHERE id = $${vals.length}`, vals);
      await c.query(`UPDATE md_parties SET deleted_at = now(), merged_into = $1, status = 'inactive', tax_id_type = NULL, tax_id_enc = NULL, tax_id_last4 = NULL, tax_id_hash = NULL WHERE id = $2`, [survivorId, sourceId]);
      const { tax_id_enc, tax_id_hash, ...snapshot } = src; void tax_id_enc; void tax_id_hash;
      const logId = uuidv7();
      await c.query(`INSERT INTO md_merge_log (id, company_id, entity, survivor_id, merged_id, snapshot, moved, filled, created_by) VALUES ($1,$2,'party',$3,$4,$5,$6,$7,$8)`,
        [logId, companyId, survivorId, sourceId, JSON.stringify(snapshot), JSON.stringify(moved), JSON.stringify(filled), userId]);
      await this.audit.record({ entity: 'party', entityId: survivorId, action: 'merge', after: { mergedId: sourceId, mergeLogId: logId, moved: Object.fromEntries(Object.entries(moved).map(([k, v]) => [k, v.length])), filled: Object.keys(filled) }, companyId }, c);
      await this.audit.record({ entity: 'party', entityId: sourceId, action: 'merged_into', after: { survivorId, mergeLogId: logId }, companyId }, c);
      await c.query('COMMIT');
      return { id: logId, survivorId, mergedId: sourceId, moved, filled };
    } catch (e) {
      await c.query('ROLLBACK');
      if ((e as { code?: string }).code === '23505') throw new ConflictException('Merging would violate a uniqueness rule on a linked record; resolve that record first');
      throw e;
    } finally { c.release(); }
  }

  async history(companyId: string, partyId: string) {
    return (await this.pool.query(
      `SELECT id, survivor_id, merged_id, snapshot, moved, filled, created_by, created_at FROM md_merge_log WHERE company_id = $1 AND (survivor_id = $2 OR merged_id = $2) ORDER BY created_at DESC`, [companyId, partyId])).rows;
  }
}
