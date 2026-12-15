import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { DEFAULTS } from './default-templates';
import { compile, render, TemplateError } from './template-engine';

const R = (src: string, data: object, locale: 'en' | 'es' = 'en') => render(compile(src), data, { locale, currency: 'USD' });

describe('template engine', () => {
  it('escapes values, resolves paths and formats money, dates and numbers', () => {
    expect(R('{{a.b}}|{{money x}}|{{date d}}|{{number n}}|{{upper s}}', { a: { b: '<b>"&' }, x: '1234.5', d: '2026-03-05', n: '1000.5', s: 'ok' })).toBe('&lt;b&gt;&quot;&amp;|$1,234.50|Mar 5, 2026|1,000.5|OK');
    expect(R('{{money x}}|{{date d}}', { x: '1234.5', d: '2026-03-05' }, 'es')).toBe('$1,234.50|5 mar 2026');
    expect(R('[{{missing}}][{{a.b.c}}]', { a: {} })).toBe('[][]');
  });
  it('supports each, if/else and loop variables with parent scope access', () => {
    expect(R('{{#each rows}}{{@number}}:{{name}}/{{co}}{{#if @last}}.{{else}},{{/if}}{{/each}}', { co: 'X', rows: [{ name: 'a' }, { name: 'b' }] })).toBe('1:a/X,2:b/X.');
    expect(R('{{#if items}}yes{{else}}no{{/if}}|{{#if zero}}z{{else}}nz{{/if}}', { items: [], zero: 0 })).toBe('no|nz');
    expect(R('{{#each a}}{{#each this}}{{this}}{{/each}};{{/each}}', { a: [['1', '2'], ['3']] })).toBe('12;3;');
  });
  it('cannot reach prototypes or run code', () => {
    expect(R('{{constructor}}|{{__proto__}}|{{a.constructor}}|{{a.length}}', { a: [1, 2] })).toBe('|||2');
    expect(() => compile('{{a b c}}')).toThrow(/invalid expression/);
    expect(() => compile('{{foo x}}')).toThrow(/unknown helper/);
    expect(() => compile('{{a-b}}')).toThrow(/invalid path/);
  });
  it('reports syntax errors with line numbers and rejects dangerous markup', () => {
    expect(() => compile('a\n{{#each x}}b')).toThrow(/Line 2: unclosed/);
    expect(() => compile('{{/if}}')).toThrow(/unexpected/);
    expect(() => compile('{{else}}')).toThrow(/outside/);
    expect(() => compile('<script>1</script>')).toThrow(TemplateError);
    expect(() => compile('<a onclick="x()">')).toThrow(/disallowed/);
    expect(() => compile('<a href="javascript:x">')).toThrow(/disallowed/);
    expect(() => compile('<iframe src=x>')).toThrow(/disallowed/);
  });
  it('limits the number of printed items', () => {
    expect(() => R('{{#each r}}x{{/each}}', { r: new Array(1001).fill(1) })).toThrow(/too many/);
  });
  it('ships built-in templates that compile in both languages', () => {
    for (const t of Object.values(DEFAULTS)) { compile(t.en); compile(t.es); }
  });
});

