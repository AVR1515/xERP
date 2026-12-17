import Decimal from 'decimal.js';
import { z } from 'zod';
import { definitionSchema, type Definition } from './report-rules';

export const UNITS = ['day', 'month', 'quarter', 'year'] as const;
const name = z.string().regex(/^[a-z_]{1,40}$/);
const val = z.union([z.string().max(200), z.number()]).transform(String);
const filter = z.object({ field: name, op: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'contains', 'between', 'isnull', 'notnull']), value: z.union([val, z.array(val).max(50)]).optional(), value2: val.optional() });
const id = z.string().regex(/^[a-z0-9_-]{1,40}$/i);
const title = z.string().trim().min(1).max(80);
const span = z.number().int().min(1).max(3).optional();

export const kpiSchema = z.object({
  dataset: name, field: z.union([name, z.literal('*')]), agg: z.enum(['sum', 'count', 'avg', 'min', 'max']), filters: z.array(filter).max(10).optional(),
  period: z.object({ dateField: name, unit: z.enum(UNITS), compare: z.boolean().optional() }).optional(),
  format: z.enum(['money', 'number']).optional(), goodWhen: z.enum(['up', 'down']).optional(),
});
export type Kpi = z.infer<typeof kpiSchema>;
export const widgetSchema = z.discriminatedUnion('type', [
  z.object({ id, type: z.literal('kpi'), title, span, kpi: kpiSchema }),
  z.object({ id, type: z.literal('chart'), title, span, chart: z.enum(['bar', 'line', 'pie']), definition: definitionSchema }),
  z.object({ id, type: z.literal('table'), title, span, definition: definitionSchema }),
]);
export type Widget = z.infer<typeof widgetSchema>;
export const widgetsSchema = z.array(widgetSchema).max(24).refine((w) => new Set(w.map((x) => x.id)).size === w.length, 'Widget ids must be unique');

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
/** The calendar period containing `now`, shifted back by `back` periods. */
export function periodRange(unit: (typeof UNITS)[number], now: Date, back = 0): { from: string; to: string } {
  const y = now.getUTCFullYear(), m = now.getUTCMonth(), d = now.getUTCDate();
  switch (unit) {
    case 'day': { const x = new Date(Date.UTC(y, m, d - back)); return { from: iso(x), to: iso(x) }; }
    case 'month': return { from: iso(new Date(Date.UTC(y, m - back, 1))), to: iso(new Date(Date.UTC(y, m - back + 1, 0))) };
    case 'quarter': { const q = Math.floor(m / 3) * 3 - back * 3; return { from: iso(new Date(Date.UTC(y, q, 1))), to: iso(new Date(Date.UTC(y, q + 3, 0))) }; }
    case 'year': return { from: iso(new Date(Date.UTC(y - back, 0, 1))), to: iso(new Date(Date.UTC(y - back, 11, 31))) };
  }
}
/** Percentage change versus the previous period; null when there is nothing to compare with. */
export function deltaPct(cur: string | null, prev: string | null): string | null {
  if (cur === null || prev === null) return null;
  const p = new Decimal(prev); if (p.isZero()) return null;
  return new Decimal(cur).minus(p).div(p.abs()).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_EVEN).toFixed(1);
}
export function trend(delta: string | null, goodWhen: 'up' | 'down' = 'up'): 'good' | 'bad' | 'neutral' {
  if (delta === null || new Decimal(delta).isZero()) return 'neutral';
  return (new Decimal(delta).gt(0) ? 'up' : 'down') === goodWhen ? 'good' : 'bad';
}
export const kpiKey = (k: Kpi) => (k.agg === 'count' && k.field === '*' ? 'count' : k.agg === 'count' ? `count_${k.field}` : `${k.agg}_${k.field}`);
export function kpiDefinition(k: Kpi, range?: { from: string; to: string }): Definition {
  return definitionSchema.parse({ dataset: k.dataset, measures: [{ field: k.field, agg: k.agg }], filters: [...(k.filters ?? []), ...(range && k.period ? [{ field: k.period.dateField, op: 'between', value: range.from, value2: range.to }] : [])] });
}

