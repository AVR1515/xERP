import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { classifyCash, summarizeTax } from './finreports-rules';

describe('finance report rules', () => {
  it('classifies cash counter-accounts', () => {
    expect([classifyCash('revenue', '4100'), classifyCash('expense', '6200'), classifyCash('asset', '1200'), classifyCash('asset', '1500'), classifyCash('liability', '2100'), classifyCash('liability', '2700'), classifyCash('equity', '3100')])
      .toEqual(['operating', 'operating', 'operating', 'investing', 'operating', 'financing', 'financing']);
  });
  it('summarizes tax by jurisdiction netting credit notes and separating exempt bases', () => {
    const r = (o: object) => ({ jurisdiction: 'US-FL', taxType: 'sales', name: 'FL', rate: '0.06', base: '1000', amount: '60', exempt: false, sign: 1 as const, ...o });
    const s = summarizeTax([r({}), r({ base: '100', amount: '6', sign: -1 }), r({ base: '500', amount: '0', exempt: true }), r({ jurisdiction: 'US-PR', taxType: 'ivu', rate: '0.115', base: '200', amount: '23' })]);
    expect(s).toEqual([expect.objectContaining({ jurisdiction: 'US-PR', taxType: 'ivu', taxableSales: '200', tax: '23' }), expect.objectContaining({ jurisdiction: 'US-FL', taxableSales: '900', exemptSales: '500', tax: '54' })]);
  });
});

