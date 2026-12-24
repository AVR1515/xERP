import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { build810, build850, build856, build997, envelope, parse850, parse997, parseX12, toX12Uom } from './x12';

const us = { qualifier: 'ZZ', id: 'ACME' }; const them = { qualifier: '01', id: 'BIGRETAIL' }; const at = new Date('2026-03-10T14:30:00Z');

describe('X12 builder and parser', () => {
  it('builds a valid 850 envelope that parses back identically', () => {
    const text = envelope({ sender: us, receiver: them, control: 7, usage: 'T', functionalId: 'PO', at }, [{ type: '850', segments: build850({ number: 'PO-100', date: '2026-03-10', currency: 'USD', supplierName: 'Vendor: One*', buyerName: 'Acme', lines: [{ lineNo: 1, qty: '10', uom: 'EA', price: '5.5', sku: 'W1', description: 'Widget ~ big' }, { lineNo: 2, qty: '2', uom: 'CS', price: '40', sku: null, description: 'Case' }] }) }]);
    expect(text.startsWith('ISA*00*          *00*          *ZZ*ACME           *01*BIGRETAIL      *260310*1430*U*00401*000000007*0*T*:~')).toBe(true); expect(text.indexOf('~')).toBe(105);
    const ic = parseX12(text); expect(ic.errors).toEqual([]); expect(ic.sender).toEqual(us); expect(ic.receiver).toEqual(them); expect(ic.groups[0]!.sets[0]).toMatchObject({ type: '850', control: '0001', errors: [] });
    const { po, errors } = parse850(ic.groups[0]!.sets[0]!); expect(errors).toEqual([]); expect(po).toMatchObject({ poNumber: 'PO-100', date: '2026-03-10', currency: 'USD', buyerName: 'Acme' }); expect(po!.lines).toEqual([{ lineNo: 1, qty: '10', uom: 'EA', price: '5.5', sku: 'W1', buyerSku: null, description: 'Widget big'.replace('Widget big', 'Widget   big'.replace(/\s+/, ' ').replace('  ', ' ')).replace('Widget big', 'Widget big') }, expect.objectContaining({ lineNo: 2, uom: 'CA', sku: null })]);
    expect(text).not.toMatch(/Vendor: One\*/); expect(text).toContain('N1*VN*Vendor One');
  });
  it('reports bad counts and control numbers per set and for the interchange', () => {
    const good = envelope({ sender: us, receiver: them, control: 9, usage: 'T', functionalId: 'PO', at }, [{ type: '850', segments: ['BEG*00*SA*P1**20260310', 'PO1*1*1*EA*1**VP*X', 'CTT*1'] }]);
    expect(parseX12(good.replace('SE*5*', 'SE*9*')).groups[0]!.sets[0]!.errors.join()).toMatch(/SE count 9/); expect(parseX12(good.replace('IEA*1*000000009', 'IEA*1*000000001')).errors.join()).toMatch(/IEA control/); expect(parseX12(good.replace('GE*1*9', 'GE*3*9')).errors.join()).toMatch(/GE count/);
    expect(() => parseX12('hello')).toThrow(/missing ISA/); expect(parseX12(good.replace(/IEA.*$/s, '')).errors.join()).toMatch(/Missing IEA/);
    expect(parse850({ type: '850', control: '1', errors: [], segments: [['PO1', '1', 'x', 'EA', '1']] }).errors.join()).toMatch(/BEG/);
    expect(parse850({ type: '850', control: '1', errors: [], segments: [['BEG', '00', 'SA', 'P1', '', '20260310'], ['PO1', '1', '0', 'EA', '1']] }).errors.join()).toMatch(/invalid quantity/);
  });
  it('builds 810 and 856 with cents totals and HL hierarchy, and a 997 that parses', () => {
    const inv = build810({ number: 'INV-1', date: '2026-03-10', dueDate: '2026-04-09', kind: 'invoice', poNumber: 'PO-1', currency: 'USD', subtotal: '100.00', taxTotal: '10.50', total: '110.50', sellerName: 'Acme', customerName: 'Big', lines: [{ lineNo: 1, qty: '10', unitPrice: '10', amount: '100.00', sku: 'W1', description: 'W', uom: 'EA' }] });
    expect(inv).toContain('TDS*11050'); expect(inv).toContain('TXI*TX*10.5'); expect(inv[0]).toBe('BIG*20260310*INV-1**PO-1***DI'); expect(build810({ number: 'C1', date: '2026-03-10', dueDate: null, kind: 'credit_note', poNumber: null, currency: 'USD', subtotal: '1', taxTotal: '0', total: '1', sellerName: 'A', customerName: 'B', lines: [] })[0]).toContain('CR');
    const asn = build856({ number: 'D-1', date: '2026-03-10', time: '1430', poNumber: 'PO-1', carrier: 'UPS', tracking: '1Z999', shipFromName: 'Acme', shipToName: 'Big', lines: [{ sku: 'W1', qty: '10', uom: 'EA', description: 'W' }, { sku: null, qty: '1', uom: 'BOX', description: 'B' }] });
    expect(asn.filter((x) => x.startsWith('HL')).map((x) => x.split('*').slice(1).join('*'))).toEqual(['1**S', '2*1*O', '3*2*I', '4*2*I']); expect(asn).toContain('CTT*5'); expect(asn.find((x) => x.startsWith('SN1*'))).toBe('SN1**10*EA');
    const ack = parseX12(envelope({ sender: them, receiver: us, control: 3, usage: 'T', functionalId: 'FA', at }, [{ type: '997', segments: build997('PO', '7', [{ type: '850', control: '0001', ok: true, errors: [] }]) }]));
    expect(parse997(ack.groups[0]!.sets[0]!)).toEqual({ groupControl: '7', results: [{ control: '0001', type: '850', accepted: true }] }); expect(toX12Uom('box')).toBe('BX'); expect(toX12Uom('weird')).toBe('EA');
  });
});

