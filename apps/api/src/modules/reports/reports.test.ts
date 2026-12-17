import type { INestApplication } from '@nestjs/common';
import { strFromU8, unzipSync } from 'fflate';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { toCsv, toPdf, toXlsx, type ReportData } from './exporters';
import { compile, definitionSchema, ReportError, resolveToken } from './report-rules';

const def = (d: object) => definitionSchema.parse(d);

describe('report compiler', () => {
  it('compiles a detail report with bound values only', () => {
    const c = compile(def({ dataset: 'stock', columns: ['sku', 'qty'], filters: [{ field: 'sku', op: 'contains', value: "x'; DROP TABLE users;--" }, { field: 'qty', op: 'gte', value: '5' }], sort: [{ field: 'qty', dir: 'desc' }], limit: 50 }));
    expect(c.sql).not.toMatch(/DROP|users;--/); expect(c.params).toEqual([null, "%x'; DROP TABLE users;--%", '5']);
    expect(c.sql).toMatch(/ILIKE \$2/); expect(c.sql).toMatch(/>= \$3::numeric/); expect(c.sql).toMatch(/LIMIT 51$/); expect(c.totalsSql).toMatch(/sum\(sl\.qty\)/);
  });
  it('compiles grouped reports with period grains and measures', () => {
    const c = compile(def({ dataset: 'ar_documents', groupBy: [{ field: 'doc_date', grain: 'month' }, { field: 'status' }], measures: [{ field: '*', agg: 'count' }, { field: 'total', agg: 'sum' }] }));
    expect(c.columns.map((x) => x.key)).toEqual(['doc_date_month', 'status', 'count', 'sum_total']);
    expect(c.sql).toMatch(/to_char\(d\.doc_date, 'YYYY-MM'\) AS g0/); expect(c.sql).toMatch(/GROUP BY g0, g1/); expect(c.sql).toMatch(/ORDER BY g0 ASC, g1 ASC/);
  });
  it('rejects anything outside the catalog', () => {
    const bad = (d: object, re: RegExp) => expect(() => compile(def(d))).toThrow(re);
    bad({ dataset: 'nope' }, /Unknown dataset/);
    bad({ dataset: 'stock', columns: ['sku', 'password'] }, /Unknown field/);
    bad({ dataset: 'stock', columns: ['sku', 'sku'] }, /only be chosen once/);
    bad({ dataset: 'stock', groupBy: [{ field: 'qty' }], measures: [{ field: '*', agg: 'count' }] }, /cannot be used to group/);
    bad({ dataset: 'stock', groupBy: [{ field: 'sku', grain: 'month' }], measures: [{ field: '*', agg: 'count' }] }, /only applies to date/);
    bad({ dataset: 'stock', groupBy: [{ field: 'sku' }] }, /at least one measure/);
    bad({ dataset: 'stock', measures: [{ field: 'sku', agg: 'sum' }] }, /cannot be summed/);
    bad({ dataset: 'stock', filters: [{ field: 'qty', op: 'eq', value: 'abc' }] }, /expected a number/);
    bad({ dataset: 'stock', filters: [{ field: 'type', op: 'eq', value: 'weird' }] }, /must be one of/);
    bad({ dataset: 'ar_documents', filters: [{ field: 'doc_date', op: 'gte', value: 'yesterday' }] }, /expected a date/);
    bad({ dataset: 'stock', filters: [{ field: 'qty', op: 'contains', value: '1' }] }, /text fields/);
    bad({ dataset: 'stock', filters: [{ field: 'qty', op: 'between', value: '1' }] }, /two values/);
    bad({ dataset: 'stock', sort: [{ field: 'qty', dir: 'asc' }], columns: ['sku'] }, /not in the report/);
    expect(() => definitionSchema.parse({ dataset: 'stock; DROP', columns: [] })).toThrow();
    expect(() => definitionSchema.parse({ dataset: 'stock', limit: 100000 })).toThrow();
    expect(ReportError).toBeDefined();
  });
  it('resolves relative dates', () => {
    const now = new Date('2026-03-15T10:00:00Z');
    expect(['@today', '@month_start', '@year_start', '@last_month_start', '@last_month_end', '@last_year_start', '@last_year_end', '2025-01-01'].map((t) => resolveToken(t, now)))
      .toEqual(['2026-03-15', '2026-03-01', '2026-01-01', '2026-02-01', '2026-02-28', '2025-01-01', '2025-12-31', '2025-01-01']);
  });
});