describe('finance reports API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, cust: string, exempt: string, sup: string, bank: string;
  const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  const issue = async (o: object) => { const d = (await api('post', 'ar/documents', { kind: 'invoice', docDate: '2026-03-05', dueDate: '2026-04-04', lines: [{ accountId: acct['4100'], amount: '1000.00' }], ...o }).expect(201)).body; await api('post', `ar/documents/${d.id}/submit`).expect(201); return (await api('post', `ar/documents/${d.id}/post`).expect(201)).body; };
  const je = async (date: string, desc: string, debit: string, credit: string, amount: string) => { const j = (await api('post', 'gl/journals', { entryDate: date, description: desc, lines: [{ accountId: acct[debit], debit: amount }, { accountId: acct[credit], credit: amount }] }).expect(201)).body; await api('post', `gl/journals/${j.id}/submit`); await api('post', `gl/journals/${j.id}/post`).expect(201); };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard'); await api('post', 'tax/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('put', 'ar/settings', { controlAccountId: acct['1200'] }).expect(200);
    await api('put', 'ap/settings', { controlAccountId: acct['2100'] }).expect(200);
    bank = (await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['1110'] }).expect(201)).body.id;
    cust = (await api('post', 'parties', { code: 'C-1', legalName: 'Caribe Retail', isCustomer: true }).expect(201)).body.id;
    exempt = (await api('post', 'parties', { code: 'C-2', legalName: 'Reseller', isCustomer: true }).expect(201)).body.id;
    sup = (await api('post', 'parties', { code: 'S-1', legalName: 'Acme Supplies', isSupplier: true }).expect(201)).body.id;
    await api('post', 'tax/exemptions', { partyId: exempt, kind: 'resale', certificateNo: 'RES-9', validFrom: '2026-01-01' }).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  it('reports sales tax and IVU by jurisdiction, net of credit notes, with exempt sales and use tax', async () => {
    await issue({ customerId: cust, shipTo: { state: 'FL', county: 'Miami-Dade' } }); // 1000 + 60 + 10
    await issue({ customerId: cust, shipTo: { state: 'PR', city: 'San Juan' }, lines: [{ accountId: acct['4200'], amount: '200.00' }] }); // IVU 23
    await issue({ customerId: exempt, shipTo: { state: 'FL', county: 'Miami-Dade' } }); // exempt 1000
    await issue({ customerId: cust, kind: 'credit_note', shipTo: { state: 'FL', county: 'Miami-Dade' }, lines: [{ accountId: acct['4100'], amount: '100.00' }] }); // -100, -7
    await issue({ customerId: cust, docDate: '2026-04-20', dueDate: '2026-05-20', shipTo: { state: 'TX' } }); // outside the period
    const ap = (await api('post', 'ap/documents', { supplierId: sup, kind: 'invoice', supplierRef: 'U-1', docDate: '2026-03-12', selfAssessUseTax: true, shipTo: { state: 'FL', county: 'Miami-Dade' }, lines: [{ accountId: acct['5100'], amount: '500.00' }] }).expect(201)).body;
    await api('post', `ap/documents/${ap.id}/submit`).expect(201); await api('post', `ap/documents/${ap.id}/post`).expect(201);
    const r = (await api('get', 'reports/sales-tax?from=2026-03-01&to=2026-03-31').expect(200)).body;
    const row = (j: string) => r.rows.find((x: { jurisdiction: string }) => x.jurisdiction === j);
    expect(row('US-FL')).toMatchObject({ taxType: 'sales', taxableSales: '900', exemptSales: '1000', tax: '54' });
    expect(row('US-FL-MIAMI-DADE')).toMatchObject({ taxableSales: '900', tax: '9' });
    expect(row('US-PR')).toMatchObject({ taxType: 'ivu', taxableSales: '200', tax: '21' }); expect(row('US-PR-MUNICIPAL')).toMatchObject({ taxType: 'ivu', tax: '2' });
    expect(r.totals).toMatchObject({ grossSales: '2100', taxableSales: '1100', exemptSales: '1000', nonTaxableSales: '0', ivuCollected: '23', useTaxDue: '35' });
    expect(r.totals).toMatchObject({ salesTaxCollected: '63', taxCollected: '86' }); // FL 54 + Miami-Dade 9 + IVU 23
    expect(r.useTax.map((u: { jurisdiction: string; tax: string }) => [u.jurisdiction, u.tax])).toEqual([['US-FL', '30'], ['US-FL-MIAMI-DADE', '5']]);
    expect((await api('get', 'reports/sales-tax?from=2026-04-01&to=2026-04-30').expect(200)).body.rows.map((x: { jurisdiction: string }) => x.jurisdiction)).toEqual(['US-TX']);
    expect(msg(await api('get', 'reports/sales-tax?from=2026-04-01&to=2026-03-01').expect(400))).toMatch(/must not be after/);
    expect((await api('get', 'reports/sales-tax?from=2026-03-01&to=2026-03-31', undefined, c2).expect(200)).body.rows).toEqual([]);
  });

  it('ages payables and receivables as of a date', async () => {
    const ar = (await api('get', 'reports/ar-aging?asOf=2026-04-30').expect(200)).body;
    expect(ar.customers.length).toBeGreaterThan(0);
    const ap = (await api('get', 'reports/ap-aging?asOf=2026-04-30').expect(200)).body;
    expect(ap.suppliers).toHaveLength(1);
    expect(ap.suppliers[0]).toMatchObject({ code: 'S-1', invoices: 1, total: '500', availableCredits: '0' });
    expect(ap.totals).toEqual([expect.objectContaining({ currency: 'USD', total: '500' })]);
    expect((await api('get', 'reports/ap-aging?asOf=2026-03-01').expect(200)).body.suppliers).toEqual([]); // before the invoice date
  });

  it('builds a direct-method cash flow statement that reconciles to the bank ledger', async () => {
    expect((await api('get', 'reports/cash-flow?from=2026-03-01&to=2026-03-31').expect(200)).body).toMatchObject({ openingCash: '0', closingCash: '0', netChange: '0', reconciles: true });
    await je('2026-02-10', 'Capital', '1110', '3100', '50000'); // before the window: opening cash
    await je('2026-03-10', 'Cash sale', '1110', '4100', '2000');
    await je('2026-03-12', 'Rent', '6200', '1110', '900');
    await je('2026-03-15', 'Equipment', '1500', '1110', '12000');
    await je('2026-03-20', 'Owner contribution', '1110', '3100', '5000');
    await je('2026-03-25', 'Collections', '1110', '1200', '300');
    const r = (await api('get', 'reports/cash-flow?from=2026-03-01&to=2026-03-31').expect(200)).body;
    const sec = (c: string) => r.sections.find((s: { category: string }) => s.category === c);
    expect(r).toMatchObject({ openingCash: '50000', netChange: '-5600', closingCash: '44400', reconciles: true });
    expect(sec('operating')).toMatchObject({ total: '1400' }); expect(sec('investing')).toMatchObject({ total: '-12000' }); expect(sec('financing')).toMatchObject({ total: '5000' });
    expect(sec('operating').lines.map((l: { code: string; amount: string }) => [l.code, l.amount])).toEqual([['1200', '300'], ['4100', '2000'], ['6200', '-900']]);
    await api('get', 'reports/cash-flow?from=2026-03-01').expect(400);
  });
});
