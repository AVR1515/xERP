import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { LocaleService } from '../locale/locale.service';
import { TaxProviderRegistry, type CalcRequest } from './tax-provider';
import { SEED_CODES, SEED_JURISDICTIONS, SEED_RATES, calculate, candidateCodes, overlaps, type CalcResult, type ExemptionRow, type RateRow } from './tax-rules';

const day = (v: Date | string | null) => (v === null ? null : typeof v === 'string' ? v : v.toISOString().slice(0, 10));
const dup = (e: unknown, msg: string) => { if ((e as { code?: string }).code === '23505') throw new ConflictException(msg); throw e; };

@Injectable()
export class TaxService {
  private readonly log = new Logger('Tax');
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly locale: LocaleService, private readonly providers: TaxProviderRegistry) {}
  private q(sql: string, p: unknown[]) { return this.pool.query(sql, p).then((r) => r.rows); }

  // ---- jurisdictions & codes ----------------------------------------------------
  listJurisdictions(companyId: string) { return this.q('SELECT id, code, name, level, active FROM tax_jurisdictions WHERE company_id = $1 ORDER BY code', [companyId]); }
  async createJurisdiction(companyId: string, i: { code: string; name: string; level: string }) {
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO tax_jurisdictions (id, company_id, code, name, level) VALUES ($1,$2,$3,$4,$5)', [id, companyId, i.code.toUpperCase(), i.name, i.level]); } catch (e) { dup(e, 'A jurisdiction with that code already exists'); }
    await this.audit.record({ entity: 'tax_jurisdiction', entityId: id, action: 'create', after: i, companyId });
    return (await this.listJurisdictions(companyId)).find((j) => j.id === id);
  }
  listCodes(companyId: string) { return this.q('SELECT id, code, name, taxable FROM tax_codes WHERE company_id = $1 ORDER BY code', [companyId]); }
  async createCode(companyId: string, i: { code: string; name: string; taxable: boolean }) {
    const id = uuidv7();
    try { await this.pool.query('INSERT INTO tax_codes (id, company_id, code, name, taxable) VALUES ($1,$2,$3,$4,$5)', [id, companyId, i.code, i.name, i.taxable]); } catch (e) { dup(e, 'A tax code with that code already exists'); }
    await this.audit.record({ entity: 'tax_code', entityId: id, action: 'create', after: i, companyId });
    return { id, ...i };
  }

  // ---- rates ----------------------------------------------------------------------
  private rateSql = `SELECT r.id, r.jurisdiction_id, j.code AS jurisdiction_code, j.name AS jurisdiction_name, r.tax_type, r.name, r.rate, r.valid_from, r.valid_to, r.category_codes, r.liability_account_id, r.active
                       FROM tax_rates r JOIN tax_jurisdictions j ON j.id = r.jurisdiction_id`;
  private mapRate = (r: Record<string, unknown>): RateRow => ({ id: r.id as string, jurisdictionId: r.jurisdiction_id as string, jurisdictionCode: r.jurisdiction_code as string, jurisdictionName: r.jurisdiction_name as string, taxType: r.tax_type as RateRow['taxType'], name: r.name as string, rate: String(r.rate), validFrom: day(r.valid_from as string)!, validTo: day(r.valid_to as string | null), categoryCodes: (r.category_codes as string[] | null) ?? null, accountId: (r.liability_account_id as string | null) ?? null });
  async listRates(companyId: string, f: { jurisdictionId?: string; activeOn?: string }) {
    const rows = await this.q(`${this.rateSql} WHERE r.company_id = $1 AND r.active AND ($2::uuid IS NULL OR r.jurisdiction_id = $2) AND ($3::date IS NULL OR (r.valid_from <= $3 AND (r.valid_to IS NULL OR r.valid_to >= $3))) ORDER BY j.code, r.tax_type, r.valid_from`, [companyId, f.jurisdictionId ?? null, f.activeOn ?? null]);
    return rows.map(this.mapRate);
  }
  async createRate(companyId: string, i: { jurisdictionId: string; taxType: 'sales' | 'use' | 'ivu'; name: string; rate: string; validFrom: string; validTo?: string | null; categoryCodes?: string[] | null; liabilityAccountId?: string | null }) {
    if (i.validTo && i.validTo < i.validFrom) throw new BadRequestException('validTo must be on or after validFrom');
    if (!(await this.q('SELECT 1 FROM tax_jurisdictions WHERE id = $1 AND company_id = $2', [i.jurisdictionId, companyId])).length) throw new BadRequestException('Jurisdiction not found');
    if (i.liabilityAccountId) {
      const a = (await this.q('SELECT type, is_postable FROM gl_accounts WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.liabilityAccountId, companyId]))[0];
      if (!a || a.type !== 'liability' || !a.is_postable) throw new BadRequestException('The tax account must be a postable liability account');
    }
    const cats = i.categoryCodes?.length ? [...i.categoryCodes].map((c) => c.toLowerCase()).sort() : null;
    const clash = (await this.listRates(companyId, { jurisdictionId: i.jurisdictionId })).find((r) => r.taxType === i.taxType && JSON.stringify(r.categoryCodes ? [...r.categoryCodes].sort() : null) === JSON.stringify(cats) && overlaps({ from: r.validFrom, to: r.validTo }, { from: i.validFrom, to: i.validTo ?? null }));
    if (clash) throw new ConflictException(`Overlaps rate "${clash.name}" (${clash.validFrom} – ${clash.validTo ?? 'open'}); end it first`);
    const id = uuidv7();
    await this.pool.query('INSERT INTO tax_rates (id, company_id, jurisdiction_id, tax_type, name, rate, valid_from, valid_to, category_codes, liability_account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, companyId, i.jurisdictionId, i.taxType, i.name, i.rate, i.validFrom, i.validTo ?? null, cats, i.liabilityAccountId ?? null]);
    await this.audit.record({ entity: 'tax_rate', entityId: id, action: 'create', after: { ...i, categoryCodes: cats }, companyId });
    return (await this.listRates(companyId, {})).find((r) => r.id === id);
  }
  /** Rates are immutable history: to change one, end it and create the next. Only the end date, name, account and active flag can change. */
  async updateRate(companyId: string, id: string, i: { validTo?: string | null; name?: string; liabilityAccountId?: string | null; active?: boolean }) {
    const cur = (await this.q('SELECT valid_from, valid_to, name, liability_account_id, active FROM tax_rates WHERE id = $1 AND company_id = $2', [id, companyId]))[0];
    if (!cur) throw new NotFoundException('Rate not found');
    if (i.validTo && i.validTo < day(cur.valid_from)!) throw new BadRequestException('validTo cannot be before validFrom');
    await this.pool.query('UPDATE tax_rates SET valid_to = $3, name = $4, liability_account_id = $5, active = $6 WHERE id = $1 AND company_id = $2', [id, companyId, i.validTo === undefined ? cur.valid_to : i.validTo, i.name ?? cur.name, i.liabilityAccountId === undefined ? cur.liability_account_id : i.liabilityAccountId, i.active ?? cur.active]);
    await this.audit.record({ entity: 'tax_rate', entityId: id, action: 'update', before: { validTo: day(cur.valid_to), name: cur.name, active: cur.active }, after: i, companyId });
    return (await this.q(`${this.rateSql} WHERE r.id = $1`, [id])).map(this.mapRate)[0];
  }

  // ---- exemption certificates -------------------------------------------------------
  listExemptions(companyId: string, partyId?: string) {
    return this.q(`SELECT e.id, e.party_id, p.legal_name AS party_name, e.jurisdiction_id, j.code AS jurisdiction_code, e.kind, e.certificate_no, e.valid_from, e.valid_to, e.status, e.notes
                     FROM tax_exemptions e JOIN md_parties p ON p.id = e.party_id LEFT JOIN tax_jurisdictions j ON j.id = e.jurisdiction_id
                    WHERE e.company_id = $1 AND ($2::uuid IS NULL OR e.party_id = $2) ORDER BY e.valid_from DESC`, [companyId, partyId ?? null]);
  }
  async createExemption(companyId: string, i: { partyId: string; jurisdictionId?: string | null; kind: string; certificateNo: string; validFrom: string; validTo?: string | null; notes?: string | null }) {
    if (i.validTo && i.validTo < i.validFrom) throw new BadRequestException('validTo must be on or after validFrom');
    if (!(await this.q('SELECT 1 FROM md_parties WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL', [i.partyId, companyId])).length) throw new BadRequestException('Party not found');
    if (i.jurisdictionId && !(await this.q('SELECT 1 FROM tax_jurisdictions WHERE id = $1 AND company_id = $2', [i.jurisdictionId, companyId])).length) throw new BadRequestException('Jurisdiction not found');
    const id = uuidv7();
    await this.pool.query('INSERT INTO tax_exemptions (id, company_id, party_id, jurisdiction_id, kind, certificate_no, valid_from, valid_to, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, companyId, i.partyId, i.jurisdictionId ?? null, i.kind, i.certificateNo, i.validFrom, i.validTo ?? null, i.notes ?? null]);
    await this.audit.record({ entity: 'tax_exemption', entityId: id, action: 'create', after: i, companyId });
    return (await this.listExemptions(companyId)).find((e) => e.id === id);
  }
  async revokeExemption(companyId: string, id: string) {
    const r = await this.pool.query(`UPDATE tax_exemptions SET status = 'revoked' WHERE id = $1 AND company_id = $2 AND status = 'active'`, [id, companyId]);
    if (!r.rowCount) throw new NotFoundException('Active exemption not found');
    await this.audit.record({ entity: 'tax_exemption', entityId: id, action: 'revoke', companyId });
    return { id, status: 'revoked' };
  }

  // ---- settings (provider selection) ----------------------------------------------------
  async getSettings(companyId: string) {
    const s = (await this.q('SELECT provider, fallback_to_internal FROM tax_settings WHERE company_id = $1', [companyId]))[0];
    return { provider: s?.provider ?? 'internal', fallbackToInternal: s?.fallback_to_internal ?? true, availableProviders: this.providers.list() };
  }
  async setSettings(companyId: string, i: { provider: string; fallbackToInternal?: boolean }) {
    if (!this.providers.list().includes(i.provider)) throw new BadRequestException(`Unknown provider "${i.provider}"; available: ${this.providers.list().join(', ')}`);
    await this.pool.query(`INSERT INTO tax_settings (company_id, provider, fallback_to_internal) VALUES ($1,$2,$3) ON CONFLICT (company_id) DO UPDATE SET provider = EXCLUDED.provider, fallback_to_internal = EXCLUDED.fallback_to_internal, updated_at = now()`, [companyId, i.provider, i.fallbackToInternal ?? true]);
    await this.audit.record({ entity: 'tax_settings', entityId: companyId, action: 'update', after: i, companyId });
    return this.getSettings(companyId);
  }

  // ---- calculation ---------------------------------------------------------------------------
  async calculate(companyId: string, req: CalcRequest): Promise<CalcResult> {
    const settings = await this.getSettings(companyId);
    const ext = settings.provider !== 'internal' ? this.providers.get(settings.provider) : undefined;
    if (ext) {
      try { return { ...(await ext.calculate(companyId, req)), provider: ext.id }; }
      catch (e) {
        if (!settings.fallbackToInternal) throw new ConflictException(`Tax provider "${ext.id}" failed: ${(e as Error).message}`);
        this.log.warn(`Provider ${ext.id} failed (${(e as Error).message}); using the internal engine`);
        const r = await this.internal(companyId, req); return { ...r, provider: 'internal', fallbackFrom: ext.id, warnings: [...r.warnings, `Provider "${ext.id}" unavailable; internal rates were used`] };
      }
    }
    return { ...(await this.internal(companyId, req)), provider: 'internal' };
  }

  async internal(companyId: string, req: CalcRequest) {
    const base = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0].base_currency as string;
    const currency = req.currency ?? base;
    const cur = (await this.locale.listCurrencies()).find((c) => c.code === currency);
    if (!cur) throw new BadRequestException(`Unknown currency ${currency}`);
    const codes = candidateCodes(req.shipTo);
    const rates = (await this.q(`${this.rateSql} WHERE r.company_id = $1 AND r.active AND j.active AND upper(j.code) = ANY($2)`, [companyId, codes])).map(this.mapRate);
    const codeRows = await this.listCodes(companyId);
    const exemptions: ExemptionRow[] = req.partyId
      ? (await this.q(`SELECT id, jurisdiction_id, certificate_no, kind, valid_from, valid_to FROM tax_exemptions WHERE company_id = $1 AND party_id = $2 AND status = 'active'`, [companyId, req.partyId])).map((e) => ({ id: e.id, jurisdictionId: e.jurisdiction_id, certificateNo: e.certificate_no, kind: e.kind, validFrom: day(e.valid_from)!, validTo: day(e.valid_to) }))
      : [];
    const r = calculate(req.lines, { date: req.date, direction: req.direction, decimals: cur.decimals, currency, rates, codes: new Map(codeRows.map((c) => [String(c.code).toLowerCase(), { taxable: c.taxable as boolean }])), exemptions });
    if (!rates.length) r.warnings.push(`No tax jurisdictions are configured for ${codes[codes.length - 1]}`);
    return r;
  }

  /** Loads sample jurisdictions, rates and tax codes (idempotent). Rates are illustrative: verify them before use. */
  async seedStandard(companyId: string) {
    let jurisdictions = 0, rates = 0, codes = 0;
    const acct = async (code: string) => (await this.q(`SELECT id FROM gl_accounts WHERE company_id = $1 AND code = $2 AND deleted_at IS NULL`, [companyId, code]))[0]?.id as string | undefined ?? null;
    const sales = await acct('2300'), ivu = await acct('2310');
    for (const c of SEED_CODES) codes += (await this.pool.query('INSERT INTO tax_codes (id, company_id, code, name, taxable) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [uuidv7(), companyId, c.code, c.name, c.taxable])).rowCount ?? 0;
    for (const j of SEED_JURISDICTIONS) jurisdictions += (await this.pool.query('INSERT INTO tax_jurisdictions (id, company_id, code, name, level) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [uuidv7(), companyId, j.code, j.name, j.level])).rowCount ?? 0;
    const ids = new Map((await this.listJurisdictions(companyId)).map((j) => [j.code as string, j.id as string]));
    for (const r of SEED_RATES) for (const t of r.types) {
      const exists = (await this.q('SELECT 1 FROM tax_rates WHERE company_id = $1 AND jurisdiction_id = $2 AND tax_type = $3', [companyId, ids.get(r.j), t]))[0];
      if (exists) continue;
      await this.pool.query('INSERT INTO tax_rates (id, company_id, jurisdiction_id, tax_type, name, rate, valid_from, liability_account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [uuidv7(), companyId, ids.get(r.j), t, r.name, r.rate, '2020-01-01', r.j.startsWith('US-PR') ? ivu ?? sales : sales]);
      rates++;
    }
    await this.audit.record({ entity: 'tax_seed', entityId: companyId, action: 'seed', after: { jurisdictions, rates, codes }, companyId });
    return { jurisdictions, rates, codes };
  }
}
