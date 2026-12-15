import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { blindIndex, decryptSecret, encryptSecret } from '../iam/crypto-secrets';
import { lastFour, maskTaxId, normalizeTaxId, validRouting, type TaxIdType } from './party-rules';

export interface PartyInput {
  code: string; personType?: 'company' | 'individual'; legalName: string; tradeName?: string | null;
  isCustomer?: boolean; isSupplier?: boolean; isEmployee?: boolean; isOther?: boolean;
  taxIdType?: TaxIdType | null; taxId?: string | null; country?: string; email?: string | null; phone?: string | null; website?: string | null; notes?: string | null;
  status?: 'active' | 'inactive';
}
export interface PartyFilter { q?: string; kind?: 'customer' | 'supplier' | 'employee' | 'other'; status?: string }

const COLS = 'id, code, person_type, legal_name, trade_name, is_customer, is_supplier, is_employee, is_other, tax_id_type, tax_id_last4, country, email, phone, website, notes, status, version, created_at';
type Row = Record<string, unknown> & { id: string; tax_id_type: TaxIdType | null; tax_id_last4: string | null };
const view = (r: Row) => { const { tax_id_last4, ...rest } = r; return { ...rest, tax_id_masked: maskTaxId(r.tax_id_type, tax_id_last4 as string | null) }; };

type Child = 'contacts' | 'addresses' | 'bank';
const CHILD = {
  contacts: { table: 'md_party_contacts', entity: 'party_contact', cols: ['name', 'role', 'email', 'phone'], sel: 'id, name, role, email, phone, is_primary', group: null },
  addresses: { table: 'md_party_addresses', entity: 'party_address', cols: ['type', 'line1', 'line2', 'city', 'state', 'postal_code', 'country'], sel: 'id, type, line1, line2, city, state, postal_code, country, is_primary', group: 'type' },
  bank: { table: 'md_party_bank_accounts', entity: 'party_bank_account', cols: ['bank_name', 'holder_name', 'routing_number', 'currency'], sel: 'id, bank_name, holder_name, routing_number, account_last4, currency, is_primary', group: null },
} as const;