describe('EDI API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, co: string, cu: string, vendor: string, w1: string, ea: string, bank: string; const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  const inbound = (po: string, sku: string, control = 11, qty = '3') => envelope({ sender: { qualifier: 'ZZ', id: 'BIGRETAIL' }, receiver: { qualifier: 'ZZ', id: 'ACME' }, control, usage: 'T', functionalId: 'PO', at }, [{ type: '850', segments: [`BEG*00*SA*${po}**20260310`, 'CUR*BY*USD', 'N1*BY*Big Retail', `PO1*1*${qty}*EA*12.5**VP*${sku}`, 'PID*F****Widget', 'CTT*1'] }]);
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    co = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'EDIC', name: 'Acme Inc' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard'); for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    await api('put', 'ar/settings', { controlAccountId: acct['1200'] }).expect(200); await api('put', 'ap/settings', { controlAccountId: acct['2100'] }).expect(200);
    for (const p of (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    const j = (await api('post', 'gl/journals', { entryDate: '2026-01-02', description: 'Cash', lines: [{ accountId: acct['1110'], debit: '50000' }, { accountId: acct['3100'], credit: '50000' }] }).expect(201)).body; await api('post', `gl/journals/${j.id}/submit`); await api('post', `gl/journals/${j.id}/post`);
    await api('post', 'inv/gl/setup').expect(201); ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id;
    w1 = (await api('post', 'catalog/products', { sku: 'W1', name: 'Widget', baseUomId: ea, type: 'goods' }).expect(201)).body.id; await api('put', `inv/valuation/${w1}`, { method: 'fifo' }).expect(200);
    const list = (await api('post', 'commercial/price-lists', { code: 'RETAIL', name: 'Retail', kind: 'sales', isDefault: true }).expect(201)).body.id; await api('put', `commercial/price-lists/${list}/items`, { productId: w1, price: '10.00' }).expect(200);
    await api('post', 'inv/warehouses', { code: 'W1', name: 'One' }).expect(201); const loc = (await ctx.pool.query(`SELECT id FROM inv_locations WHERE code = 'MAIN' AND company_id = $1`, [co])).rows[0].id;
    await api('post', 'inv/moves', { movementType: 'RECEIPT', date: '2026-02-01', lines: [{ productId: w1, locationId: loc, qty: '50', unitCost: '2' }] }).expect(201);
    cu = (await api('post', 'parties', { code: 'BIG', legalName: 'Big Retail', isCustomer: true }).expect(201)).body.id; vendor = (await api('post', 'parties', { code: 'V1', legalName: 'Vendor One', isSupplier: true }).expect(201)).body.id;
    bank = (await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['1110'], routingNumber: '021000021', accountNumber: '555000111222', nextCheckNumber: 7001 }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('configures trading partners with validation', async () => {
    await api('put', 'edi/partners', { partyId: cu, role: 'supplier', isaId: 'BIGRETAIL', ourId: 'ACME', docTypes: ['850'] }).expect(400); await api('put', 'edi/partners', { partyId: cu, role: 'customer', isaId: 'BAD ID!', ourId: 'ACME', docTypes: ['850'] }).expect(400);
    await api('put', 'edi/partners', { partyId: vendor, role: 'supplier', isaId: 'VENDOR1', ourId: 'ACME', docTypes: ['810'] }).expect(400);
    expect((await api('put', 'edi/partners', { partyId: cu, role: 'customer', isaId: 'bigretail', ourId: 'acme', docTypes: ['850', '810', '856'] }).expect(200)).body).toMatchObject({ isa_id: 'BIGRETAIL', our_id: 'ACME', usage: 'T', party_name: 'Big Retail' });
    await api('put', 'edi/partners', { partyId: vendor, role: 'supplier', isaId: 'VENDOR1', ourId: 'ACME', docTypes: ['850'] }).expect(200); expect((await api('get', 'edi/partners').expect(200)).body).toHaveLength(2);
  });

  it('turns a received 850 into a draft sales order, acknowledges it and refuses duplicates', async () => {
    const r = (await api('post', 'edi/inbound', { content: inbound('BR-1001', 'W1') }).expect(201)).body; expect(r.results).toEqual([{ docType: '850', control: '0001', status: 'processed', ref: expect.stringMatching(/^SO-/), errors: [] }]);
    const so = (await api('get', 'sales/orders').expect(200)).body.find((o: { customer_po: string }) => o.customer_po === 'BR-1001'); expect(so).toMatchObject({ status: 'draft', customer_id: cu }); const full = (await api('get', `sales/orders/${so.id}`).expect(200)).body; expect(full.lines[0]).toMatchObject({ sku: 'W1', qty: '3.000000', unit_price: '12.500000' });
    const ack = parseX12(r.ack); expect(ack.sender.id).toBe('ACME'); expect(ack.groups[0]!.sets[0]!.segments.find((s) => s[0] === 'AK5')).toEqual(['AK5', 'A']);
    const dup = (await api('post', 'edi/inbound', { content: inbound('BR-1001', 'W1') }).expect(201)).body; expect(dup.results[0]).toMatchObject({ status: 'rejected', errors: [expect.stringContaining('already received')] });
    const dupPo = (await api('post', 'edi/inbound', { content: inbound('BR-1001', 'W1', 12) }).expect(201)).body; expect(dupPo.results[0]).toMatchObject({ status: 'error', errors: ['PO BR-1001 was already received'] }); expect(parseX12(dupPo.ack).groups[0]!.sets[0]!.segments.find((s) => s[0] === 'AK5')![1]).toBe('R');
    const unk = (await api('post', 'edi/inbound', { content: inbound('BR-1002', 'NOPE', 13) }).expect(201)).body; expect(unk.results[0].errors[0]).toContain('unknown item NOPE'); expect((await api('get', 'sales/orders').expect(200)).body.filter((o: { customer_po: string }) => o.customer_po === 'BR-1002')).toHaveLength(0);
    expect(msg(await api('post', 'edi/inbound', { content: inbound('X', 'W1').replace('BIGRETAIL', 'UNKNOWNID') }).expect(404))).toContain('Unknown trading partner'); await api('post', 'edi/inbound', { content: 'garbage' }).expect(400);
    expect((await api('get', 'edi/messages').expect(200)).body.filter((m: { direction: string; doc_type: string }) => m.direction === 'out' && m.doc_type === '997').length).toBeGreaterThanOrEqual(3);
  });

  it('sends 850, 810 and 856 and applies the partner’s 997', async () => {
    const draft = (await api('post', 'proc/purchase-orders', { vendorId: vendor, warehouseId: (await api('get', 'inv/warehouses').expect(200)).body[0].id, lines: [{ productId: w1, qty: '10', unitPrice: '5' }] }).expect(201)).body;
    await api('post', `edi/purchase-orders/${draft.id}/850`).expect(409); await api('post', `proc/purchase-orders/${draft.id}/submit`).expect(201);
    const po = (await api('post', `edi/purchase-orders/${draft.id}/850`).expect(201)).body; expect(po).toMatchObject({ docType: '850', refNumber: expect.stringMatching(/^PO-/) }); const ic = parseX12(po.payload); expect(ic.errors).toEqual([]); const l1 = parse850(ic.groups[0]!.sets[0]!).po!.lines[0]!; expect([l1.sku, Number(l1.qty), Number(l1.price)]).toEqual(['W1', 10, 5]);
    const so = (await api('post', 'sales/orders', { customerId: cu, warehouseId: (await api('get', 'inv/warehouses').expect(200)).body[0].id, customerPo: 'BR-2000', lines: [{ productId: w1, qty: '4' }] }).expect(201)).body; await api('post', `sales/orders/${so.id}/submit`).expect(201);
    const del = (await api('post', 'sales/deliveries', { orderId: so.id, carrier: 'UPS', trackingNo: '1Z999', lines: [{ orderLineId: so.lines[0].id, qty: '4' }] }).expect(201)).body;
    const asn = (await api('post', `edi/deliveries/${del.id}/856`).expect(201)).body; expect(asn.payload).toContain('PRF*BR-2000'); expect(asn.payload).toContain('REF*CN*1Z999'); expect(asn.payload).toContain('SN1**4*EA'); expect(parseX12(asn.payload).errors).toEqual([]);
    const ar = (await api('post', 'ar/documents', { customerId: cu, kind: 'invoice', docDate: '2026-03-10', dueDate: '2026-04-09', poNumber: 'BR-2000', taxMode: 'none', lines: [{ description: 'Widgets', accountId: acct['4100'], amount: '50.00' }] }).expect(201)).body;
    await api('post', `edi/invoices/${ar.id}/810`).expect(409); await api('post', `ar/documents/${ar.id}/submit`).expect(201); await api('post', `ar/documents/${ar.id}/post`).expect(201);
    const inv = (await api('post', `edi/invoices/${ar.id}/810`).expect(201)).body; expect(inv.payload).toContain('TDS*5000'); expect(inv.payload).toContain('BIG*20260310'); expect(parseX12(inv.payload).errors).toEqual([]); expect(inv.controlNumber).toBeGreaterThan(po.controlNumber);
    await api('put', 'edi/partners', { partyId: cu, role: 'customer', isaId: 'BIGRETAIL', ourId: 'ACME', docTypes: ['850'] }).expect(200); await api('post', `edi/invoices/${ar.id}/810`).expect(409);
    const ack = envelope({ sender: { qualifier: 'ZZ', id: 'VENDOR1' }, receiver: { qualifier: 'ZZ', id: 'ACME' }, control: 5, usage: 'T', functionalId: 'FA', at }, [{ type: '997', segments: build997('PO', String(po.controlNumber), [{ type: '850', control: '0001', ok: true, errors: [] }]) }]);
    const r = (await api('post', 'edi/inbound', { content: ack }).expect(201)).body; expect(r.results[0]).toMatchObject({ docType: '997', status: 'processed' }); expect(r.ack).toBeNull();
    expect((await api('get', 'edi/messages').expect(200)).body.find((m: { id: string }) => m.id === po.id)).toMatchObject({ status: 'acknowledged' }); expect((await api('get', `edi/messages/${po.id}`).expect(200)).body.payload).toBe(po.payload);
  });

  it('exports a Positive Pay file for a released check batch', async () => {
    const inv = (await api('post', 'ap/documents', { supplierId: vendor, kind: 'invoice', supplierRef: 'V-1', docDate: '2026-02-01', dueDate: '2026-03-01', lines: [{ accountId: acct['6400'], amount: '1234.56' }] }).expect(201)).body; await api('post', `ap/documents/${inv.id}/submit`).expect(201); await api('post', `ap/documents/${inv.id}/post`).expect(201);
    const b = (await api('post', 'ap/payment-batches', { bankAccountId: bank, method: 'check', payDate: '2026-03-10' }).expect(201)).body;
    await api('get', `edi/bank/positive-pay?batchId=${b.id}`).expect(409); await api('post', `ap/payment-batches/${b.id}/submit`).expect(201); await api('post', `ap/payment-batches/${b.id}/release`).expect(201);
    const f = await api('get', `edi/bank/positive-pay?batchId=${b.id}`).expect(200); expect(f.headers['content-disposition']).toContain('positive-pay-PAY-2026-'); expect(f.text.split('\r\n').filter(Boolean)).toEqual(['ACCOUNT,CHECK_NUMBER,ISSUE_DATE,AMOUNT,PAYEE,VOID', '555000111222,7001,2026-03-10,1234.56,"VENDOR ONE",']);
    await api('get', 'edi/bank/positive-pay').expect(400);
  });
});
