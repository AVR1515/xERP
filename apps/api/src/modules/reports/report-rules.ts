import { z } from 'zod';
import { DATASETS, type Dataset, type Field, datasetById } from './datasets';

export const GRAINS = ['day', 'month', 'quarter', 'year'] as const;
export const AGGS = ['sum', 'count', 'avg', 'min', 'max'] as const;
export const OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'contains', 'between', 'isnull', 'notnull'] as const;
export const TOKENS = ['@today', '@month_start', '@year_start', '@last_month_start', '@last_month_end', '@last_year_start', '@last_year_end'] as const;
export const MAX_LIMIT = 10_000;

const name = z.string().regex(/^[a-z_]{1,40}$/);
const val = z.union([z.string().max(200), z.number()]).transform(String);
export const definitionSchema = z.object({
  dataset: name,
  columns: z.array(name).max(30).optional(),
  groupBy: z.array(z.object({ field: name, grain: z.enum(GRAINS).optional() })).max(4).optional(),
  measures: z.array(z.object({ field: z.union([name, z.literal('*')]), agg: z.enum(AGGS) })).max(10).optional(),
  filters: z.array(z.object({ field: name, op: z.enum(OPS), value: z.union([val, z.array(val).max(50)]).optional(), value2: val.optional() })).max(20).optional(),
  sort: z.array(z.object({ field: z.string().regex(/^[a-z_*]{1,60}$/), dir: z.enum(['asc', 'desc']) })).max(4).optional(),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional(),
});
export type Definition = z.infer<typeof definitionSchema>;
export interface OutColumn { key: string; label: string; type: 'text' | 'number' | 'money' | 'date' }
export interface Compiled { aliases: string[]; sql: string; totalsSql: string | null; params: unknown[]; totalsParams: unknown[]; columns: OutColumn[]; grouped: boolean; limit: number }

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
/** Relative dates so saved and scheduled reports stay current. */
export function resolveToken(v: string, now = new Date()): string {
  const y = now.getUTCFullYear(), mo = now.getUTCMonth();
  switch (v) {
    case '@today': return iso(now);
    case '@month_start': return iso(new Date(Date.UTC(y, mo, 1)));
    case '@year_start': return iso(new Date(Date.UTC(y, 0, 1)));
    case '@last_month_start': return iso(new Date(Date.UTC(y, mo - 1, 1)));
    case '@last_month_end': return iso(new Date(Date.UTC(y, mo, 0)));
    case '@last_year_start': return iso(new Date(Date.UTC(y - 1, 0, 1)));
    case '@last_year_end': return iso(new Date(Date.UTC(y - 1, 11, 31)));
    default: return v;
  }
}

const field = (ds: Dataset, n: string): Field => { const f = ds.fields.find((x) => x.name === n); if (!f) throw new ReportError(`Unknown field "${n}" in ${ds.id}`); return f; };
export class ReportError extends Error {}
const NUM = /^-?\d{1,18}(\.\d{1,6})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateExpr = (sql: string, grain?: (typeof GRAINS)[number]) => {
  switch (grain) {
    case 'month': return `to_char(${sql}, 'YYYY-MM')`;
    case 'quarter': return `to_char(${sql}, 'YYYY-"Q"Q')`;
    case 'year': return `to_char(${sql}, 'YYYY')`;
    default: return `to_char(${sql}, 'YYYY-MM-DD')`;
  }
};
const selectExpr = (f: Field, grain?: (typeof GRAINS)[number]) => (f.type === 'date' ? dateExpr(f.sql, grain) : f.type === 'money' ? `round(${f.sql}, 2)` : `(${f.sql})`);