describe('exporters', () => {
  const data: ReportData = { title: 'Test', generatedAt: '2026-01-01 00:00:00 UTC', columns: [{ key: 'name', label: 'Name', type: 'text' }, { key: 'amt', label: 'Amount', type: 'money' }],
    rows: [{ name: '=HYPERLINK("x")', amt: '10.50' }, { name: 'Smith, "Jr"', amt: '2.00' }, { name: 'Ünï', amt: null }], totals: { amt: '12.50' } };
  it('CSV escapes quotes and neutralises formulas', () => {
    const csv = toCsv(data);
    expect(csv.startsWith('\uFEFFName,Amount\r\n')).toBe(true); expect(csv).toContain(`'=HYPERLINK("x")`.replace(/"/g, '""'));
    expect(csv).toContain('"Smith, ""Jr""",2.00'); expect(csv.trim().split('\r\n').at(-1)).toBe('Total,12.50');
  });
  it('XLSX is a zip with numeric money cells and inert text', () => {
    const z = unzipSync(toXlsx(data));
    expect(Object.keys(z).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
    const sheet = strFromU8(z['xl/worksheets/sheet1.xml']!);
    expect(sheet).toContain('<c r="B2" s="2"><v>10.5</v></c>'); expect(sheet).toContain('&apos;=HYPERLINK(&quot;x&quot;)'); expect(sheet).toContain('<c r="B5" s="4"><v>12.5</v></c>');
  });
  it('PDF is well formed and paginates', () => {
    const many: ReportData = { ...data, rows: Array.from({ length: 120 }, (_, i) => ({ name: `Row ${i}`, amt: '1.00' })) };
    const pdf = Buffer.from(toPdf(many)).toString('latin1');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true); expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pdf).toMatch(/\/Count 4/); expect(pdf).toContain('(Page 1 of 4)'); expect(pdf).toContain('(Page 4 of 4)'); expect(pdf).toContain('(Total)');
    const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]); expect(pdf.slice(xref, xref + 4)).toBe('xref');
  });
});

