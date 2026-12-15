import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import type { Pool } from 'pg';
import { z } from 'zod';
import { uuidv7 } from '../../common/uuid';
import { PG_POOL } from '../../db/db.module';
import { AuditService } from '../audit/audit.service';
import { CatalogService, type ProductInput } from './catalog.service';
import { parseBool, parseCsv, tableToRecords, toCsv } from './import-rules';
import { PartiesService, type PartyInput } from './parties.service';

export type ImportEntity = 'parties' | 'products';
export type ImportFormat = 'csv' | 'xlsx';
export const MAX_IMPORT_ROWS = 5000;

interface PreviewRow { line: number; data: Record<string, string>; errors: string[] }
interface Adapter {
  columns: readonly string[];
  /** Validates a row; returns the typed input or throws an Error whose message is the reason. */
  prepare(data: Record<string, string>, ctx: Ctx): unknown;
  codeOf(data: Record<string, string>): string;
}
interface Ctx { existing: Set<string>; categories: Map<string, string>; uoms: Map<string, string> }

const txt = (max: number) => z.string().max(max);
const opt = (v: string) => (v === '' ? null : v);
const issues = (e: z.ZodError) => e.issues.map((i) => `${i.path.join('.') || 'row'}: ${i.message}`).join('; ');

const partyRow = z.object({
  code: z.string().regex(/^[A-Za-z0-9_.-]{1,30}$/, 'letters, digits, . _ - (max 30)'), legal_name: txt(200).min(1),
  trade_name: txt(200), person_type: z.enum(['company', 'individual', '']), roles: z.string(),
  tax_id_type: z.enum(['ein', 'ssn', 'other', '']), tax_id: txt(40), country: z.string().regex(/^([A-Za-z]{2})?$/, '2-letter code'),
  email: z.union([z.literal(''), z.string().email().max(200)]), phone: txt(40), website: txt(200), notes: txt(2000), status: z.enum(['active', 'inactive', '']),
}).partial().required({ code: true, legal_name: true });

const productRow = z.object({
  sku: z.string().regex(/^[A-Za-z0-9_.\-/]{1,60}$/, 'letters, digits, . _ - / (max 60)'), name: txt(200).min(1), description: txt(2000),
  type: z.enum(['goods', 'service', 'non_stock', '']), category: txt(60), base_uom: z.string().min(1, 'required'),
  purchasable: z.string(), sellable: z.string(), status: z.enum(['active', 'inactive', '']),
}).partial().required({ sku: true, name: true, base_uom: true });

const ADAPTERS: Record<ImportEntity, Adapter> = {
  parties: {
    columns: ['code', 'legal_name', 'trade_name', 'person_type', 'roles', 'tax_id_type', 'tax_id', 'country', 'email', 'phone', 'website', 'notes', 'status'],
    codeOf: (d) => (d.code ?? '').toLowerCase(),
    prepare(d, ctx): PartyInput {
      const r = partyRow.safeParse(d); if (!r.success) throw new Error(issues(r.error));
      const v = r.data;
      const roles = (v.roles ?? '').split(/[;|\s]+/).filter(Boolean).map((x) => x.toLowerCase());
      const bad = roles.filter((x) => !['customer', 'supplier', 'employee', 'other'].includes(x));
      if (bad.length) throw new Error(`roles: unknown role "${bad[0]}" (use customer;supplier;employee;other)`);
      if (!roles.length) throw new Error('roles: at least one role is required');
      if (ctx.existing.has(v.code.toLowerCase())) throw new Error('code: a party with that code already exists');
      if (v.tax_id && !v.tax_id_type) throw new Error('tax_id_type: required when tax_id is given');
      return {
        code: v.code, legalName: v.legal_name, tradeName: opt(v.trade_name ?? ''), personType: (v.person_type || undefined) as PartyInput['personType'],
        isCustomer: roles.includes('customer'), isSupplier: roles.includes('supplier'), isEmployee: roles.includes('employee'), isOther: roles.includes('other'),
        taxIdType: (v.tax_id_type || null) as PartyInput['taxIdType'], taxId: opt(v.tax_id ?? ''), country: v.country ? v.country.toUpperCase() : undefined,
        email: opt(v.email ?? ''), phone: opt(v.phone ?? ''), website: opt(v.website ?? ''), notes: opt(v.notes ?? ''), status: (v.status || undefined) as PartyInput['status'],
      };
    },
  },
  products: {
    columns: ['sku', 'name', 'description', 'type', 'category', 'base_uom', 'purchasable', 'sellable', 'status'],
    codeOf: (d) => (d.sku ?? '').toLowerCase(),
    prepare(d, ctx): ProductInput {
      const r = productRow.safeParse(d); if (!r.success) throw new Error(issues(r.error));
      const v = r.data;
      if (ctx.existing.has(v.sku.toLowerCase())) throw new Error('sku: a product with that SKU already exists');
      const uom = ctx.uoms.get(v.base_uom.toLowerCase()); if (!uom) throw new Error(`base_uom: unit "${v.base_uom}" not found`);
      let categoryId: string | null = null;
      if (v.category) { categoryId = ctx.categories.get(v.category.toLowerCase()) ?? null; if (!categoryId) throw new Error(`category: "${v.category}" not found`); }
      let isPurchasable: boolean | undefined, isSellable: boolean | undefined;
      try { isPurchasable = parseBool(v.purchasable); } catch (e) { throw new Error(`purchasable: ${(e as Error).message}`, { cause: e }); }
      try { isSellable = parseBool(v.sellable); } catch (e) { throw new Error(`sellable: ${(e as Error).message}`, { cause: e }); }
      return { sku: v.sku, name: v.name, description: opt(v.description ?? ''), type: (v.type || undefined) as ProductInput['type'], categoryId, baseUomId: uom, isPurchasable, isSellable, status: (v.status || undefined) as ProductInput['status'] };
    },
  },
};

