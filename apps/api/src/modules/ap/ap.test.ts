import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { availableCredit, computeDocument, journalLines, openPayable } from './ap-rules';

describe('AP rules', () => {
  it('computes line amounts, totals and withholding with exact decimals', () => {
    const r = computeDocument([{ accountId: 'a', quantity: '3', unitPrice: '19.99', taxAmount: '4.20' }, { accountId: 'a', amount: '100.005' }], { decimals: 2, withholdingRate: '0.10' });
    expect(r.errors).toEqual([]);
    expect(r.lines.map((l) => l.amount)).toEqual(['59.97', '100.00']); // 100.005 -> 100.00 (half-even)
    expect(r).toMatchObject({ subtotal: '159.97', taxTotal: '4.20', withholdingTotal: '16.00', total: '164.17' });
    expect(computeDocument([{ amount: '0' }, { quantity: '1' }], { decimals: 2, withholdingRate: '0' }).errors).toHaveLength(2);
  });
  it('builds balanced journals: invoice, credit note (mirrored), prepayment, use tax and withholding', () => {
    const lines = [{ lineNo: 1, description: null, accountId: 'exp', quantity: '1', unitPrice: null, amount: '1000.00', taxAmount: '60.00', taxCode: null, costCenterId: null, fundId: null, dimensions: {} }];
    const accts = { control: 'ap', advances: 'adv', withholding: 'wh' };
    const sum = (l: { debit?: string; credit?: string }[], k: 'debit' | 'credit') => l.reduce((t, x) => t + Number(x[k] ?? 0), 0);
    const inv = journalLines('invoice', { lines, total: '1060.00', withholdingTotal: '100.00', useTax: [] }, accts, 'm');
    expect(inv).toEqual([expect.objectContaining({ accountId: 'exp', debit: '1060' }), expect.objectContaining({ accountId: 'ap', credit: '960' }), expect.objectContaining({ accountId: 'wh', credit: '100' })]);
    const cn = journalLines('credit_note', { lines, total: '1060.00', withholdingTotal: '0', useTax: [] }, accts, 'm');
    expect(cn).toEqual([expect.objectContaining({ accountId: 'exp', credit: '1060' }), expect.objectContaining({ accountId: 'ap', debit: '1060' })]);
    const ut = journalLines('invoice', { lines: [{ ...lines[0]!, taxAmount: '0.00' }], total: '1000.00', withholdingTotal: '0', useTax: [{ lineNo: 1, accountId: 'ut', amount: '60.00' }] }, accts, 'm');
    expect(sum(ut, 'debit')).toBe(1060); expect(sum(ut, 'credit')).toBe(1060);
    const pre = journalLines('prepayment', { lines, total: '500.00', withholdingTotal: '0', useTax: [] }, accts, 'm');
    expect(pre).toEqual([expect.objectContaining({ accountId: 'adv', debit: '500.00' }), expect.objectContaining({ accountId: 'ap', credit: '500.00' })]);
  });
  it('derives open and available amounts per kind', () => {
    const base = { total: '1000', withholdingTotal: '100', applied: '200', paid: '300' };
    expect(openPayable({ ...base, kind: 'invoice' }).toFixed()).toBe('400');
    expect(openPayable({ ...base, kind: 'credit_note' }).toFixed()).toBe('0');
    expect(availableCredit({ ...base, kind: 'credit_note' }).toFixed()).toBe('500');
    expect(openPayable({ ...base, kind: 'prepayment' }).toFixed()).toBe('600'); // payable until paid; applications do not reduce it
    expect(availableCredit({ ...base, kind: 'prepayment' }).toFixed()).toBe('800');
  });
});