describe('reports API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, limited: string, other: string, wh: string;
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, token = admin, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': co }).send(body);
  const bin = (path: string, body: object, token = admin) => http().post(`/api/v1/${path}`).set({ Authorization: `Bearer ${token}`, 'X-Company-Id': c1 }).send(body).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
  const run = (d: object, token = admin, co = c1) => api('post', 'reports/run', d, token, co);
  const today = new Date().toISOString().slice(0, 10);
  const login = async (email: string, password: string) => (await http().post('/api/v1/auth/login').send({ email, password }).expect(201)).body.accessToken as string;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    const fy = (await api('post', 'gl/fiscal-years', { startYear: new Date().getFullYear() }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('post', 'inv/gl/setup').expect(201);
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const prod = async (sku: string, name: string) => (await api('post', 'catalog/products', { sku, name, baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    const [p1, p2, p3] = [await prod('A-1', 'Alpha item'), await prod('B-2', 'Beta item'), await prod('C-3', '=SUM(1+1)')];
    for (const p of [p1, p2, p3]) await api('put', `inv/valuation/${p}`, { method: 'fifo' }).expect(200);
    wh = (await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201)).body.id;
    const w2 = (await api('post', 'inv/warehouses', { code: 'W2', name: 'Two' }).expect(201)).body.id;
    const loc = async (w: string) => (await ctx.pool.query(`SELECT id FROM inv_locations WHERE warehouse_id = $1 ORDER BY code LIMIT 1`, [w])).rows[0].id as string;
    const [l1, l2] = [await loc(wh), await loc(w2)];
    for (const [p, l, q, cost] of [[p1, l1, '10', '2'], [p2, l1, '5', '4'], [p3, l2, '7', '3'], [p1, l2, '3', '2']] as const) await api('post', 'inv/moves', { movementType: 'RECEIPT', date: today, lines: [{ productId: p, locationId: l, qty: q, unitCost: cost }] }).expect(201);
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'report_runner', name: 'Report runner' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['rpt.reports.run', 'rpt.reports.manage', 'inv.moves.read'] }).expect(200);
    const mk = async (email: string) => { const u = (await http().post('/api/v1/iam/users').set(h).send({ email, fullName: email, password: 'Report-Pass-12345' }).expect(201)).body.id; await http().put(`/api/v1/iam/users/${u}/roles`).set(h).send({ roleIds: [role] }).expect(200); };
    await mk('limited@x.local'); await mk('other@x.local');
    limited = await login('limited@x.local', 'Report-Pass-12345'); other = await login('other@x.local', 'Report-Pass-12345');
  });
  afterAll(async () => { await ctx.close(); });

  it('lists only the datasets the user may read', async () => {
    const all = (await api('get', 'reports/datasets').expect(200)).body.map((d: { id: string }) => d.id);
    expect(all).toEqual(expect.arrayContaining(['gl_entries', 'stock', 'sales_lines']));
    expect((await api('get', 'reports/datasets', undefined, limited).expect(200)).body.map((d: { id: string }) => d.id)).toEqual(['stock']);
    expect((await api('get', 'reports/presets', undefined, limited).expect(200)).body.map((p: { id: string }) => p.id)).toEqual(['stock-by-warehouse']);
  });

  it('runs detail, grouped, sorted and filtered reports with totals', async () => {
    const d = (await run({ dataset: 'stock', columns: ['sku', 'warehouse', 'qty'], sort: [{ field: 'sku', dir: 'asc' }] }).expect(201)).body;
    expect(d.rowCount).toBe(4); expect(d.rows[0]).toMatchObject({ sku: 'A-1' }); expect(Number(d.totals.qty)).toBe(25); expect(d.truncated).toBe(false);
    const g = (await run({ dataset: 'stock', groupBy: [{ field: 'warehouse' }], measures: [{ field: 'qty', agg: 'sum' }, { field: '*', agg: 'count' }], sort: [{ field: 'sum_qty', dir: 'desc' }] }).expect(201)).body;
    expect(g.rows.map((r: Record<string, string>) => [r.warehouse, Number(r.sum_qty), Number(r.count)])).toEqual([['W1', 15, 2], ['W2', 10, 2]]); expect(Number(g.totals.sum_qty)).toBe(25); expect(Number(g.totals.count)).toBe(4);
    const f = (await run({ dataset: 'stock', columns: ['sku', 'qty'], filters: [{ field: 'qty', op: 'between', value: '5', value2: '9' }] }).expect(201)).body;
    expect(f.rows.map((r: { sku: string }) => r.sku).sort()).toEqual(['B-2', 'C-3']);
    expect((await run({ dataset: 'stock', columns: ['sku'], filters: [{ field: 'sku', op: 'in', value: ['A-1', 'B-2'] }] }).expect(201)).body.rowCount).toBe(3);
    expect((await run({ dataset: 'stock', columns: ['sku'], filters: [{ field: 'product', op: 'contains', value: 'ALPHA' }] }).expect(201)).body.rowCount).toBe(2);
    expect((await run({ dataset: 'stock', columns: ['sku'], filters: [{ field: 'sku', op: 'contains', value: "'; DROP TABLE md_products;--" }] }).expect(201)).body.rowCount).toBe(0);
    expect((await ctx.pool.query('SELECT count(*)::int AS n FROM md_products')).rows[0].n).toBe(3);
    const t = (await run({ dataset: 'stock', columns: ['sku'], limit: 2 }).expect(201)).body;
    expect(t).toMatchObject({ rowCount: 2, truncated: true });
  });

  it('reports on the ledger: grouped by month and account type, balanced', async () => {
    const m = (await run({ dataset: 'gl_entries', groupBy: [{ field: 'entry_date', grain: 'month' }], measures: [{ field: 'debit', agg: 'sum' }, { field: 'credit', agg: 'sum' }], filters: [{ field: 'entry_date', op: 'gte', value: '@year_start' }] }).expect(201)).body;
    expect(m.rows).toHaveLength(1); expect(m.rows[0].entry_date_month).toBe(today.slice(0, 7));
    expect(m.totals.sum_debit).toBe(m.totals.sum_credit); expect(Number(m.totals.sum_debit)).toBe(10 * 2 + 5 * 4 + 7 * 3 + 3 * 2);
    const byType = (await run({ dataset: 'gl_entries', groupBy: [{ field: 'account_type' }], measures: [{ field: 'net', agg: 'sum' }] }).expect(201)).body;
    expect(byType.rows.map((r: Record<string, string>) => r.account_type).sort()).toEqual(['asset', 'liability']);
    expect(Number(byType.totals.sum_net)).toBe(0);
  });

  it('enforces permissions, validation and company isolation', async () => {
    await run({ dataset: 'gl_entries' }, limited).expect(403);
    await api('post', 'reports/export', { format: 'csv', definition: { dataset: 'stock' } }, limited).expect(403); // no export permission
    await run({ dataset: 'stock', columns: ['nope'] }).expect(400);
    await run({ dataset: 'stock', limit: 5000000 }).expect(400);
    expect((await run({ dataset: 'stock' }, admin, c2).expect(201)).body.rowCount).toBe(0);
    const noPerm = (await http().post('/api/v1/iam/users').set({ Authorization: `Bearer ${admin}` }).send({ email: 'none@x.local', fullName: 'n', password: 'Report-Pass-12345' }).expect(201)).body.id; expect(noPerm).toBeTruthy();
    await run({ dataset: 'stock' }, await login('none@x.local', 'Report-Pass-12345')).expect(403);
  });

  it('exports CSV, Excel and PDF, with inert formulas and an audit trail', async () => {
    const d = { dataset: 'stock', columns: ['sku', 'product', 'qty'], sort: [{ field: 'sku', dir: 'asc' }] };
    const csv = await bin('reports/export', { format: 'csv', title: 'Stock list', definition: d }).expect(201);
    expect(csv.headers['content-type']).toMatch(/text\/csv/); expect(csv.headers['content-disposition']).toContain('Stock_list.csv');
    const text = csv.body.toString('utf8'); expect(text).toContain("C-3,'=SUM(1+1),7"); expect(text.trim().split('\r\n').at(-1)).toBe('Total,,25.000000');
    const x = await bin('reports/export', { format: 'xlsx', definition: d }).expect(201);
    expect(strFromU8(unzipSync(new Uint8Array(x.body))['xl/worksheets/sheet1.xml']!)).toContain('A-1');
    const p = await bin('reports/export', { format: 'pdf', definition: d }).expect(201);
    expect(p.headers['content-type']).toBe('application/pdf'); expect(p.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await ctx.pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity = 'report' AND action = 'export'`)).rows[0].n).toBe(3);
    await bin('reports/export', { format: 'csv' }).expect(400);
  });

  it('saves, shares, edits and runs saved reports', async () => {
    const body = { name: 'Stock by warehouse', description: 'weekly', definition: { dataset: 'stock', groupBy: [{ field: 'warehouse' }], measures: [{ field: 'qty', agg: 'sum' }] } };
    const s = (await api('post', 'reports/saved', body, limited).expect(201)).body;
    await api('post', 'reports/saved', body, limited).expect(409);
    await api('post', 'reports/saved', { ...body, name: 'Nope', definition: { dataset: 'gl_entries' } }, limited).expect(403);
    expect((await api('get', 'reports/saved', undefined, other).expect(200)).body.map((r: { name: string }) => r.name)).toEqual(['Stock by warehouse']); // shared
    expect((await api('post', `reports/saved/${s.id}/run`, {}, other).expect(201)).body.rowCount).toBe(2);
    await api('put', `reports/saved/${s.id}`, { name: 'Hijack', version: 1 }, other).expect(403);
    await api('put', `reports/saved/${s.id}`, { name: 'Stock per warehouse', version: 1 }, limited).expect(200);
    await api('put', `reports/saved/${s.id}`, { name: 'Again', version: 1 }, limited).expect(409);
    await api('put', `reports/saved/${s.id}`, { shared: false, version: 2 }, limited).expect(200);
    await api('get', `reports/saved/${s.id}`, undefined, other).expect(404); // private now
    await api('put', `reports/saved/${s.id}`, { name: 'By admin', version: 3 }, admin).expect(404); // private to the owner, even for admin
    const x = await bin('reports/export', { format: 'csv', reportId: s.id }, admin); expect(x.status).toBe(404);
    await api('delete', `reports/saved/${s.id}`, undefined, limited).expect(200);
    expect((await api('get', 'reports/saved', undefined, limited).expect(200)).body).toHaveLength(0);
  });
});
