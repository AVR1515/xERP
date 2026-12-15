import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { aging, computeLines, journalLines, runStatement } from './ar-rules';

describe('AR rules', () => {
  it('computes line amounts with half-even rounding and validates them', () => {
    const r = computeLines([{ accountId: 'a', quantity: '3', unitPrice: '19.995' }, { accountId: 'a', amount: '10.005' }], 2);
    expect(r.errors).toEqual([]); expect(r.lines.map((l) => l.amount)).toEqual(['59.98', '10.00']); expect(r.subtotal).toBe('69.98');
    expect(computeLines([{ amount: '0' }, { unitPrice: '5', quantity: '0' }, { quantity: '1' }], 2).errors.length).toBeGreaterThanOrEqual(4);
  });
  it('builds balanced invoice and mirrored credit-note journals', () => {
    const lines = [{ lineNo: 1, description: null, productId: null, accountId: 'rev', quantity: '1', unitPrice: null, amount: '1000.00', taxCode: null, costCenterId: null, fundId: null, dimensions: {} }];
    const inv = journalLines('invoice', { lines, total: '1070.00', taxes: [{ lineNo: 1, accountId: 'tax', amount: '60.00' }, { lineNo: 1, accountId: 'tax2', amount: '10.00' }, { lineNo: 1, accountId: 'tax3', amount: '0.00' }] }, 'ar', 'm');
    expect(inv).toEqual([expect.objectContaining({ accountId: 'ar', debit: '1070.00' }), expect.objectContaining({ accountId: 'rev', credit: '1000.00' }), expect.objectContaining({ accountId: 'tax', credit: '60.00' }), expect.objectContaining({ accountId: 'tax2', credit: '10.00' })]);
    const cn = journalLines('credit_note', { lines, total: '1070.00', taxes: [{ lineNo: 1, accountId: 'tax', amount: '70.00' }] }, 'ar', 'm');
    expect(cn[0]).toMatchObject({ accountId: 'ar', credit: '1070.00' }); expect(cn[1]).toMatchObject({ accountId: 'rev', debit: '1000.00' });
  });
  it('ages receivables into buckets by days past due', () => {
    const b = (due: string) => aging(due, '2026-03-31');
    expect(b('2026-04-10')).toEqual({ daysPastDue: -10, bucket: 'current' }); expect(b('2026-03-31').bucket).toBe('current');
    expect(b('2026-03-30').bucket).toBe('d1_30'); expect(b('2026-03-01').bucket).toBe('d1_30'); expect(b('2026-02-28').bucket).toBe('d31_60');
    expect(b('2026-01-30').bucket).toBe('d31_60'); expect(b('2026-01-29').bucket).toBe('d61_90'); expect(b('2025-12-31').bucket).toBe('d61_90'); expect(b('2025-12-30').bucket).toBe('d90_plus');
  });
  it('runs a statement with a running balance in date order', () => {
    const r = runStatement('100.00', [{ date: '2026-02-10', type: 'receipt', reference: 'RCP-1', description: '', amount: '-150.00' }, { date: '2026-02-01', type: 'invoice', reference: 'INV-1', description: '', amount: '500.00' }]);
    expect(r.lines.map((l) => l.balance)).toEqual(['600', '450']); expect(r.closing).toBe('450');
  });
});

