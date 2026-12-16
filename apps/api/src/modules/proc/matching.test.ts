import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { evaluateMatch, varianceLines } from './matching-rules';

const tol = { qtyPct: '0', pricePct: '2', amount: '0.5' };
const base = { qty: '4', unitPrice: '5', lineTotal: '20.00', po: { status: 'approved', qty: '10', price: '5' }, receivedNet: '4', invoicedBefore: '0' };

describe('three-way match rules', () => {
  it('accepts an exact match and flags nothing', () => {
    expect(evaluateMatch(base, tol)).toEqual({ exceptions: [], varianceAmount: '0.00', poValue: '20.00' });
  });
  it('flags quantities above what was received or ordered, and unapproved orders', () => {
    expect(evaluateMatch({ ...base, qty: '5', lineTotal: '25.00' }, tol).exceptions.map((e) => e.code)).toEqual(['qty_exceeds_received']);
    expect(evaluateMatch({ ...base, qty: '4', receivedNet: '12', invoicedBefore: '8' }, tol).exceptions.map((e) => e.code)).toEqual(['qty_exceeds_ordered']);
    expect(evaluateMatch({ ...base, po: { ...base.po, status: 'draft' } }, tol).exceptions.map((e) => e.code)).toEqual(['order_not_approved']);
    expect(evaluateMatch({ ...base, qty: '5', lineTotal: '25.00' }, { ...tol, qtyPct: '25' }).exceptions).toEqual([]); // quantity tolerance
  });
  it('flags price increases beyond both tolerances and treats cheaper invoices as favourable', () => {
    expect(evaluateMatch({ ...base, unitPrice: '5.10', lineTotal: '20.40' }, tol)).toMatchObject({ exceptions: [], varianceAmount: '0.40' });
    expect(evaluateMatch({ ...base, unitPrice: '6', lineTotal: '24.00' }, tol).exceptions.map((e) => e.code)).toEqual(['price_variance']);
    expect(evaluateMatch({ ...base, unitPrice: '6', lineTotal: '24.00' }, { ...tol, amount: '10' }).exceptions).toEqual([]);
    expect(evaluateMatch({ ...base, unitPrice: '4', lineTotal: '16.00' }, tol)).toMatchObject({ exceptions: [], varianceAmount: '-4.00' });
  });
  it('moves the net variance from the clearing account to the variance account', () => {
    expect(varianceLines([{ varianceAmount: '0.00' }], 'g', 'p', 'm')).toBeNull();
    expect(varianceLines([{ varianceAmount: '1.00' }, { varianceAmount: '0.10' }], 'g', 'p', 'm')).toEqual([{ accountId: 'p', debit: '1.10', description: 'm' }, { accountId: 'g', credit: '1.10', description: 'm' }]);
    expect(varianceLines([{ varianceAmount: '-3.00' }], 'g', 'p', 'm')).toEqual([{ accountId: 'g', debit: '3.00', description: 'm' }, { accountId: 'p', credit: '3.00', description: 'm' }]);
  });
});