function filterSql(ds: Dataset, flt: NonNullable<Definition['filters']>[number], params: unknown[], now: Date): string {
  const f = field(ds, flt.field);
  const bind = (raw: string) => {
    let v = raw;
    if (f.type === 'date') { v = resolveToken(raw, now); if (!DATE.test(v)) throw new ReportError(`"${f.label}": expected a date (YYYY-MM-DD) or a relative date`); }
    else if (f.type === 'number' || f.type === 'money') { if (!NUM.test(v)) throw new ReportError(`"${f.label}": expected a number`); }
    else if (f.type === 'enum' && !f.values!.includes(v)) throw new ReportError(`"${f.label}": must be one of ${f.values!.join(', ')}`);
    params.push(v); return `$${params.length}`;
  };
  const one = () => { if (flt.value === undefined || Array.isArray(flt.value)) throw new ReportError(`"${f.label}": a single value is required`); return flt.value; };
  const cast = f.type === 'date' ? '::date' : f.type === 'number' || f.type === 'money' ? '::numeric' : '';
  switch (flt.op) {
    case 'eq': return `(${f.sql}) = ${bind(one())}${cast}`;
    case 'ne': return `(${f.sql}) IS DISTINCT FROM ${bind(one())}${cast}`;
    case 'gt': case 'gte': case 'lt': case 'lte': {
      if (f.type === 'text' || f.type === 'enum') throw new ReportError(`"${f.label}": comparison needs a number or date field`);
      return `(${f.sql}) ${{ gt: '>', gte: '>=', lt: '<', lte: '<=' }[flt.op]} ${bind(one())}${cast}`;
    }
    case 'between': {
      if (f.type === 'text' || f.type === 'enum') throw new ReportError(`"${f.label}": between needs a number or date field`);
      if (flt.value === undefined || Array.isArray(flt.value) || flt.value2 === undefined) throw new ReportError(`"${f.label}": between needs two values`);
      return `(${f.sql}) BETWEEN ${bind(flt.value)}${cast} AND ${bind(flt.value2)}${cast}`;
    }
    case 'in': {
      const vs = Array.isArray(flt.value) ? flt.value : flt.value === undefined ? [] : [flt.value];
      if (!vs.length) throw new ReportError(`"${f.label}": give at least one value`);
      return `(${f.sql}) IN (${vs.map((x) => `${bind(x)}${cast}`).join(', ')})`;
    }
    case 'contains': {
      if (f.type !== 'text') throw new ReportError(`"${f.label}": contains works on text fields`);
      params.push(`%${one().replace(/[\\%_]/g, '\\$&')}%`); return `(${f.sql}) ILIKE $${params.length}`;
    }
    case 'isnull': return `(${f.sql}) IS NULL`;
    case 'notnull': return `(${f.sql}) IS NOT NULL`;
  }
}

/** Turns a validated declarative definition into parameterised SQL. Only dataset fields, fixed operators and generated aliases reach the SQL text; every value is a bound parameter. */
export function compile(def: Definition, now = new Date()): Compiled {
  const ds = datasetById(def.dataset);
  if (!ds) throw new ReportError(`Unknown dataset "${def.dataset}"`);
  const params: unknown[] = []; // $1 is the company, supplied by the caller
  params.push(null);
  const where = (def.filters ?? []).map((f) => filterSql(ds, f, params, now));
  const whereSql = where.length ? ` AND ${where.join(' AND ')}` : '';
  const limit = def.limit ?? 1000;
  const grouped = !!(def.groupBy?.length || def.measures?.length);
  const columns: OutColumn[] = []; const aliases: string[] = []; const selects: string[] = []; const order: string[] = []; const sortable = new Map<string, string>();
  let totalsSql: string | null;
  if (!grouped) {
    const cols = def.columns?.length ? def.columns : ds.defaultColumns;
    if (new Set(cols).size !== cols.length) throw new ReportError('A column can only be chosen once');
    cols.forEach((cn, i) => { const f = field(ds, cn); selects.push(`${selectExpr(f)} AS c${i}`); aliases.push(`c${i}`); columns.push({ key: f.name, label: f.label, type: f.type === 'enum' ? 'text' : f.type }); sortable.set(f.name, `c${i}`); });
    const sums = cols.map((cn, i) => ({ f: field(ds, cn), i })).filter((x) => x.f.type === 'money' || x.f.type === 'number');
    totalsSql = sums.length ? `SELECT ${sums.map((x) => `${x.f.type === 'money' ? `round(sum(${x.f.sql}), 2)` : `sum(${x.f.sql})`} AS c${x.i}`).join(', ')} FROM ${ds.from}${whereSql}` : null;
  } else {
    const groups = def.groupBy ?? []; const measures = def.measures ?? [];
    if (!measures.length) throw new ReportError('Choose at least one measure to group by');
    const keys = new Set<string>();
    groups.forEach((g, i) => {
      const f = field(ds, g.field);
      if (!f.groupable) throw new ReportError(`"${f.label}" cannot be used to group`);
      if (g.grain && f.type !== 'date') throw new ReportError(`"${f.label}": a period only applies to date fields`);
      const key = g.grain ? `${f.name}_${g.grain}` : f.name; if (keys.has(key)) throw new ReportError(`Duplicate grouping "${key}"`); keys.add(key);
      const expr = f.type === 'date' ? dateExpr(f.sql, g.grain ?? 'day') : `(${f.sql})`;
      selects.push(`${expr} AS g${i}`); aliases.push(`g${i}`); columns.push({ key, label: g.grain ? `${f.label} (${g.grain})` : f.label, type: f.type === 'date' ? 'date' : f.type === 'enum' ? 'text' : (f.type as 'text') }); sortable.set(key, `g${i}`); sortable.set(f.name, `g${i}`);
      order.push(`g${i} ASC`);
    });
    const aggSql: string[] = []; const aggAll: string[] = [];
    measures.forEach((ms, i) => {
      let expr: string; let type: OutColumn['type'] = 'number'; let label: string; let key: string;
      if (ms.agg === 'count') { expr = ms.field === '*' ? 'count(*)' : `count(${field(ds, ms.field).sql})`; key = ms.field === '*' ? 'count' : `count_${ms.field}`; label = ms.field === '*' ? 'Count' : `Count of ${field(ds, ms.field).label}`; }
      else {
        if (ms.field === '*') throw new ReportError(`${ms.agg} needs a field`);
        const f = field(ds, ms.field);
        if (!f.measurable) { if (ms.agg === 'sum' || ms.agg === 'avg') throw new ReportError(`"${f.label}" cannot be ${ms.agg === 'sum' ? 'summed' : 'averaged'}`); }
        const base = ms.agg === 'sum' || ms.agg === 'avg' ? `${ms.agg}(${f.sql})` : `${ms.agg}(${f.type === 'date' ? dateExpr(f.sql) : `(${f.sql})`})`;
        expr = f.type === 'money' ? `round(${base}, 2)` : base; type = f.type === 'money' ? 'money' : f.type === 'date' && (ms.agg === 'min' || ms.agg === 'max') ? 'date' : f.type === 'text' || f.type === 'enum' ? 'text' : 'number';
        key = `${ms.agg}_${f.name}`; label = `${ms.agg[0]!.toUpperCase()}${ms.agg.slice(1)} of ${f.label}`;
      }
      if (keys.has(key)) throw new ReportError(`Duplicate measure "${key}"`); keys.add(key);
      selects.push(`${expr} AS m${i}`); aliases.push(`m${i}`); aggAll.push(`${expr} AS m${i}`); aggSql.push(expr); columns.push({ key, label, type }); sortable.set(key, `m${i}`);
    });
    totalsSql = `SELECT ${aggAll.join(', ')} FROM ${ds.from}${whereSql}`;
  }
  for (const s of def.sort ?? []) { const a = sortable.get(s.field); if (!a) throw new ReportError(`Cannot sort by "${s.field}": it is not in the report`); }
  const sortSql = (def.sort ?? []).map((s) => `${sortable.get(s.field)} ${s.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`);
  const orderSql = sortSql.length ? sortSql : order;
  const group = grouped && (def.groupBy?.length ?? 0) ? ` GROUP BY ${(def.groupBy ?? []).map((_, i) => `g${i}`).join(', ')}` : '';
  // GROUP BY on select aliases: PostgreSQL allows output-column aliases there.
  const sql = `SELECT ${selects.join(', ')} FROM ${ds.from}${whereSql}${group}${orderSql.length ? ` ORDER BY ${orderSql.join(', ')}` : ''} LIMIT ${limit + 1}`;
  return { aliases, sql, totalsSql, params, totalsParams: params, columns, grouped, limit };
}