const cellText = (v: ExcelJS.CellValue): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((t) => t.text).join('');
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue);
    if ('text' in v) return String(v.text);
    return '';
  }
  return String(v);
};

@Injectable()
export class ImportService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool, private readonly audit: AuditService, private readonly parties: PartiesService, private readonly catalog: CatalogService) {}

  template(entity: ImportEntity) { return toCsv([...this.adapter(entity).columns], []); }
  private adapter(entity: string): Adapter { const a = ADAPTERS[entity as ImportEntity]; if (!a) throw new BadRequestException('Unknown entity'); return a; }

  private async readTable(format: ImportFormat, body: Buffer): Promise<string[][]> {
    if (!body?.length) throw new BadRequestException('The file is empty');
    if (format === 'csv') {
      try { return parseCsv(body.toString('utf8')); } catch (e) { throw new BadRequestException((e as Error).message, { cause: e }); }
    }
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(body as unknown as ArrayBuffer); } catch (e) { throw new BadRequestException('Not a valid .xlsx file', { cause: e }); }
    const ws = wb.worksheets[0]; if (!ws) throw new BadRequestException('The workbook has no sheets');
    const out: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => { const cells: string[] = []; for (let c = 1; c <= ws.columnCount; c++) cells.push(cellText(row.getCell(c).value)); out.push(cells); });
    return out;
  }

  private async context(companyId: string, entity: ImportEntity): Promise<Ctx> {
    const q = async (sql: string) => (await this.pool.query(sql, [companyId])).rows;
    if (entity === 'parties') return { existing: new Set((await q('SELECT lower(code) AS k FROM md_parties WHERE company_id = $1 AND deleted_at IS NULL')).map((r) => r.k as string)), categories: new Map(), uoms: new Map() };
    return {
      existing: new Set([...(await q('SELECT lower(sku) AS k FROM md_products WHERE company_id = $1 AND deleted_at IS NULL')), ...(await q('SELECT lower(v.sku) AS k FROM md_product_variants v JOIN md_products p ON p.id = v.product_id WHERE p.company_id = $1 AND v.deleted_at IS NULL'))].map((r) => r.k as string)),
      categories: new Map((await q('SELECT lower(code) AS k, id FROM md_categories WHERE company_id = $1 AND deleted_at IS NULL')).map((r) => [r.k as string, r.id as string])),
      uoms: new Map((await q('SELECT lower(code) AS k, id FROM md_uoms WHERE company_id = $1')).map((r) => [r.k as string, r.id as string])),
    };
  }

  /** Dry run: parses and validates every row, stores the outcome as a job, writes nothing else. */
  async preview(companyId: string, userId: string, entity: ImportEntity, format: ImportFormat, body: Buffer, filename?: string) {
    const adapter = this.adapter(entity);
    let parsed: ReturnType<typeof tableToRecords>;
    try { parsed = tableToRecords(await this.readTable(format, body), adapter.columns); } catch (e) { if (e instanceof BadRequestException) throw e; throw new BadRequestException((e as Error).message, { cause: e }); }
    if (parsed.records.length > MAX_IMPORT_ROWS) throw new BadRequestException(`Too many rows (max ${MAX_IMPORT_ROWS} per import)`);
    if (!parsed.records.length) throw new BadRequestException('The file has no data rows');
    const first = parsed.records[0]!.data;
    const required = entity === 'parties' ? ['code', 'legal_name'] : ['sku', 'name', 'base_uom'];
    const missing = required.filter((c) => !(c in first));
    if (missing.length) throw new BadRequestException(`Missing required column(s): ${missing.join(', ')}`);
    const ctx = await this.context(companyId, entity);
    const seen = new Map<string, number>();
    const rows: PreviewRow[] = parsed.records.map(({ line, data }) => {
      const errors: string[] = [];
      try { adapter.prepare(data, ctx); } catch (e) { errors.push((e as Error).message); }
      const key = adapter.codeOf(data);
      if (key) { const prev = seen.get(key); if (prev) errors.push(`duplicate of line ${prev} in this file`); else seen.set(key, line); }
      return { line, data, errors };
    });
    const errorCount = rows.filter((r) => r.errors.length).length;
    const id = uuidv7();
    await this.pool.query(
      `INSERT INTO md_import_jobs (id, company_id, entity, filename, format, total, valid_count, error_count, rows, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, companyId, entity, filename?.slice(0, 200) ?? null, format, rows.length, rows.length - errorCount, errorCount, JSON.stringify(rows), userId]);
    await this.audit.record({ entity: 'import_job', entityId: id, action: 'preview', after: { entity, total: rows.length, errors: errorCount }, companyId });
    return { ...(await this.get(companyId, id, true)), ignoredColumns: parsed.unknown };
  }

  async list(companyId: string) {
    return (await this.pool.query('SELECT id, entity, filename, format, status, total, valid_count, error_count, created_at, committed_at, undone_at FROM md_import_jobs WHERE company_id = $1 ORDER BY created_at DESC LIMIT 100', [companyId])).rows;
  }

  async get(companyId: string, id: string, withRows = true) {
    const r = (await this.pool.query('SELECT id, entity, filename, format, status, total, valid_count, error_count, rows, result, created_at, committed_at, undone_at FROM md_import_jobs WHERE id = $1 AND company_id = $2', [id, companyId])).rows[0];
    if (!r) throw new NotFoundException('Import not found');
    if (!withRows) delete r.rows;
    return r;
  }

  /** Creates the valid rows one by one (each through the normal service, so every rule and audit entry applies). */
  async commit(companyId: string, id: string) {
    const claim = await this.pool.query(`UPDATE md_import_jobs SET status = 'committed', committed_at = now() WHERE id = $1 AND company_id = $2 AND status = 'previewed' RETURNING entity, rows`, [id, companyId]);
    if (!claim.rowCount) { await this.get(companyId, id, false); throw new ConflictException('This import was already committed or cancelled'); }
    const { entity, rows } = claim.rows[0] as { entity: ImportEntity; rows: PreviewRow[] };
    const adapter = this.adapter(entity);
    const ctx = await this.context(companyId, entity);
    const created: { line: number; id: string }[] = [], failed: { line: number; error: string }[] = [];
    for (const row of rows) {
      if (row.errors.length) continue;
      try {
        const input = adapter.prepare(row.data, ctx);
        const rec = entity === 'parties' ? await this.parties.create(companyId, input as PartyInput) : await this.catalog.createProduct(companyId, input as ProductInput);
        created.push({ line: row.line, id: (rec as { id: string }).id });
        ctx.existing.add(adapter.codeOf(row.data));
      } catch (e) { failed.push({ line: row.line, error: (e as { response?: { message?: unknown } }).response?.message?.toString() ?? (e as Error).message }); }
    }
    await this.pool.query('UPDATE md_import_jobs SET result = $2 WHERE id = $1', [id, JSON.stringify({ created, failed })]);
    await this.audit.record({ entity: 'import_job', entityId: id, action: 'commit', after: { entity, created: created.length, failed: failed.length }, companyId });
    return this.get(companyId, id, false);
  }

  async cancel(companyId: string, id: string) {
    const r = await this.pool.query(`UPDATE md_import_jobs SET status = 'cancelled' WHERE id = $1 AND company_id = $2 AND status = 'previewed'`, [id, companyId]);
    if (!r.rowCount) { await this.get(companyId, id, false); throw new ConflictException('Only a previewed import can be cancelled'); }
    await this.audit.record({ entity: 'import_job', entityId: id, action: 'cancel', companyId });
    return { ok: true };
  }

  /** Removes what the import created, unless someone has edited the record since. */
  async undo(companyId: string, id: string) {
    const job = await this.get(companyId, id, false);
    if (job.status !== 'committed') throw new ConflictException('Only a committed import can be undone');
    const table = job.entity === 'parties' ? 'md_parties' : 'md_products';
    const created = (job.result?.created ?? []) as { line: number; id: string }[];
    const removed: string[] = [], kept: { id: string; reason: string }[] = [];
    for (const c of created) {
      const cur = (await this.pool.query(`SELECT version, deleted_at FROM ${table} WHERE id = $1 AND company_id = $2`, [c.id, companyId])).rows[0];
      if (!cur || cur.deleted_at) { kept.push({ id: c.id, reason: 'already deleted' }); continue; }
      if (cur.version !== 1) { kept.push({ id: c.id, reason: 'modified after import' }); continue; }
      if (job.entity === 'parties') await this.parties.remove(companyId, c.id); else await this.catalog.deleteProduct(companyId, c.id);
      removed.push(c.id);
    }
    await this.pool.query(`UPDATE md_import_jobs SET status = 'undone', undone_at = now(), result = result || $2::jsonb WHERE id = $1`, [id, JSON.stringify({ removed, kept })]);
    await this.audit.record({ entity: 'import_job', entityId: id, action: 'undo', after: { removed: removed.length, kept: kept.length }, companyId });
    return this.get(companyId, id, false);
  }

  // ---- export ----------------------------------------------------------------------
  private async exportTable(companyId: string, entity: ImportEntity): Promise<{ header: string[]; rows: string[][] }> {
    if (entity === 'parties') {
      const r = (await this.pool.query('SELECT code, legal_name, trade_name, person_type, is_customer, is_supplier, is_employee, is_other, tax_id_type, tax_id_last4, country, email, phone, website, notes, status FROM md_parties WHERE company_id = $1 AND deleted_at IS NULL ORDER BY code', [companyId])).rows;
      return {
        header: [...ADAPTERS.parties.columns],
        // Tax IDs are never exported in clear: only the masked form.
        rows: r.map((p) => [p.code, p.legal_name, p.trade_name ?? '', p.person_type, [p.is_customer && 'customer', p.is_supplier && 'supplier', p.is_employee && 'employee', p.is_other && 'other'].filter(Boolean).join(';'), p.tax_id_type ?? '', p.tax_id_last4 ? `***${p.tax_id_last4}` : '', p.country, p.email ?? '', p.phone ?? '', p.website ?? '', p.notes ?? '', p.status]),
      };
    }
    const r = (await this.pool.query(`SELECT p.sku, p.name, p.description, p.type, c.code AS category, u.code AS base_uom, p.is_purchasable, p.is_sellable, p.status FROM md_products p JOIN md_uoms u ON u.id = p.base_uom_id LEFT JOIN md_categories c ON c.id = p.category_id WHERE p.company_id = $1 AND p.deleted_at IS NULL ORDER BY p.sku`, [companyId])).rows;
    return { header: [...ADAPTERS.products.columns], rows: r.map((p) => [p.sku, p.name, p.description ?? '', p.type, p.category ?? '', p.base_uom, p.is_purchasable ? 'yes' : 'no', p.is_sellable ? 'yes' : 'no', p.status]) };
  }

  async export(companyId: string, entity: ImportEntity, format: ImportFormat): Promise<{ body: Buffer; type: string; filename: string }> {
    this.adapter(entity);
    const t = await this.exportTable(companyId, entity);
    await this.audit.record({ entity: 'export', entityId: companyId, action: 'export', after: { entity, format, rows: t.rows.length }, companyId });
    if (format === 'csv') return { body: Buffer.from('﻿' + toCsv(t.header, t.rows), 'utf8'), type: 'text/csv; charset=utf-8', filename: `${entity}.csv` };
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet(entity);
    ws.addRow(t.header).font = { bold: true };
    // Plain strings; a leading apostrophe guard mirrors the CSV one for formula-looking text.
    for (const r of t.rows) ws.addRow(r.map((c) => (/^[=+\-@\t\r]/.test(c) ? `'${c}` : c)));
    return { body: Buffer.from(await wb.xlsx.writeBuffer()), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filename: `${entity}.xlsx` };
  }
}
