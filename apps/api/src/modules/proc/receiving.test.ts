import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';

describe('goods receipts and returns to vendor', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication;
  let c1: string, c2: string, admin: string, ea: string, vendor: string, p1: string, pLot: string, pSer: string, grni: string;
  let po: { id: string; lines: { id: string; sku: string | null }[]; version: number };
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'patch', path: string, body?: object, co = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co }).send(body);
  const msg = (b: { error: { message: unknown } }) => JSON.stringify(b.error.message);
  const onHand = async (product: string) => Number((await ctx.pool.query('SELECT COALESCE(sum(qty), 0) AS q FROM inv_stock_levels WHERE product_id = $1', [product])).rows[0].q);
  const line = (sku: string | null) => po.lines.find((l) => l.sku === sku)!.id;
  const svcLine = () => po.lines.find((l) => l.sku === null)!.id;
  const getPo = async () => (await api('get', `proc/purchase-orders/${po.id}`).expect(200)).body;
  const recon = async () => (await api('get', 'inv/gl/reconciliation').expect(200)).body;
  const grniBalance = async () => Number((await ctx.pool.query(`SELECT COALESCE(sum(l.credit_base - l.debit_base), 0) AS b FROM gl_journal_lines l JOIN gl_journals j ON j.id = l.journal_id WHERE l.account_id = $1 AND j.status = 'posted'`, [grni])).rows[0].b);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    const fy = (await api('post', 'gl/fiscal-years', { startYear: new Date().getFullYear() }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('post', 'inv/gl/setup').expect(201);
    grni = (await api('get', 'inv/gl/settings').expect(200)).body.grniAccountId;
    ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    const prod = async (sku: string, type = 'goods') => (await api('post', 'catalog/products', { sku, name: sku, baseUomId: ea, type }).expect(201)).body.id;
    p1 = await prod('P1'); pLot = await prod('PLOT'); pSer = await prod('PSER');
    await api('put', `inv/tracking/${pLot}`, { tracking: 'lot' }).expect(200);
    await api('put', `inv/tracking/${pSer}`, { tracking: 'serial' }).expect(200);
    for (const p of [p1, pLot, pSer]) await api('put', `inv/valuation/${p}`, { method: 'fifo' }).expect(200);
    await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201);
    vendor = (await api('post', 'parties', { code: 'V1', legalName: 'Vendor One', isSupplier: true }).expect(201)).body.id;
    const wh = (await api('get', 'inv/warehouses').expect(200)).body[0].id;
    const draft = (await api('post', 'proc/purchase-orders', { vendorId: vendor, warehouseId: wh, lines: [
      { productId: p1, qty: '10', unitPrice: '5' }, { productId: pLot, qty: '6', unitPrice: '4' }, { productId: pSer, qty: '2', unitPrice: '100' }, { description: 'Installation service', qty: '1', unitPrice: '50' }] }).expect(201)).body;
    await api('post', 'proc/receipts', { poId: draft.id, lines: [{ poLineId: draft.lines[0].id, qty: '1' }] }).expect(409); // not approved yet
    po = (await api('post', `proc/purchase-orders/${draft.id}/submit`).expect(201)).body;
  });
  afterAll(async () => { await ctx.close(); });

  it('receives part of an order: stock at the order price, open quantities fall, ledger stays reconciled', async () => {
    await api('post', 'proc/receipts', { poId: po.id, lines: [{ poLineId: line('P1'), qty: '11' }] }).expect(400); // more than ordered
    await api('post', 'proc/receipts', { poId: po.id, lines: [{ poLineId: line('PLOT'), qty: '2' }] }).expect(400); // lot required
    await api('post', 'proc/receipts', { poId: po.id, lines: [{ poLineId: '00000000-0000-4000-8000-000000000000', qty: '1' }] }).expect(400);
    expect(await onHand(p1)).toBe(0); // failed attempts left nothing behind
    const r = (await api('post', 'proc/receipts', { poId: po.id, reference: 'PS-1001', lines: [{ poLineId: line('P1'), qty: '4' }, { poLineId: svcLine(), qty: '1' }, { poLineId: line('PLOT'), qty: '2', lotNo: 'L-1', expiryDate: '2030-01-01' }] }).expect(201)).body;
    expect(r.number).toMatch(/^GR-\d{4}-\d{6}$/);
    expect(r.lines.map((l: { sku: string | null; location_code: string | null }) => [l.sku, l.location_code])).toEqual([['P1', 'MAIN'], [null, null], ['PLOT', 'MAIN']]);
    expect(r.lines[0].lot_no).toBeNull(); expect(r.lines[2].lot_no).toBe('L-1');
    expect(await onHand(p1)).toBe(4); expect(await onHand(pLot)).toBe(2);
    const cur = await getPo();
    expect(cur.status).toBe('partially_received');
    expect(cur.lines.find((l: { sku: string }) => l.sku === 'P1')).toMatchObject({ received_qty: '4.000000', outstanding_qty: '6.000000' });
    const open = (await api('get', 'proc/purchase-orders/open').expect(200)).body.filter((l: { po_id: string }) => l.po_id === po.id);
    expect(open.find((l: { sku: string }) => l.sku === 'P1')).toMatchObject({ outstanding_qty: '6.000000', outstanding_amount: '30.00' });
    expect((await api('get', 'inv/valuation').expect(200)).body.total).toBe('28.00'); // 4 × 5 + 2 × 4
    expect(await recon()).toMatchObject({ reconciled: true, difference: '0.00', glBalance: '28.00' });
    expect(await grniBalance()).toBe(28); // goods received, not yet invoiced
  });

  it('finishes the order with lot and serial tracking and then refuses more', async () => {
    await api('post', 'proc/receipts', { poId: po.id, lines: [{ poLineId: line('PSER'), qty: '2' }] }).expect(400); // serials required
    await api('post', 'proc/receipts', { poId: po.id, lines: [{ poLineId: line('PSER'), qty: '2', serials: ['S-1'] }] }).expect(400); // wrong count
    const r = (await api('post', 'proc/receipts', { poId: po.id, lines: [{ poLineId: line('P1'), qty: '6' }, { poLineId: line('PLOT'), qty: '4', lotNo: 'L-2' }, { poLineId: line('PSER'), qty: '2', serials: ['S-1', 'S-2'] }] }).expect(201)).body;
    expect(r.lines[2].serials).toEqual(['S-1', 'S-2']);
    expect((await getPo()).status).toBe('received');
    expect(await recon()).toMatchObject({ reconciled: true, difference: '0.00', glBalance: '274.00' });
    await api('post', 'proc/receipts', { poId: po.id, lines: [{ poLineId: line('P1'), qty: '1' }] }).expect(409);
    expect((await api('get', `proc/receipts?poId=${po.id}`).expect(200)).body).toHaveLength(2);
    expect((await api('get', 'proc/purchase-orders/open').expect(200)).body.some((l: { po_id: string }) => l.po_id === po.id)).toBe(false);
    const trace = (await api('get', `inv/serials/trace?productId=${pSer}&serialNo=S-1`).expect(200)).body;
    expect(JSON.stringify(trace)).toMatch(/proc_receipt|RECEIPT/);
  });

  it('returns goods to the vendor: stock out, order reopened, GRNI debited, nothing over-returned', async () => {
    const rcpts = (await api('get', `proc/receipts?poId=${po.id}`).expect(200)).body;
    const first = (await api('get', `proc/receipts/${[...rcpts].sort((a: { number: string }, b: { number: string }) => a.number.localeCompare(b.number))[0].id}`).expect(200)).body;
    const p1Line = first.lines.find((l: { sku: string }) => l.sku === 'P1').id;
    await api('post', 'proc/returns', { receiptId: first.id, reason: 'Damaged', lines: [{ receiptLineId: p1Line, qty: '5' }] }).expect(400); // only 4 were on this receipt
    await api('post', 'proc/returns', { receiptId: first.id, reason: '', lines: [{ receiptLineId: p1Line, qty: '1' }] }).expect(400);
    const ret = (await api('post', 'proc/returns', { receiptId: first.id, reason: 'Damaged in transit', lines: [{ receiptLineId: p1Line, qty: '3' }] }).expect(201)).body;
    expect(ret.number).toMatch(/^VR-\d{4}-00001$/); expect(ret.lines[0]).toMatchObject({ sku: 'P1', qty: '3.000000' });
    expect(await onHand(p1)).toBe(7);
    const cur = await getPo();
    expect(cur.status).toBe('partially_received');
    expect(cur.lines.find((l: { sku: string }) => l.sku === 'P1')).toMatchObject({ received_qty: '7.000000', outstanding_qty: '3.000000' });
    expect(await recon()).toMatchObject({ reconciled: true, difference: '0.00', glBalance: '259.00' }); // 274 − 3 × 5
    expect(await grniBalance()).toBe(259); // the return reversed GRNI, not cost of sales
    const cogs = (await api('get', 'inv/gl/settings').expect(200)).body.cogsAccountId;
    expect(Number((await ctx.pool.query(`SELECT COALESCE(sum(debit_base - credit_base), 0) AS b FROM gl_journal_lines WHERE account_id = $1`, [cogs])).rows[0].b)).toBe(0);
    await api('post', 'proc/returns', { receiptId: first.id, reason: 'More', lines: [{ receiptLineId: p1Line, qty: '2' }] }).expect(400); // 3 + 2 > 4
    // the returned quantity can be delivered again
    await api('post', 'proc/receipts', { poId: po.id, lines: [{ poLineId: line('P1'), qty: '3' }] }).expect(201);
    expect((await getPo()).status).toBe('received');
    expect((await api('get', `proc/returns?poId=${po.id}`).expect(200)).body).toHaveLength(1);
    expect((await api('get', `proc/receipts/${first.id}`).expect(200)).body.returns).toHaveLength(1);
  });

  it('returns lot and serial items, and cannot return stock that is no longer there', async () => {
    const rcpts = (await api('get', `proc/receipts?poId=${po.id}`).expect(200)).body;
    const second = (await api('get', `proc/receipts/${[...rcpts].sort((a: { number: string }, b: { number: string }) => a.number.localeCompare(b.number))[1].id}`).expect(200)).body;
    const serLine = second.lines.find((l: { sku: string }) => l.sku === 'PSER').id;
    const lotLine = second.lines.find((l: { sku: string }) => l.sku === 'PLOT').id;
    await api('post', 'proc/returns', { receiptId: second.id, reason: 'Defective', lines: [{ receiptLineId: serLine, qty: '1' }] }).expect(400); // serial needed
    await api('post', 'proc/returns', { receiptId: second.id, reason: 'Defective', lines: [{ receiptLineId: serLine, qty: '1', serials: ['S-2'] }, { receiptLineId: lotLine, qty: '1' }] }).expect(201);
    expect(await onHand(pSer)).toBe(1); expect(await onHand(pLot)).toBe(5);
    expect(Number((await ctx.pool.query(`SELECT qty FROM inv_stock_levels sl JOIN inv_lots l ON l.id = sl.lot_id WHERE l.lot_no = 'L-2'`)).rows[0].qty)).toBe(3);
    expect((await ctx.pool.query(`SELECT status FROM inv_serials WHERE serial_no = 'S-2'`)).rows[0].status).not.toBe('in_stock');
    // issue the rest of the lot, then a return has nothing to take back
    const loc = (await ctx.pool.query(`SELECT id FROM inv_locations WHERE code = 'MAIN' AND company_id = $1`, [c1])).rows[0].id;
    await api('post', 'inv/moves', { movementType: 'ISSUE', date: new Date().toISOString().slice(0, 10), lines: [{ productId: pLot, locationId: loc, qty: '3', lotNo: 'L-2' }] }).expect(201);
    expect(msg((await api('post', 'proc/returns', { receiptId: second.id, reason: 'Late', lines: [{ receiptLineId: lotLine, qty: '3' }] }).expect(409)).body)).toMatch(/Insufficient/);
    expect(await recon()).toMatchObject({ reconciled: true, difference: '0.00' });
  });

  it('cannot receive on closed or cancelled orders and keeps companies isolated', async () => {
    const po2 = (await api('post', 'proc/purchase-orders', { vendorId: vendor, lines: [{ description: 'Misc', qty: '1', unitPrice: '10' }] }).expect(201)).body;
    await api('post', `proc/purchase-orders/${po2.id}/submit`).expect(201);
    await api('post', `proc/purchase-orders/${po2.id}/close`).expect(201);
    await api('post', 'proc/receipts', { poId: po2.id, lines: [{ poLineId: po2.lines[0].id, qty: '1' }] }).expect(409);
    // a service line on its own posts no stock and no entry, but still completes the order
    const po3 = (await api('post', 'proc/purchase-orders', { vendorId: vendor, lines: [{ description: 'Consulting', qty: '2', unitPrice: '10' }] }).expect(201)).body;
    await api('post', `proc/purchase-orders/${po3.id}/submit`).expect(201);
    await api('post', 'proc/receipts', { poId: po3.id, lines: [{ poLineId: po3.lines[0].id, qty: '2' }] }).expect(201);
    expect((await api('get', `proc/purchase-orders/${po3.id}`).expect(200)).body.status).toBe('received');
    await api('post', 'proc/receipts', { poId: po3.id, lines: [{ poLineId: po3.lines[0].id, qty: '1' }] }).expect(409);
    expect((await api('get', 'proc/receipts', undefined, c2).expect(200)).body).toHaveLength(0);
    expect((await api('get', 'proc/returns', undefined, c2).expect(200)).body).toHaveLength(0);
    const any = (await api('get', 'proc/receipts').expect(200)).body[0];
    await api('get', `proc/receipts/${any.id}`, undefined, c2).expect(404);
    await api('post', 'proc/receipts', { poId: po.id, lines: [{ poLineId: line('P1'), qty: '1' }] }, c2).expect(404);
  });
});