@Injectable()
export class PartiesService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService) {}

  async list(companyId: string, f: PartyFilter) {
    const kind = f.kind ? `is_${f.kind}` : null;
    const rows = (await this.pool.query(
      `SELECT ${COLS} FROM md_parties WHERE company_id = $1 AND deleted_at IS NULL
         AND ($2::text IS NULL OR legal_name ILIKE '%' || $2 || '%' OR code ILIKE '%' || $2 || '%' OR trade_name ILIKE '%' || $2 || '%' OR email ILIKE '%' || $2 || '%')
         AND ($3::text IS NULL OR CASE $3 WHEN 'is_customer' THEN is_customer WHEN 'is_supplier' THEN is_supplier WHEN 'is_employee' THEN is_employee ELSE is_other END)
         AND ($4::text IS NULL OR status = $4)
       ORDER BY lower(legal_name) LIMIT 1000`, [companyId, f.q?.replace(/[%_\\]/g, '\\$&') ?? null, kind, f.status ?? null])).rows as Row[];
    return rows.map(view);
  }

  async get(companyId: string, id: string) {
    const p = (await this.pool.query(`SELECT ${COLS} FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL`, [id, companyId])).rows[0] as Row | undefined;
    if (!p) throw new NotFoundException('Party not found');
    const sub = async (c: Child) => (await this.pool.query(`SELECT ${CHILD[c].sel} FROM ${CHILD[c].table} WHERE party_id = $1 AND deleted_at IS NULL ORDER BY created_at`, [id])).rows;
    return { ...view(p), contacts: await sub('contacts'), addresses: await sub('addresses'), bankAccounts: await sub('bank') };
  }

  private taxFields(type: TaxIdType | null | undefined, taxId: string | null | undefined) {
    if (!taxId) return { type: null, enc: null, last4: null, hash: null };
    if (!type) throw new BadRequestException('taxIdType is required with taxId');
    const n = normalizeTaxId(type, taxId);
    if (!n.ok) throw new BadRequestException(n.error);
    return { type, enc: encryptSecret(n.value), last4: lastFour(n.value), hash: blindIndex(`${type}:${n.value.replace(/\D/g, '') || n.value.toLowerCase()}`) };
  }

  async create(companyId: string, i: PartyInput) {
    if (!(i.isCustomer || i.isSupplier || i.isEmployee || i.isOther)) throw new BadRequestException('Select at least one role (customer, supplier, employee, other)');
    const tax = this.taxFields(i.taxIdType, i.taxId);
    const id = uuidv7();
    try {
      await this.pool.query(
        `INSERT INTO md_parties (id, company_id, code, person_type, legal_name, trade_name, is_customer, is_supplier, is_employee, is_other, tax_id_type, tax_id_enc, tax_id_last4, tax_id_hash, country, email, phone, website, notes, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
        [id, companyId, i.code, i.personType ?? 'company', i.legalName, i.tradeName ?? null, !!i.isCustomer, !!i.isSupplier, !!i.isEmployee, !!i.isOther, tax.type, tax.enc, tax.last4, tax.hash, i.country ?? 'US', i.email ?? null, i.phone ?? null, i.website ?? null, i.notes ?? null, i.status ?? 'active']);
    } catch (e) { if ((e as { code?: string }).code === '23505') throw new ConflictException('A party with that code already exists'); throw e; }
    const created = await this.get(companyId, id);
    await this.audit.record({ entity: 'party', entityId: id, action: 'create', after: created, companyId });
    return created;
  }

  async update(companyId: string, id: string, i: Partial<PartyInput> & { version: number }) {
    const before = await this.get(companyId, id);
    const sets: string[] = []; const vals: unknown[] = [id, companyId, i.version];
    const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    const map: Record<string, string> = { code: 'code', personType: 'person_type', legalName: 'legal_name', tradeName: 'trade_name', isCustomer: 'is_customer', isSupplier: 'is_supplier', isEmployee: 'is_employee', isOther: 'is_other', country: 'country', email: 'email', phone: 'phone', website: 'website', notes: 'notes', status: 'status' };
    for (const [k, col] of Object.entries(map)) if ((i as Record<string, unknown>)[k] !== undefined) set(col, (i as Record<string, unknown>)[k]);
    if (i.taxId !== undefined || i.taxIdType !== undefined) {
      if (i.taxId === undefined) throw new BadRequestException('Send taxId together with taxIdType');
      const t = this.taxFields(i.taxIdType ?? before.tax_id_type, i.taxId);
      set('tax_id_type', t.type); set('tax_id_enc', t.enc); set('tax_id_last4', t.last4); set('tax_id_hash', t.hash);
    }
    if (!sets.length) return before;
    try {
      const r = await this.pool.query(`UPDATE md_parties SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1 AND company_id = $2 AND version = $3 AND deleted_at IS NULL RETURNING id`, vals);
      if (!r.rowCount) throw new ConflictException('The record was modified by someone else; reload and retry');
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException('A party with that code already exists');
      if ((e as { code?: string }).code === '23514') throw new BadRequestException('Select at least one role');
      throw e;
    }
    const after = await this.get(companyId, id);
    await this.audit.record({ entity: 'party', entityId: id, action: 'update', before, after, companyId });
    return after;
  }

  async remove(companyId: string, id: string) {
    const before = await this.get(companyId, id);
    await this.pool.query('UPDATE md_parties SET deleted_at = now() WHERE id = $1 AND company_id = $2', [id, companyId]);
    await this.audit.record({ entity: 'party', entityId: id, action: 'delete', before, companyId });
  }

  /** Full tax ID, for authorised users only. Every disclosure is audited. */
  async revealTaxId(companyId: string, id: string) {
    const r = (await this.pool.query('SELECT tax_id_enc FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId])).rows[0];
    if (!r) throw new NotFoundException('Party not found');
    if (!r.tax_id_enc) throw new NotFoundException('This party has no tax ID');
    await this.audit.record({ entity: 'party', entityId: id, action: 'reveal_tax_id', companyId });
    return { taxId: decryptSecret(r.tax_id_enc) };
  }

  // ---- contacts, addresses, bank accounts ---------------------------------------

  private async assertParty(companyId: string, id: string) {
    if (!(await this.pool.query('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [id, companyId])).rowCount) throw new NotFoundException('Party not found');
  }

  async addChild(companyId: string, partyId: string, kind: Child, input: Record<string, unknown>) {
    await this.assertParty(companyId, partyId);
    const spec = CHILD[kind];
    const cols: string[] = []; const vals: unknown[] = [];
    for (const c of spec.cols) { const v = input[c.replace(/_([a-z])/g, (_m, x: string) => x.toUpperCase())]; if (v !== undefined) { cols.push(c); vals.push(v); } }
    if (kind === 'bank') {
      const acct = String(input.accountNumber ?? '');
      if (!/^\d{4,17}$/.test(acct)) throw new BadRequestException('Account number must be 4–17 digits');
      if (input.routingNumber && !validRouting(String(input.routingNumber))) throw new BadRequestException('Routing number is not a valid ABA number');
      cols.push('account_enc', 'account_last4'); vals.push(encryptSecret(acct), acct.slice(-4));
    }
    const id = uuidv7();
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      if (input.isPrimary) await this.clearPrimary(c, spec, partyId, kind === 'addresses' ? String(input.type ?? 'billing') : null);
      await c.query(`INSERT INTO ${spec.table} (id, company_id, party_id, is_primary, ${cols.join(', ')}) VALUES ($1,$2,$3,$4,${cols.map((_, n) => `$${n + 5}`).join(', ')})`, [id, companyId, partyId, !!input.isPrimary, ...vals]);
      await this.audit.record({ entity: spec.entity, entityId: id, action: 'create', after: { partyId, ...Object.fromEntries(cols.filter((k) => k !== 'account_enc').map((k, n) => [k, vals[n]])) }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.get(companyId, partyId);
  }

  private async clearPrimary(c: { query: Pool['query'] }, spec: (typeof CHILD)[Child], partyId: string, type: string | null) {
    await c.query(`UPDATE ${spec.table} SET is_primary = false WHERE party_id = $1 AND deleted_at IS NULL${type ? ' AND type = $2' : ''}`, type ? [partyId, type] : [partyId]);
  }

  async updateChild(companyId: string, partyId: string, kind: Child, childId: string, input: Record<string, unknown>) {
    const spec = CHILD[kind];
    const cur = (await this.pool.query(`SELECT ${spec.sel} FROM ${spec.table} WHERE id = $1 AND party_id = $2 AND company_id = $3 AND deleted_at IS NULL`, [childId, partyId, companyId])).rows[0];
    if (!cur) throw new NotFoundException('Record not found');
    const sets: string[] = []; const vals: unknown[] = [childId];
    for (const c of spec.cols) { const v = input[c.replace(/_([a-z])/g, (_m, x: string) => x.toUpperCase())]; if (v !== undefined) { vals.push(v); sets.push(`${c} = $${vals.length}`); } }
    if (kind === 'bank') {
      if (input.routingNumber && !validRouting(String(input.routingNumber))) throw new BadRequestException('Routing number is not a valid ABA number');
      if (input.accountNumber !== undefined) {
        const acct = String(input.accountNumber);
        if (!/^\d{4,17}$/.test(acct)) throw new BadRequestException('Account number must be 4–17 digits');
        vals.push(encryptSecret(acct)); sets.push(`account_enc = $${vals.length}`); vals.push(acct.slice(-4)); sets.push(`account_last4 = $${vals.length}`);
      }
    }
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      if (input.isPrimary) { await this.clearPrimary(c, spec, partyId, kind === 'addresses' ? String(input.type ?? (cur as { type: string }).type) : null); sets.push('is_primary = true'); }
      if (input.isPrimary === false) sets.push('is_primary = false');
      if (sets.length) await c.query(`UPDATE ${spec.table} SET ${sets.join(', ')} WHERE id = $1`, vals);
      await this.audit.record({ entity: spec.entity, entityId: childId, action: 'update', before: cur, after: { ...input, accountNumber: undefined }, companyId }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    return this.get(companyId, partyId);
  }

  async removeChild(companyId: string, partyId: string, kind: Child, childId: string) {
    const spec = CHILD[kind];
    const r = await this.pool.query(`UPDATE ${spec.table} SET deleted_at = now() WHERE id = $1 AND party_id = $2 AND company_id = $3 AND deleted_at IS NULL RETURNING id`, [childId, partyId, companyId]);
    if (!r.rowCount) throw new NotFoundException('Record not found');
    await this.audit.record({ entity: spec.entity, entityId: childId, action: 'delete', companyId });
    return this.get(companyId, partyId);
  }

  /** For payment modules: decrypted account number, audited. */
  async revealBankAccount(companyId: string, partyId: string, childId: string) {
    const r = (await this.pool.query('SELECT account_enc FROM md_party_bank_accounts WHERE id = $1 AND party_id = $2 AND company_id = $3 AND deleted_at IS NULL', [childId, partyId, companyId])).rows[0];
    if (!r) throw new NotFoundException('Record not found');
    await this.audit.record({ entity: 'party_bank_account', entityId: childId, action: 'reveal_account', companyId });
    return { accountNumber: decryptSecret(r.account_enc) };
  }
}