describe('AR API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, cust: string, cust2: string, supplierOnly: string, bank: string;
  const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  const fl = { state: 'FL', county: 'Miami-Dade' };
  const draft = async (o: object = {}) => (await api('post', 'ar/documents', { customerId: cust, kind: 'invoice', docDate: '2026-02-01', dueDate: '2026-03-01', shipTo: fl, lines: [{ description: 'Widgets', accountId: acct['4100'], amount: '1000.00' }], ...o }).expect(201)).body;
  const issue = async (o: object = {}) => { const d = await draft(o); await api('post', `ar/documents/${d.id}/submit`).expect(201); return (await api('post', `ar/documents/${d.id}/post`).expect(201)).body; };
  const doc = async (id: string) => (await api('get', `ar/documents/${id}`).expect(200)).body;
  const bal = async (code: string) => (await api('get', `gl/reports/ledger?accountId=${acct[code]}&from=2026-01-01&to=2026-12-31`).expect(200)).body.closingBalance as string;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    await api('post', 'tax/seed-standard');
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    bank = (await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['1110'] }).expect(201)).body.id;
    cust = (await api('post', 'parties', { code: 'C-1', legalName: 'Caribe Retail', isCustomer: true }).expect(201)).body.id;
    cust2 = (await api('post', 'parties', { code: 'C-2', legalName: 'Reseller Co', isCustomer: true }).expect(201)).body.id;
    supplierOnly = (await api('post', 'parties', { code: 'S-1', legalName: 'Just supplier', isSupplier: true }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('requires the AR control account and a customer with a ship-to for tax', async () => {
    const d = await draft();
    expect(msg(await api('post', `ar/documents/${d.id}/submit`).expect(400))).toMatch(/control account/);
    await api('put', 'ar/settings', { controlAccountId: acct['4100'] }).expect(400);
    await api('put', 'ar/settings', { controlAccountId: acct['1200'] }).expect(200);
    await api('delete', `ar/documents/${d.id}`).expect(200);
    expect(msg(await api('post', 'ar/documents', { customerId: supplierOnly, kind: 'invoice', docDate: '2026-02-01', shipTo: fl, lines: [{ accountId: acct['4100'], amount: '10' }] }).expect(400))).toMatch(/not flagged as a customer/);
    expect(msg(await api('post', 'ar/documents', { customerId: cust, kind: 'invoice', docDate: '2026-02-01', lines: [{ accountId: acct['4100'], amount: '10' }] }).expect(400))).toMatch(/shipTo\.state/);
    expect(msg(await api('post', 'ar/documents', { customerId: cust, kind: 'invoice', docDate: '2026-02-01', taxMode: 'none', lines: [{ amount: '10' }] }).expect(400))).toMatch(/revenue account/);
    await api('post', 'ar/documents', { customerId: cust, kind: 'invoice', docDate: '2026-02-01', dueDate: '2026-01-01', taxMode: 'none', lines: [{ accountId: acct['4100'], amount: '10' }] }).expect(400);
  });

  it('prices sales tax by ship-to, posts through the engine and numbers the invoice', async () => {
    const d = await draft({ poNumber: 'PO-77' });
    expect(d).toMatchObject({ status: 'draft', subtotal: '1000.000000', tax_total: '70.000000', total: '1070.000000', number: null, po_number: 'PO-77' });
    expect(d.taxes.map((t: { jurisdiction: string; amount: string }) => [t.jurisdiction, t.amount])).toEqual([['US-FL', '60.000000'], ['US-FL-MIAMI-DADE', '10.000000']]);
    await api('post', `ar/documents/${d.id}/post`).expect(409);
    await api('post', `ar/documents/${d.id}/submit`).expect(201);
    const p = (await api('post', `ar/documents/${d.id}/post`).expect(201)).body;
    expect(p).toMatchObject({ status: 'posted', number: expect.stringMatching(/^INV-2026-\d{6}$/), open_amount: '1070' });
    expect(await bal('1200')).toBe('1070.00'); expect(await bal('4100')).toBe('1000.00'); expect(await bal('2300')).toBe('70.00');
    expect((await api('get', 'gl/events').expect(200)).body.find((e: { event_type: string; source_ref: string }) => e.event_type === 'ar.document.posted' && e.source_ref === d.id)).toMatchObject({ status: 'posted' });
    await api('put', `ar/documents/${d.id}`, { customerId: cust, kind: 'invoice', docDate: '2026-02-01', taxMode: 'none', lines: [{ accountId: acct['4100'], amount: '1' }], version: p.version }).expect(409);
  });

  it('computes Puerto Rico IVU, honours exemption certificates and the no-tax mode', async () => {
    const pr = await draft({ shipTo: { state: 'PR', city: 'San Juan' }, lines: [{ accountId: acct['4200'], amount: '200.00' }] });
    expect(pr).toMatchObject({ tax_total: '23.000000', total: '223.000000' });
    await api('post', `ar/documents/${pr.id}/submit`); await api('post', `ar/documents/${pr.id}/post`).expect(201);
    expect(await bal('2310')).toBe('23.00');
    await api('post', 'tax/exemptions', { partyId: cust2, kind: 'resale', certificateNo: 'RES-9', validFrom: '2026-01-01' }).expect(201);
    const ex = await draft({ customerId: cust2 });
    expect(ex).toMatchObject({ tax_total: '0.000000', total: '1000.000000' }); expect(ex.taxes[0]).toMatchObject({ exempt_certificate: 'RES-9', amount: '0.000000' });
    await api('post', `ar/documents/${ex.id}/submit`); await api('post', `ar/documents/${ex.id}/post`).expect(201);
    expect(await bal('2300')).toBe('70.00'); // no tax booked for the exempt sale
    const none = await draft({ taxMode: 'none', shipTo: undefined });
    expect(none).toMatchObject({ tax_total: '0.000000', taxes: [] });
    await api('delete', `ar/documents/${none.id}`).expect(200);
  });

  it('records receipts, applies them to invoices and keeps the rest on account', async () => {
    const inv = await issue({ customerId: cust, lines: [{ accountId: acct['4100'], amount: '500.00' }], shipTo: { state: 'TX' } }); // 531.25
    expect(inv.total).toBe('531.250000');
    const before = await bal('1110');
    await api('post', 'ar/receipts', { customerId: cust, receiptDate: '2026-02-15', method: 'check', reference: '1042', bankAccountId: bank, amount: '100', applications: [{ invoiceId: inv.id, amount: '200' }] }).expect(400); // applies more than received
    const r = (await api('post', 'ar/receipts', { customerId: cust, receiptDate: '2026-02-15', method: 'check', reference: '1042', bankAccountId: bank, amount: '600.00', applications: [{ invoiceId: inv.id, amount: '531.25' }] }).expect(201)).body;
    expect(r).toMatchObject({ status: 'posted', number: expect.stringMatching(/^RCP-2026-/), amount_applied: '531.250000', unapplied: '68.75' });
    expect(Number(await bal('1110')) - Number(before)).toBe(600);
    expect(await doc(inv.id)).toMatchObject({ open_amount: '0', amount_applied: '531.250000' });
    expect((await api('get', `ar/receipts?customerId=${cust}&unappliedOnly=true`).expect(200)).body.map((x: { id: string }) => x.id)).toEqual([r.id]);
    await api('post', `ar/receipts/${r.id}/void`).expect(409); // has applications
    // fully paid invoices cannot take more; wrong customer is refused
    await api('post', 'ar/applications', { sourceType: 'receipt', sourceId: r.id, invoiceId: inv.id, amount: '1', date: '2026-02-16' }).expect(400);
    const other = await issue({ customerId: cust2, taxMode: 'none', shipTo: undefined, lines: [{ accountId: acct['4100'], amount: '80.00' }] });
    expect(msg(await api('post', 'ar/applications', { sourceType: 'receipt', sourceId: r.id, invoiceId: other.id, amount: '10', date: '2026-02-16' }).expect(400))).toMatch(/different customers/);
    // apply the on-account balance to a new invoice, then unapply it
    const next = await issue({ customerId: cust, taxMode: 'none', shipTo: undefined, lines: [{ accountId: acct['4100'], amount: '300.00' }] });
    await api('post', 'ar/applications', { sourceType: 'receipt', sourceId: r.id, invoiceId: next.id, amount: '100', date: '2026-02-20' }).expect(400); // only 68.75 left
    const app1 = (await api('post', 'ar/applications', { sourceType: 'receipt', sourceId: r.id, invoiceId: next.id, amount: '68.75', date: '2026-02-20' }).expect(201)).body;
    expect(await doc(next.id)).toMatchObject({ open_amount: '231.25' });
    await api('delete', `ar/applications/${app1.id}`).expect(200);
    expect(await doc(next.id)).toMatchObject({ open_amount: '300' });
    expect((await api('get', `ar/receipts/${r.id}`).expect(200)).body).toMatchObject({ unapplied: '68.75' });
    // a receipt with no applications can be voided: the cash entry is reversed
    const lone = (await api('post', 'ar/receipts', { customerId: cust2, receiptDate: '2026-02-18', method: 'cash', bankAccountId: bank, amount: '25.00' }).expect(201)).body;
    const cash = await bal('1110');
    expect((await api('post', `ar/receipts/${lone.id}/void`, { date: '2026-02-19' }).expect(201)).body.status).toBe('void');
    expect(Number(cash) - Number(await bal('1110'))).toBe(25);
  });

  it('applies credit notes (sub-ledger only) and voids unapplied documents', async () => {
    const inv = await issue({ customerId: cust, taxMode: 'none', shipTo: undefined, lines: [{ accountId: acct['4100'], amount: '400.00' }] });
    const cn = await issue({ customerId: cust, kind: 'credit_note', taxMode: 'none', shipTo: undefined, lines: [{ accountId: acct['4100'], amount: '150.00' }] });
    expect(cn.number).toMatch(/^CN-2026-/);
    const ar = await bal('1200');
    await api('post', 'ar/applications', { sourceType: 'credit_note', sourceId: cn.id, invoiceId: inv.id, amount: '150', date: '2026-03-01' }).expect(201);
    expect(await bal('1200')).toBe(ar); // no GL effect
    expect(await doc(inv.id)).toMatchObject({ open_amount: '250' }); expect(await doc(cn.id)).toMatchObject({ open_amount: '0' });
    await api('post', `ar/documents/${inv.id}/void`).expect(409);
    const spare = await issue({ customerId: cust, taxMode: 'none', shipTo: undefined, lines: [{ accountId: acct['4100'], amount: '60.00' }] });
    const rev = await bal('4100');
    expect((await api('post', `ar/documents/${spare.id}/void`, { date: '2026-03-02' }).expect(201)).body.status).toBe('void');
    expect(Number(rev) - Number(await bal('4100'))).toBe(60);
  });

  it('prints a customer statement with running balance, aging and unapplied credits', async () => {
    const s = (await api('get', `ar/customers/${cust}/statement?from=2026-02-10&to=2026-03-31`).expect(200)).body;
    expect(s.customer).toMatchObject({ code: 'C-1', name: 'Caribe Retail' });
    const a = s.accounts[0];
    expect(a.currency).toBe('USD');
    expect(a.openingBalance).toBe('2374.25'); // every Feb 1 document, net of the 150 credit note, precedes the window
    expect(a.lines.map((l: { type: string }) => l.type)).toContain('receipt');
    const last = a.lines[a.lines.length - 1];
    expect(last.balance).toBe(a.closingBalance);
    expect(a.openInvoices.map((o: { number: string }) => o.number).length).toBeGreaterThan(0);
    const first = a.openInvoices.find((o: { dueDate: string }) => o.dueDate === '2026-03-01');
    expect(first).toMatchObject({ open: '1070', daysPastDue: 30, bucket: 'd1_30' });
    for (const k of ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus']) {
      const sum = a.openInvoices.filter((o: { bucket: string }) => o.bucket === k).reduce((t: number, o: { open: string }) => t + Number(o.open), 0);
      expect(Number(a.aging[k])).toBeCloseTo(sum, 2);
    }
    expect(a.totalUnapplied).toBe('68.75');
    expect(Number(a.balanceDue)).toBe(Number(a.closingBalance));
    await api('get', `ar/customers/${cust}/statement`, undefined, c2).expect(404);
  });
});