export const publicDatasets = () => DATASETS.map((d) => ({ id: d.id, label: d.label, description: d.description, permission: d.permission, defaultColumns: d.defaultColumns,
  fields: d.fields.map((f) => ({ name: f.name, label: f.label, type: f.type, values: f.values, groupable: !!f.groupable, measurable: !!f.measurable })) }));

/** Built-in starting points, runnable as they are or saved as a copy. */
export const PRESETS: { id: string; name: string; definition: Definition }[] = [
  { id: 'gl-by-account', name: 'Ledger activity by account (year to date)', definition: { dataset: 'gl_entries', groupBy: [{ field: 'account_code' }, { field: 'account_name' }], measures: [{ field: 'debit', agg: 'sum' }, { field: 'credit', agg: 'sum' }, { field: 'net', agg: 'sum' }], filters: [{ field: 'entry_date', op: 'gte', value: '@year_start' }] } },
  { id: 'sales-by-customer', name: 'Sales by customer and month', definition: { dataset: 'sales_lines', groupBy: [{ field: 'customer' }, { field: 'order_date', grain: 'month' }], measures: [{ field: '*', agg: 'count' }, { field: 'amount', agg: 'sum' }], filters: [{ field: 'status', op: 'ne', value: 'cancelled' }] } },
  { id: 'ar-by-status', name: 'Customer documents by status', definition: { dataset: 'ar_documents', groupBy: [{ field: 'status' }], measures: [{ field: '*', agg: 'count' }, { field: 'total', agg: 'sum' }] } },
  { id: 'ap-open', name: 'Supplier documents due this year', definition: { dataset: 'ap_documents', columns: ['due_date', 'supplier', 'supplier_ref', 'status', 'total'], filters: [{ field: 'status', op: 'ne', value: 'void' }, { field: 'due_date', op: 'gte', value: '@year_start' }], sort: [{ field: 'due_date', dir: 'asc' }] } },
  { id: 'stock-by-warehouse', name: 'Stock by warehouse', definition: { dataset: 'stock', groupBy: [{ field: 'warehouse' }], measures: [{ field: 'qty', agg: 'sum' }, { field: '*', agg: 'count' }] } },
  { id: 'pos-daily', name: 'Point-of-sale sales by day', definition: { dataset: 'pos_sales', groupBy: [{ field: 'sale_date', grain: 'day' }], measures: [{ field: '*', agg: 'count' }, { field: 'total', agg: 'sum' }], filters: [{ field: 'status', op: 'eq', value: 'completed' }] } },
];