type P = { id: string; name: string; description: string; widgets: Widget[] };
const w = (x: Widget) => x;
export const DASHBOARD_PRESETS: P[] = [
  { id: 'finance', name: 'Finance overview', description: 'Billing, supplier invoices and ledger activity.', widgets: [
    w({ id: 'ar-month', type: 'kpi', title: 'Customer invoices this month', kpi: { dataset: 'ar_documents', field: 'total', agg: 'sum', format: 'money', goodWhen: 'up', filters: [{ field: 'kind', op: 'eq', value: 'invoice' }, { field: 'status', op: 'eq', value: 'posted' }], period: { dateField: 'doc_date', unit: 'month', compare: true } } }),
    w({ id: 'ap-month', type: 'kpi', title: 'Supplier invoices this month', kpi: { dataset: 'ap_documents', field: 'total', agg: 'sum', format: 'money', goodWhen: 'down', filters: [{ field: 'kind', op: 'eq', value: 'invoice' }, { field: 'status', op: 'eq', value: 'posted' }], period: { dateField: 'doc_date', unit: 'month', compare: true } } }),
    w({ id: 'ar-docs', type: 'kpi', title: 'Customer documents this year', kpi: { dataset: 'ar_documents', field: '*', agg: 'count', format: 'number', goodWhen: 'up', filters: [{ field: 'status', op: 'ne', value: 'void' }], period: { dateField: 'doc_date', unit: 'year', compare: true } } }),
    w({ id: 'ar-status', type: 'chart', title: 'Customer documents by status', chart: 'pie', span: 1, definition: { dataset: 'ar_documents', groupBy: [{ field: 'status' }], measures: [{ field: 'total', agg: 'sum' }] } }),
    w({ id: 'gl-month', type: 'chart', title: 'Ledger debits by month', chart: 'bar', span: 2, definition: { dataset: 'gl_entries', groupBy: [{ field: 'entry_date', grain: 'month' }], measures: [{ field: 'debit', agg: 'sum' }], filters: [{ field: 'entry_date', op: 'gte', value: '@year_start' }] } }),
    w({ id: 'ap-due', type: 'table', title: 'Supplier documents due soon', span: 3, definition: { dataset: 'ap_documents', columns: ['due_date', 'supplier', 'supplier_ref', 'status', 'total'], filters: [{ field: 'status', op: 'eq', value: 'posted' }, { field: 'due_date', op: 'gte', value: '@today' }], sort: [{ field: 'due_date', dir: 'asc' }], limit: 8 } }),
  ] },
  { id: 'sales', name: 'Sales overview', description: 'Order value, customers and point-of-sale takings.', widgets: [
    w({ id: 'so-month', type: 'kpi', title: 'Ordered this month', kpi: { dataset: 'sales_lines', field: 'amount', agg: 'sum', format: 'money', goodWhen: 'up', filters: [{ field: 'status', op: 'ne', value: 'cancelled' }], period: { dateField: 'order_date', unit: 'month', compare: true } } }),
    w({ id: 'so-lines', type: 'kpi', title: 'Order lines this month', kpi: { dataset: 'sales_lines', field: '*', agg: 'count', format: 'number', goodWhen: 'up', filters: [{ field: 'status', op: 'ne', value: 'cancelled' }], period: { dateField: 'order_date', unit: 'month', compare: true } } }),
    w({ id: 'pos-today', type: 'kpi', title: 'POS sales today', kpi: { dataset: 'pos_sales', field: 'total', agg: 'sum', format: 'money', goodWhen: 'up', filters: [{ field: 'status', op: 'eq', value: 'completed' }], period: { dateField: 'sale_date', unit: 'day', compare: true } } }),
    w({ id: 'by-customer', type: 'chart', title: 'Sales by customer', chart: 'bar', span: 2, definition: { dataset: 'sales_lines', groupBy: [{ field: 'customer' }], measures: [{ field: 'amount', agg: 'sum' }], filters: [{ field: 'status', op: 'ne', value: 'cancelled' }], sort: [{ field: 'sum_amount', dir: 'desc' }], limit: 8 } }),
    w({ id: 'by-status', type: 'chart', title: 'Order lines by status', chart: 'pie', definition: { dataset: 'sales_lines', groupBy: [{ field: 'status' }], measures: [{ field: '*', agg: 'count' }] } }),
    w({ id: 'pos-days', type: 'chart', title: 'POS sales by day', chart: 'line', span: 3, definition: { dataset: 'pos_sales', groupBy: [{ field: 'sale_date', grain: 'day' }], measures: [{ field: 'total', agg: 'sum' }], filters: [{ field: 'status', op: 'eq', value: 'completed' }] } }),
  ] },
  { id: 'inventory', name: 'Inventory overview', description: 'Stock on hand by warehouse and product.', widgets: [
    w({ id: 'units', type: 'kpi', title: 'Units on hand', kpi: { dataset: 'stock', field: 'qty', agg: 'sum', format: 'number' } }),
    w({ id: 'skus', type: 'kpi', title: 'Stocked product locations', kpi: { dataset: 'stock', field: '*', agg: 'count', format: 'number', filters: [{ field: 'qty', op: 'gt', value: '0' }] } }),
    w({ id: 'by-wh', type: 'chart', title: 'Units by warehouse', chart: 'bar', span: 2, definition: { dataset: 'stock', groupBy: [{ field: 'warehouse' }], measures: [{ field: 'qty', agg: 'sum' }] } }),
    w({ id: 'top', type: 'table', title: 'Largest stock positions', span: 3, definition: { dataset: 'stock', columns: ['sku', 'product', 'warehouse', 'qty'], sort: [{ field: 'qty', dir: 'desc' }], limit: 8 } }),
  ] },
];