describe('three-way match over supplier invoices', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, vendor: string, vendor2: string, expense: string, grni: string, ppv: string;
  let po: { id: string; lines: { id: string }[] }; let poLine: string;
  const today = new Date().toISOString().slice(0, 10);
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co }).send(body);
  const msg = (b: { error: { message: unknown } }) => JSON.stringify(b.error.message);
  const invoice = async (ref: string, qty: string, unitPrice: string, supplierId = vendor) => (await api('post', 'ap/documents', { supplierId, kind: 'invoice', supplierRef: ref, docDate: today, lines: [{ description: 'Widgets', accountId: expense, quantity: qty, unitPrice }] }).expect(201)).body;
  const match = (id: string, lineNo = 1) => api('post', `proc/matching/invoices/${id}`, { lines: [{ lineNo, poLineId: poLine }] });
  const bal = async (acct: string) => Number((await ctx.pool.query(`SELECT COALESCE(sum(l.credit_base - l.debit_base), 0) AS b FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE l.account_id = $1 AND j.status = 'posted'`, [acct])).rows[0].b);
  const receive = (qty: string) => api('post', 'proc/receipts', { poId: po.id, lines: [{ poLineId: poLine, qty }] }).expect(201);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    const accts = (await api('get', 'gl/accounts').expect(200)).body as { id: string; code: string }[];
    expense = accts.find((a) => a.code === '6400')!.id;
    await api('put', 'ap/settings', { controlAccountId: accts.find((a) => a.code === '2100')!.id }).expect(200);
    const fy = (await api('post', 'gl/fiscal-years', { startYear: new Date().getFullYear() }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('post', 'inv/gl/setup').expect(201);
    const s = (await api('get', 'inv/gl/settings').expect(200)).body; grni = s.grniAccountId; ppv = s.ppvAccountId;
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const p1 = (await api('post', 'catalog/products', { sku: 'W1', name: 'Widget', baseUomId: ea, type: 'goods' }).expect(201)).body.id;
    await api('put', `inv/valuation/${p1}`, { method: 'fifo' }).expect(200);
    await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201);
    vendor = (await api('post', 'parties', { code: 'V1', legalName: 'Vendor One', isSupplier: true }).expect(201)).body.id;
    vendor2 = (await api('post', 'parties', { code: 'V2', legalName: 'Vendor Two', isSupplier: true }).expect(201)).body.id;
    const wh = (await api('get', 'inv/warehouses').expect(200)).body[0].id;
    const draft = (await api('post', 'proc/purchase-orders', { vendorId: vendor, warehouseId: wh, lines: [{ productId: p1, qty: '10', unitPrice: '5' }] }).expect(201)).body;
    po = (await api('post', `proc/purchase-orders/${draft.id}/submit`).expect(201)).body; poLine = po.lines[0]!.id;
    await receive('4');
  });
  afterAll(async () => { await ctx.close(); });

  it('stores and validates tolerances', async () => {
    expect((await api('get', 'proc/matching/settings').expect(200)).body).toMatchObject({ qtyPct: expect.any(String), pricePct: expect.any(String), amount: expect.any(String) });
    await api('put', 'proc/matching/settings', { pricePct: '101' }).expect(400);
    await api('put', 'proc/matching/settings', { amount: 'abc' }).expect(400);
    expect((await api('put', 'proc/matching/settings', { qtyPct: '0', pricePct: '2', amount: '0.5' }).expect(200)).body).toMatchObject({ pricePct: '2.0000', amount: '0.50' });
  });

  it('matches an invoice to what was received; the invoice clears the receipt accrual', async () => {
    const d = await invoice('A-1', '4', '5');
    const m = (await match(d.id).expect(201)).body;
    expect(m).toMatchObject({ status: 'matched', totalVariance: '0.00' });
    expect(m.lines[0]).toMatchObject({ line_no: 1, status: 'ok', is_stock: true });
    expect((await api('get', `ap/documents/${d.id}`).expect(200)).body.lines[0].account_id).toBe(grni); // redirected to the clearing account
    await api('post', `ap/documents/${d.id}/submit`).expect(201);
    await api('post', `ap/documents/${d.id}/post`).expect(201);
    expect(await bal(grni)).toBe(0); // receipt credit (20) cancelled by the invoice debit (20)
  });

  it('blocks an invoice for more than was received until goods arrive, or an authorized user overrides', async () => {
    const d = await invoice('B-1', '3', '5');
    const m = (await match(d.id).expect(201)).body;
    expect(m.status).toBe('exception'); expect(m.lines[0].exceptions[0].code).toBe('qty_exceeds_received');
    expect(msg((await api('post', `ap/documents/${d.id}/submit`)).body)).toMatch(/does not match its purchase order/);
    expect((await api('get', 'proc/matching/exceptions').expect(200)).body.map((e: { supplier_ref: string }) => e.supplier_ref)).toContain('B-1');
    await receive('6'); // the late receipt resolves it
    expect((await api('get', `proc/matching/invoices/${d.id}`).expect(200)).body.status).toBe('matched');
    expect((await api('get', 'proc/matching/exceptions').expect(200)).body.map((e: { supplier_ref: string }) => e.supplier_ref)).not.toContain('B-1');
    await api('post', `ap/documents/${d.id}/submit`).expect(201);
    await api('post', `ap/documents/${d.id}/post`).expect(201);
    expect(await bal(grni)).toBe(15); // 6 + 4 received less 7 invoiced: 3 units × 5
  });

  it('price variances: within tolerance pass; above block until overridden; the difference moves to the variance account', async () => {
    const within = await invoice('D-1', '1', '5.10');
    expect((await match(within.id).expect(201)).body).toMatchObject({ status: 'matched', totalVariance: '0.10' });
    const over = await invoice('C-1', '1', '6');
    const m = (await match(over.id).expect(201)).body;
    expect(m.lines[0].exceptions[0].code).toBe('price_variance');
    await api('post', `proc/matching/invoices/${over.id}/override`, { reason: '' }).expect(400);
    const ov = (await api('post', `proc/matching/invoices/${over.id}/override`, { reason: 'Supplier surcharge agreed by phone' }).expect(201)).body;
    expect(ov.status).toBe('overridden'); expect(ov.lines[0].override_reason).toMatch(/surcharge/);
    await api('post', `proc/matching/invoices/${over.id}/override`, { reason: 'again again' }).expect(409); // nothing left to override
    for (const d of [within, over]) { await api('post', `ap/documents/${d.id}/submit`).expect(201); await api('post', `ap/documents/${d.id}/post`).expect(201); }
    expect(await bal(ppv)).toBe(-1.1); // debit balance: expense of 1.00 + 0.10
    expect(await bal(grni)).toBe(15 - 6 - 5.1 + 1.1); // invoices relieved 11.10, the variance entries put 1.10 back
    const ev = (await api('get', 'gl/events').expect(200)).body.filter((e: { event_type: string }) => e.event_type === 'proc.invoice_variance');
    expect(ev).toHaveLength(2); expect(ev.every((e: { status: string }) => e.status === 'posted')).toBe(true);
    expect((await api('get', 'proc/matching/exceptions').expect(200)).body).toHaveLength(0);
    expect((await api('post', 'proc/matching/post-variances').expect(201)).body).toEqual({ posted: 0 });
    expect(msg((await api('post', `ap/documents/${over.id}/void`, {})).body)).toMatch(/credit note/);
  });

  it('refuses mismatched vendors, unknown lines and non-invoices; supports unmatching; isolates companies', async () => {
    const other = await invoice('X-1', '1', '5', vendor2);
    expect(msg((await match(other.id).expect(400)).body)).toMatch(/different vendor/);
    const d = await invoice('E-1', '1', '5');
    await api('post', `proc/matching/invoices/${d.id}`, { lines: [{ lineNo: 9, poLineId: poLine }] }).expect(400);
    await api('post', `proc/matching/invoices/${d.id}`, { lines: [{ lineNo: 1, poLineId: '00000000-0000-4000-8000-000000000000' }] }).expect(400);
    await api('post', `proc/matching/invoices/${d.id}`, { lines: [] }).expect(400);
    expect((await match(d.id).expect(201)).body.status).toBe('matched');
    expect((await api('delete', `proc/matching/invoices/${d.id}`).expect(200)).body.status).toBe('unmatched');
    const cn = (await api('post', 'ap/documents', { supplierId: vendor, kind: 'credit_note', supplierRef: 'CN-1', docDate: today, lines: [{ accountId: expense, amount: '5.00' }] }).expect(201)).body;
    await api('post', `proc/matching/invoices/${cn.id}`, { lines: [{ lineNo: 1, poLineId: poLine }] }).expect(400);
    await api('get', `proc/matching/invoices/${d.id}`, undefined, c2).expect(404);
    expect((await api('get', 'proc/matching/exceptions', undefined, c2).expect(200)).body).toHaveLength(0);
  });
});