describe('AP API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, sup: string, sup2: string, cust: string;
  const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  const doc = (o: object = {}) => ({ supplierId: sup, kind: 'invoice', supplierRef: `INV-${Math.random().toString(36).slice(2, 8)}`, docDate: '2026-03-10', lines: [{ description: 'Consulting', accountId: acct['6400'], amount: '1000.00' }], ...o });
  const create = async (o: object = {}) => (await api('post', 'ap/documents', doc(o)).expect(201)).body;
  const postDoc = async (id: string) => { await api('post', `ap/documents/${id}/submit`).expect(201); return (await api('post', `ap/documents/${id}/post`).expect(201)).body; };
  const bal = async (code: string, to = '2026-12-31') => (await api('get', `gl/reports/ledger?accountId=${acct[code]}&from=2026-01-01&to=${to}`).expect(200)).body.closingBalance as string;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard'); await api('post', 'tax/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    acct['2350'] = (await api('post', 'gl/accounts', { code: '2350', name: 'Withholding payable', type: 'liability', parentId: acct['2000'] }).expect(201)).body.id;
    acct['1450'] = (await api('post', 'gl/accounts', { code: '1450', name: 'Advances to suppliers', type: 'asset', parentId: acct['1000'] ?? undefined }).expect(201)).body.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    sup = (await api('post', 'parties', { code: 'S-1', legalName: 'Acme Supplies', isSupplier: true }).expect(201)).body.id;
    sup2 = (await api('post', 'parties', { code: 'S-2', legalName: 'Other Supplier', isSupplier: true }).expect(201)).body.id;
    cust = (await api('post', 'parties', { code: 'C-1', legalName: 'Just a customer', isCustomer: true }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('needs the AP accounts configured before posting', async () => {
    const d = await create();
    expect(msg(await api('post', `ap/documents/${d.id}/submit`).expect(400))).toMatch(/control account/);
    await api('put', 'ap/settings', { controlAccountId: acct['6400'] }).expect(400); // must be a liability
    await api('put', 'ap/settings', { controlAccountId: acct['2100'], advancesAccountId: acct['1450'], withholdingAccountId: acct['2350'] }).expect(200);
    expect((await api('get', 'ap/settings').expect(200)).body).toMatchObject({ controlAccountId: acct['2100'] });
    await api('delete', `ap/documents/${d.id}`).expect(200);
  });

  it('runs an invoice through draft → approval → posting and books the journal through the posting engine', async () => {
    const d = await create({ supplierRef: 'A-100', lines: [{ description: 'Audit', accountId: acct['6400'], quantity: '2', unitPrice: '500.00', taxAmount: '60.00' }] });
    expect(d).toMatchObject({ status: 'draft', subtotal: '1000.000000', tax_total: '60.000000', total: '1060.000000', due_date: '2026-03-10', number: null });
    await api('post', `ap/documents/${d.id}/post`).expect(409); // not approved yet
    expect((await api('post', `ap/documents/${d.id}/submit`).expect(201)).body.status).toBe('approved');
    const p = (await api('post', `ap/documents/${d.id}/post`).expect(201)).body;
    expect(p).toMatchObject({ status: 'posted', number: expect.stringMatching(/^AP-2026-/), open_amount: '1060' });
    expect(await bal('6400')).toBe('1060.00'); expect(await bal('2100')).toBe('1060.00');
    const ev = (await api('get', 'gl/events').expect(200)).body.find((e: { event_type: string; source_ref: string }) => e.event_type === 'ap.document.posted' && e.source_ref === d.id);
    expect(ev).toMatchObject({ status: 'posted', journal_id: p.journal_id });
    await api('post', `ap/documents/${d.id}/post`).expect(409); // already posted
    await api('put', `ap/documents/${d.id}`, { ...doc(), version: p.version }).expect(409); // posted documents are read-only
    // duplicate supplier invoice numbers are refused, case-insensitively
    expect(msg(await api('post', 'ap/documents', doc({ supplierRef: 'a-100' })).expect(409))).toMatch(/already has/);
    await create({ supplierRef: 'A-100', supplierId: sup2 }); // different supplier is fine
  });

  it('validates suppliers, lines, dates, and keeps companies apart', async () => {
    expect(msg(await api('post', 'ap/documents', doc({ supplierId: cust })).expect(400))).toMatch(/not flagged as a supplier/);
    expect(msg(await api('post', 'ap/documents', doc({ lines: [{ amount: '10' }] })).expect(400))).toMatch(/choose an account/);
    expect(msg(await api('post', 'ap/documents', doc({ lines: [{ accountId: acct['6400'], amount: '0' }] })).expect(400))).toMatch(/greater than zero/);
    expect(msg(await api('post', 'ap/documents', doc({ dueDate: '2026-03-01' })).expect(400))).toMatch(/due date/);
    expect(msg(await api('post', 'ap/documents', doc({ currency: 'EUR' })).expect(400))).toMatch(/exchange rate/);
    const d = await create({ glDate: '2027-01-10' }); // period for 2027 does not exist
    expect(msg(await api('post', `ap/documents/${d.id}/submit`).expect(400))).toMatch(/fiscal period/);
    await api('get', `ap/documents/${d.id}`, undefined, c2).expect(404);
    await api('post', 'ap/documents', doc(), c2).expect(400);
  });

  it('books withholding and keeps open amounts net of it', async () => {
    const d = await postDoc((await create({ supplierRef: 'W-1', withholdingRate: '0.10', lines: [{ accountId: acct['6400'], amount: '2000.00' }] })).id);
    expect(d).toMatchObject({ withholding_total: '200.000000', open_amount: '1800' });
    expect(await bal('2350')).toBe('200.00');
  });

  it('self-assesses use tax on purchases and posts it to the tax liability account', async () => {
    const before = await bal('2300');
    const d = await create({ supplierRef: 'U-1', selfAssessUseTax: true, shipTo: { state: 'FL', county: 'Miami-Dade' }, lines: [{ accountId: acct['5100'], amount: '1000.00' }] });
    expect(d.taxes.map((t: { jurisdiction: string; amount: string }) => [t.jurisdiction, t.amount])).toEqual([['US-FL', '60.000000'], ['US-FL-MIAMI-DADE', '10.000000']]);
    expect(d).toMatchObject({ use_tax_total: '70.000000', total: '1000.000000' });
    await postDoc(d.id);
    expect(Number(await bal('2300')) - Number(before)).toBe(70);
    expect(msg(await api('post', 'ap/documents', doc({ selfAssessUseTax: true, lines: [{ accountId: acct['5100'], amount: '10' }] })).expect(400))).toMatch(/shipTo\.state/);
    expect(msg(await api('post', 'ap/documents', doc({ selfAssessUseTax: true, shipTo: { state: 'FL' }, lines: [{ accountId: acct['5100'], amount: '10', taxAmount: '1' }] })).expect(400))).toMatch(/already charged/);
  });

  it('applies credit notes to invoices (sub-ledger only) and enforces the limits', async () => {
    const inv = await postDoc((await create({ supplierRef: 'I-CN', lines: [{ accountId: acct['6300'], amount: '500.00' }] })).id);
    const cn = await postDoc((await create({ kind: 'credit_note', supplierRef: 'CN-1', lines: [{ accountId: acct['6300'], amount: '120.00' }] })).id);
    expect(cn).toMatchObject({ available_credit: '120', open_amount: '0' });
    expect(await bal('6300')).toBe('380.00'); // 500 - 120
    const glBefore = await bal('2100');
    await api('post', 'ap/applications', { creditId: cn.id, invoiceId: inv.id, amount: '200', date: '2026-03-15' }).expect(400); // more than the credit
    await api('post', 'ap/applications', { creditId: cn.id, invoiceId: inv.id, amount: '100.00', date: '2026-03-15' }).expect(201);
    expect(await bal('2100')).toBe(glBefore); // no GL effect
    const invAfter = (await api('get', `ap/documents/${inv.id}`).expect(200)).body;
    expect(invAfter).toMatchObject({ open_amount: '400', amount_applied: '100.000000' });
    expect((await api('get', `ap/documents/${cn.id}`).expect(200)).body).toMatchObject({ available_credit: '20' });
    await api('post', `ap/documents/${inv.id}/void`).expect(409); // applications exist
    await api('post', 'ap/applications', { creditId: inv.id, invoiceId: cn.id, amount: '1', date: '2026-03-15' }).expect(400);
    const otherSupplierInv = await postDoc((await create({ supplierId: sup2, supplierRef: 'I-OTH', lines: [{ accountId: acct['6300'], amount: '50' }] })).id);
    expect(msg(await api('post', 'ap/applications', { creditId: cn.id, invoiceId: otherSupplierInv.id, amount: '10', date: '2026-03-15' }).expect(400))).toMatch(/different suppliers/);
    const items = (await api('get', `ap/suppliers/${sup}/open-items`).expect(200)).body;
    expect(items.credits.map((c: { supplier_ref: string }) => c.supplier_ref)).toContain('CN-1');
    expect(Number(items.totalPayable)).toBeGreaterThan(0);
  });

  it('records prepayments in Advances and moves them to AP when applied', async () => {
    const pre = await postDoc((await create({ kind: 'prepayment', supplierRef: 'ADV-1', lines: [{ description: 'Deposit', amount: '300.00' }] })).id);
    expect(await bal('1450')).toBe('300.00');
    expect(pre).toMatchObject({ open_amount: '300', available_credit: '300' });
    const inv = await postDoc((await create({ supplierRef: 'I-ADV', lines: [{ accountId: acct['6200'], amount: '1000.00' }] })).id);
    const apBefore = await bal('2100');
    const app1 = (await api('post', 'ap/applications', { creditId: pre.id, invoiceId: inv.id, amount: '300.00', date: '2026-03-20' }).expect(201)).body;
    expect(app1.journal_id).toBeTruthy();
    expect(await bal('1450')).toBe('0.00'); expect(Number(await bal('2100'))).toBe(Number(apBefore) - 300);
    expect((await api('get', `ap/documents/${pre.id}`).expect(200)).body).toMatchObject({ available_credit: '0', open_amount: '300' }); // the advance itself still has to be paid (T4.3)
    expect((await api('get', `ap/documents/${inv.id}`).expect(200)).body.open_amount).toBe('700');
    expect(msg(await api('post', 'ap/documents', doc({ kind: 'prepayment', lines: [{ amount: '10' }, { amount: '10' }] })).expect(400))).toMatch(/exactly one line/);
  });

  it('voids a posted document by reversing its entry', async () => {
    const before = await bal('6900');
    const d = await postDoc((await create({ supplierRef: 'V-1', lines: [{ accountId: acct['6900'], amount: '75.00' }] })).id);
    expect(await bal('6900')).toBe((Number(before) + 75).toFixed(2));
    expect((await api('post', `ap/documents/${d.id}/void`, { date: '2026-03-31' }).expect(201)).body.status).toBe('void');
    expect(await bal('6900')).toBe(Number(before).toFixed(2));
    await create({ supplierRef: 'V-1', lines: [{ accountId: acct['6900'], amount: '75.00' }] }); // number is free again
  });

  it('routes large documents through an approval policy, then posts after approval', async () => {
    const adminId = (await http().get('/api/v1/auth/me').set({ Authorization: `Bearer ${admin}` }).expect(200)).body.id;
    await api('post', 'approvals/policies', { entityType: 'ap_document', name: 'Large AP', minAmount: '5000', steps: [{ name: 'Controller', approverType: 'user', approverId: adminId }] }).expect(201);
    const small = await create({ lines: [{ accountId: acct['6400'], amount: '100' }] });
    expect((await api('post', `ap/documents/${small.id}/submit`).expect(201)).body.status).toBe('approved');
    const h = { Authorization: `Bearer ${admin}` };
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'apmaker', name: 'AP maker' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['ap.documents.read', 'ap.documents.create', 'workflow.requests.submit', 'workflow.requests.read'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h).send({ email: 'apmaker@test.local', fullName: 'AP Maker', password: 'User-Password-123' }).expect(201)).body;
    await http().put(`/api/v1/iam/users/${u.id}/roles`).set(h).send({ roleIds: [role] }).expect(200);
    const maker = (await http().post('/api/v1/auth/login').send({ email: 'apmaker@test.local', password: 'User-Password-123' }).expect(201)).body.accessToken;
    const big = await create({ lines: [{ accountId: acct['6400'], amount: '9000' }] });
    const pending = (await http().post(`/api/v1/ap/documents/${big.id}/submit`).set({ Authorization: `Bearer ${maker}`, 'X-Company-Id': c1 }).expect(201)).body;
    expect(pending).toMatchObject({ status: 'pending_approval', approval_id: expect.any(String) });
    await api('post', `ap/documents/${big.id}/post`).expect(409);
    await api('put', `ap/documents/${big.id}`, { ...doc(), version: pending.version }).expect(409);
    await api('post', `approvals/requests/${pending.approval_id}/approve`, { comment: 'ok' }).expect(201);
    expect((await api('get', `ap/documents/${big.id}`).expect(200)).body.status).toBe('approved');
    expect((await api('post', `ap/documents/${big.id}/post`).expect(201)).body.status).toBe('posted');
  });
});