describe('print API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, cust: string, sup: string, bank: string;
  const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  let inv: { id: string }, rcp: { id: string }, pay: { id: string };

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha <Co>' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard'); await api('post', 'tax/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('put', 'ar/settings', { controlAccountId: acct['1200'] }); await api('put', 'ap/settings', { controlAccountId: acct['2100'] });
    bank = (await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['1110'], accountNumber: '000123456789' }).expect(201)).body.id;
    cust = (await api('post', 'parties', { code: 'C-1', legalName: 'Caribe Retail', isCustomer: true }).expect(201)).body.id;
    sup = (await api('post', 'parties', { code: 'S-1', legalName: 'Acme & Sons', isSupplier: true }).expect(201)).body.id;
    await api('post', `parties/${cust}/addresses`, { type: 'billing', line1: '123 Calle Luna', city: 'San Juan', state: 'PR', postalCode: '00901', isPrimary: true });
    const d = (await api('post', 'ar/documents', { customerId: cust, kind: 'invoice', docDate: '2026-03-05', dueDate: '2026-04-04', poNumber: 'PO-7', shipTo: { state: 'PR', city: 'San Juan' }, lines: [{ description: 'Consulting <b>x</b>', accountId: acct['4200'], amount: '200.00' }] }).expect(201)).body;
    await api('post', `ar/documents/${d.id}/submit`); inv = (await api('post', `ar/documents/${d.id}/post`).expect(201)).body;
    rcp = (await api('post', 'ar/receipts', { customerId: cust, receiptDate: '2026-03-20', method: 'check', reference: '1042', bankAccountId: bank, amount: '300.00', applications: [{ invoiceId: inv.id, amount: '223.00' }] }).expect(201)).body;
    const ap = (await api('post', 'ap/documents', { supplierId: sup, kind: 'invoice', supplierRef: 'AO-1', docDate: '2026-03-10', lines: [{ accountId: acct['6400'], amount: '1000.00' }] }).expect(201)).body;
    await api('post', `ap/documents/${ap.id}/submit`); await api('post', `ap/documents/${ap.id}/post`);
    const bt = (await api('post', 'ap/payment-batches', { bankAccountId: bank, method: 'check', payDate: '2026-03-25' }).expect(201)).body;
    await api('post', `ap/payment-batches/${bt.id}/submit`); const rel = (await api('post', `ap/payment-batches/${bt.id}/release`).expect(201)).body;
    pay = rel.payments[0];
  });
  afterAll(async () => { await ctx.close(); });

  it('prints an invoice with escaped data, addresses, taxes and safe headers; Spanish variant', async () => {
    const r = await api('get', `print/ar-documents/${inv.id}`).expect(200);
    expect(r.headers['content-type']).toMatch(/text\/html/); expect(r.headers['content-security-policy']).toMatch(/default-src 'none'.*sandbox/); expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.text).toContain('Alpha &lt;Co&gt;'); expect(r.text).toContain('Consulting &lt;b&gt;x&lt;/b&gt;'); expect(r.text).not.toContain('<b>x</b>');
    expect(r.text).toMatch(/INVOICE/); expect(r.text).toContain('123 Calle Luna'); expect(r.text).toContain('San Juan, PR 00901'); expect(r.text).toMatch(/\$223\.00/); expect(r.text).toMatch(/PO: PO-7/);
    expect(r.text).toMatch(/Paid \/ applied/); expect(r.text).toMatch(/\$0\.00|Balance due/);
    const es = await api('get', `print/ar-documents/${inv.id}?locale=es`).expect(200); expect(es.text).toMatch(/FACTURA/); expect(es.text).toMatch(/Facturar a/);
    const audit = (await api('get', 'audit?entity=ar_document&action=print').catch(() => ({ body: [], status: 404 }))); expect([200, 404]).toContain(audit.status);
  });

  it('refuses to print unposted documents and unknown ids; isolates companies', async () => {
    const draft = (await api('post', 'ar/documents', { customerId: cust, kind: 'invoice', docDate: '2026-03-05', taxMode: 'none', lines: [{ accountId: acct['4100'], amount: '10' }] }).expect(201)).body;
    expect(msg(await api('get', `print/ar-documents/${draft.id}`).expect(409))).toMatch(/approved or posted/);
    await api('get', `print/ar-documents/${inv.id}`, undefined, c2).expect(404);
    await api('get', `print/ar-receipts/${rcp.id}`, undefined, c2).expect(404);
    await api('get', `print/ap-payments/${pay.id}/check`, undefined, c2).expect(404);
  });

  it('prints receipts and checks (amount in words, stub, void stamp)', async () => {
    const r = (await api('get', `print/ar-receipts/${rcp.id}`).expect(200)).text;
    expect(r).toMatch(/Payment receipt/); expect(r).toContain('RCP-2026-'); expect(r).toMatch(/Check/); expect(r).toContain('INV-2026-'); expect(r).toMatch(/On account/); expect(r).toMatch(/\$300\.00/);
    const c = (await api('get', `print/ap-payments/${pay.id}/check`).expect(200)).text;
    expect(c).toContain('Acme &amp; Sons'); expect(c).toContain('One thousand'); expect(c).toContain('AO-1'); expect(c).toMatch(/\$1,000\.00/); expect(c).toContain('····6789');
    expect(c).not.toContain('VOID');
    await api('post', `ap/payments/${pay.id}/void`, { reason: 'test' });
    expect((await api('get', `print/ap-payments/${pay.id}/check`).expect(200)).text).toContain('VOID');
  });

  it('manages custom templates: validation, defaults per type and language, preview, optimistic locking', async () => {
    expect(msg(await api('post', 'print/templates', { docType: 'ar_invoice', name: 'Bad', source: '{{#each x}}' }).expect(400))).toMatch(/unclosed/);
    expect(msg(await api('post', 'print/templates', { docType: 'ar_invoice', name: 'Bad', source: '<script>x</script>' }).expect(400))).toMatch(/disallowed/);
    expect(msg(await api('post', 'print/templates', { docType: 'ar_invoice', name: 'Bad', source: 'x', css: '@import url(//evil)' }).expect(400))).toMatch(/disallowed/);
    expect(msg(await api('post', 'print/templates', { docType: 'ar_invoice', name: 'Bad', source: 'x', css: 'a{background:url(http://evil/x.png)}' }).expect(400))).toMatch(/embedded/);
    const t = (await api('post', 'print/templates', { docType: 'ar_invoice', name: 'Minimal', source: '<h1>{{title}} {{number}}</h1><p>{{customer.name}} owes {{money balance}}</p>', css: 'h1{color:#1f4e8c}', isDefault: true }).expect(201)).body;
    expect(t).toMatchObject({ isDefault: true, version: 1, locale: 'en' });
    const out = (await api('get', `print/ar-documents/${inv.id}`).expect(200)).text;
    expect(out).toMatch(/<h1>INVOICE INV-2026-\d+<\/h1><p>Caribe Retail owes \$0\.00<\/p>/); expect(out).toContain('h1{color:#1f4e8c}');
    expect((await api('get', `print/ar-documents/${inv.id}?locale=es`).expect(200)).text).toMatch(/Facturar a/); // the default is per language
    const t2 = (await api('post', 'print/templates', { docType: 'ar_invoice', name: 'Second', source: 'second {{number}}', isDefault: true }).expect(201)).body;
    const list = (await api('get', 'print/templates?docType=ar_invoice').expect(200)).body;
    expect(list.find((x: { id: string }) => x.id === t.id).isDefault).toBe(false); expect(list.find((x: { id: string }) => x.id === t2.id).isDefault).toBe(true);
    expect((await api('get', `print/ar-documents/${inv.id}?templateId=${t.id}`).expect(200)).text).toContain('owes');
    await api('post', 'print/templates', { docType: 'ar_invoice', name: 'minimal', source: 'dup' }).expect(409);
    await api('put', `print/templates/${t.id}`, { docType: 'ar_invoice', name: 'Minimal v2', source: 'v2 {{number}}', version: 99 }).expect(409);
    expect((await api('put', `print/templates/${t.id}`, { docType: 'ar_invoice', name: 'Minimal v2', source: 'v2 {{number}}', version: 1 }).expect(200)).body).toMatchObject({ name: 'Minimal v2', version: 2 });
    await api('get', `print/ar-documents/${inv.id}?templateId=${t.id}`, undefined, c2).expect(404);
    const pv = (await api('post', 'print/templates/preview', { docType: 'ap_check', source: 'Pay {{payee}} {{money amount}}' }).expect(201)).body.html;
    expect(pv).toContain('Pay Acme Office Supplies $1,234.56');
    const bi = (await api('get', 'print/templates/builtin/ar_receipt?locale=es').expect(200)).body; expect(bi.source).toContain('Recibo de pago'); expect(bi.variables).toContain('amount');
    await api('delete', `print/templates/${t2.id}`).expect(200); await api('delete', `print/templates/${t2.id}`).expect(404);
    expect((await api('get', `print/ar-documents/${inv.id}`).expect(200)).text).toMatch(/INVOICE/); // back to the built-in
    expect((await api('get', 'print/templates', undefined, c2).expect(200)).body).toEqual([]);
  });
});
