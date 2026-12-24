import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../iam/iam.service';
import { componentsOf, summarize, upgradeAvailable, validatePack } from './pack-rules';
import type { ComponentId, CountryPack, PackItem } from './pack-types';

type Row = Record<string, unknown>;
export const PACKS = Symbol('COUNTRY_PACKS');
const CONTRA: Record<string, 'debit' | 'credit'> = { '1250': 'credit', '1590': 'credit', '4900': 'debit' };
const NORMAL = (t: string): 'debit' | 'credit' => (t === 'asset' || t === 'expense' ? 'debit' : 'credit');

/** Registry of the packs this build ships. Each is validated once at start-up: a broken pack fails fast. */
@Injectable()
export class PacksService {
  private readonly byCode = new Map<string, CountryPack>();
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, @Inject(PACKS) packs: CountryPack[]) {
    for (const p of packs) { const errors = validatePack(p); if (errors.length) throw new Error(`Invalid country pack ${p.code}: ${errors.join('; ')}`); if (this.byCode.has(p.code)) throw new Error(`Duplicate country pack ${p.code}`); this.byCode.set(p.code, p); }
  }
  private q(sql: string, p: unknown[], c?: PoolClient) { return (c ?? this.pool).query(sql, p).then((r) => r.rows as Row[]); }
  private pack(code: string) { const p = this.byCode.get(code.toUpperCase()); if (!p) throw new NotFoundException(`Unknown country pack ${code}`); return p; }

  async catalog(companyId: string): Promise<Row[]> {
    const inst = new Map((await this.q('SELECT pack_code, version, components, installed_at FROM cp_installs WHERE company_id = $1', [companyId])).map((r) => [r.pack_code as string, r]));
    return [...this.byCode.values()].map((p): Row => { const i = inst.get(p.code); return { code: p.code, name: p.name, country: p.country, currency: p.currency, languages: p.languages, version: p.version, description: p.description, components: componentsOf(p), counts: summarize(p),
      installed: !!i, installedVersion: (i?.version as string | undefined) ?? null, installedComponents: i ? Object.keys(i.components as object) : [], upgradeAvailable: i ? upgradeAvailable(i.version as string, p.version) : false }; });
  }
  detail(code: string) {
    const p = this.pack(code);
    return { code: p.code, name: p.name, country: p.country, currency: p.currency, languages: p.languages, version: p.version, description: p.description, components: componentsOf(p), counts: summarize(p),
      tax: p.tax ? { jurisdictions: p.tax.jurisdictions, rates: p.tax.rates, codes: p.tax.codes, liabilityAccounts: p.tax.liabilityAccounts } : null, accountCount: p.coa?.accounts.length ?? 0, payrollRegion: p.payroll?.region ?? null, reports: p.reports ?? [], payments: p.payments ?? [], documents: p.documents ?? [], settings: p.settings ?? {} };
  }
  /** Installs (or re-applies) a pack's components for a company. Every component is idempotent: existing records are never overwritten. */
  async install(companyId: string, user: AuthUser, code: string, opts: { components?: ComponentId[]; taxYear?: number }) {
    const p = this.pack(code); const available = componentsOf(p); const wanted = opts.components?.length ? available.filter((c) => opts.components!.includes(c)) : available;
    const unknown = (opts.components ?? []).filter((c) => !available.includes(c)); if (unknown.length) throw new BadRequestException(`The pack has no component: ${unknown.join(', ')}`);
    const country = (await this.q('SELECT base_currency FROM org_companies WHERE id = $1', [companyId]))[0];
    if (country && country.base_currency !== p.currency) throw new BadRequestException(`The company's base currency ${country.base_currency as string} differs from the pack currency ${p.currency}`);
    const result: Record<string, Row> = {}; const warnings: string[] = [];
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      for (const comp of wanted) result[comp] = await this.apply(companyId, p, comp, opts, c, warnings);
      const prev = (await this.q('SELECT components FROM cp_installs WHERE company_id = $1 AND pack_code = $2', [companyId, p.code], c))[0]?.components as Record<string, unknown> | undefined;
      const merged = { ...(prev ?? {}), ...Object.fromEntries(wanted.map((k) => [k, { version: p.version, at: new Date().toISOString(), counts: result[k] }])) };
      await c.query(`INSERT INTO cp_installs (company_id, pack_code, version, components, installed_by) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (company_id, pack_code) DO UPDATE SET version = $3, components = $4, updated_at = now()`, [companyId, p.code, p.version, JSON.stringify(merged), user.id]);
      await this.audit.record({ entity: 'country_pack', entityId: companyId, action: 'install', after: { pack: p.code, version: p.version, components: wanted, result }, companyId, actor: { id: user.id, email: user.email } }, c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; } finally { c.release(); }
    return { pack: p.code, version: p.version, components: wanted, result, warnings };
  }

  private async apply(companyId: string, p: CountryPack, comp: ComponentId, opts: { taxYear?: number }, c: PoolClient, warnings: string[]): Promise<Row> {
    if (comp === 'coa') return this.applyCoa(companyId, p, c);
    if (comp === 'tax') return this.applyTax(companyId, p, c, warnings);
    if (comp === 'payroll') { const year = opts.taxYear ?? new Date().getUTCFullYear(); const r = await c.query('INSERT INTO hcm_tax_years (id, company_id, tax_year, config) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [uuidv7(), companyId, year, JSON.stringify(p.payroll!.config(year))]); return { taxYear: year, created: r.rowCount ?? 0 }; }
    if (comp === 'settings') { let added = 0; for (const [k, v] of Object.entries(p.settings!)) added += await this.item(companyId, p.code, 'setting', k, k, { value: v }, c); return { added }; }
    const kind = comp === 'reports' ? 'report' : comp === 'payments' ? 'payment_format' : 'document'; const items: PackItem[] = comp === 'reports' ? p.reports! : comp === 'payments' ? p.payments! : p.documents!;
    let added = 0; for (const i of items) added += await this.item(companyId, p.code, kind, i.code, i.name, { description: i.description ?? null, frequency: i.frequency ?? null, implemented: i.implemented, handler: i.handler ?? null, endpoint: i.endpoint ?? null, params: i.params ?? [] }, c, true);
    return { added, total: items.length };
  }
  /** Catalogue entries belong to the pack and follow its version (`refresh`); settings belong to the customer and are never overwritten. Returns the number of rows added or changed. */
  private async item(companyId: string, pack: string, kind: string, code: string, name: string, data: object, c: PoolClient, refresh = false): Promise<number> {
    const r = await c.query(`INSERT INTO cp_items (id, company_id, pack_code, kind, code, name, data) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (company_id, pack_code, kind, code) ${refresh ? 'DO UPDATE SET name = EXCLUDED.name, data = EXCLUDED.data WHERE cp_items.name IS DISTINCT FROM EXCLUDED.name OR cp_items.data IS DISTINCT FROM EXCLUDED.data' : 'DO NOTHING'}`, [uuidv7(), companyId, pack, kind, code, name, JSON.stringify(data)]); return r.rowCount ?? 0;
  }
  private async applyCoa(companyId: string, p: CountryPack, c: PoolClient): Promise<Row> {
    const ids = new Map((await this.q('SELECT code, id FROM gl_accounts WHERE company_id = $1 AND deleted_at IS NULL', [companyId], c)).map((r) => [r.code as string, r.id as string])); let added = 0;
    for (const [code, name, type, parent, postable] of p.coa!.accounts) { if (ids.has(code)) continue; const id = uuidv7();
      await c.query('INSERT INTO gl_accounts (id, company_id, code, name, parent_id, type, normal_balance, is_postable) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, companyId, code, name, parent ? ids.get(parent) ?? null : null, type, CONTRA[code] ?? NORMAL(type), postable]); ids.set(code, id); added++; }
    let book = false; const b = p.coa!.book;
    if (b && !(await this.q('SELECT 1 FROM gl_books WHERE company_id = $1', [companyId], c)).length) { await c.query('INSERT INTO gl_books (id, company_id, code, name, kind, currency, is_primary) VALUES ($1,$2,$3,$4,$5,$6,true)', [uuidv7(), companyId, b.code, b.name, b.kind, p.currency]); book = true; }
    return { added, bookCreated: book };
  }
  private async applyTax(companyId: string, p: CountryPack, c: PoolClient, warnings: string[]): Promise<Row> {
    const t = p.tax!; let jurisdictions = 0, codes = 0, rates = 0;
    for (const x of t.codes) codes += (await c.query('INSERT INTO tax_codes (id, company_id, code, name, taxable) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [uuidv7(), companyId, x.code, x.name, x.taxable])).rowCount ?? 0;
    for (const j of t.jurisdictions) jurisdictions += (await c.query('INSERT INTO tax_jurisdictions (id, company_id, code, name, level) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [uuidv7(), companyId, j.code, j.name, j.level])).rowCount ?? 0;
    const jid = new Map((await this.q('SELECT code, id FROM tax_jurisdictions WHERE company_id = $1', [companyId], c)).map((r) => [r.code as string, r.id as string]));
    const acct = new Map<string, string | null>(); for (const [type, code] of Object.entries(t.liabilityAccounts)) { if (!code) continue; const id = ((await this.q('SELECT id FROM gl_accounts WHERE company_id = $1 AND code = $2 AND deleted_at IS NULL', [companyId, code], c))[0]?.id as string | undefined) ?? null; acct.set(type, id); if (!id) warnings.push(`GL account ${code} for ${type} tax is missing: install the coa component or create it, then set it on the tax rates`); }
    for (const r of t.rates) for (const type of r.types) {
      if ((await this.q('SELECT 1 FROM tax_rates WHERE company_id = $1 AND jurisdiction_id = $2 AND tax_type = $3', [companyId, jid.get(r.jurisdiction), type], c))[0]) continue;
      await c.query('INSERT INTO tax_rates (id, company_id, jurisdiction_id, tax_type, name, rate, valid_from, liability_account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [uuidv7(), companyId, jid.get(r.jurisdiction), type, r.name, r.rate, r.validFrom ?? '2000-01-01', acct.get(type) ?? null]); rates++;
    }
    return { jurisdictions, codes, rates };
  }

  installs(companyId: string) { return this.q('SELECT pack_code, version, components, installed_at FROM cp_installs WHERE company_id = $1 ORDER BY pack_code', [companyId]); }
  items(companyId: string, kind?: string) { return this.q('SELECT pack_code, kind, code, name, data FROM cp_items WHERE company_id = $1 AND ($2::text IS NULL OR kind = $2) ORDER BY pack_code, kind, code', [companyId, kind ?? null]); }
  /** Locale settings of the company (later-installed packs override earlier ones). */
  async settings(companyId: string): Promise<Record<string, string>> {
    const rows = await this.q(`SELECT i.code, i.data->>'value' AS value FROM cp_items i JOIN cp_installs n ON n.company_id = i.company_id AND n.pack_code = i.pack_code WHERE i.company_id = $1 AND i.kind = 'setting' ORDER BY n.installed_at, i.pack_code`, [companyId]);
    return Object.fromEntries(rows.map((r) => [r.code as string, r.value as string]));
  }
}
