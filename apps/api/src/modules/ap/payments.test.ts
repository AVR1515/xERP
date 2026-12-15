import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { abaOk, buildNacha, field } from './nacha';
import { amountInWords, positivePayCsv, threshold1099, withheldShare } from './payment-rules';

describe('NACHA builder', () => {
  const entry = (n: number, routing = '021000021') => ({ transactionCode: '22' as const, rdfiRouting: routing, accountNumber: `00012345${n}`, amountCents: 123456 + n, individualId: `PAY${n}`, individualName: `Proveedor Ñandú ${n}` });
  const file = (entries = [entry(1), entry(2), entry(3)]) => buildNacha({ immediateDestination: '021000021', immediateOrigin: '1123456789', destinationName: 'Chase', originName: 'Alpha Inc', createdAt: new Date('2026-03-10T14:30:00Z'), referenceCode: 'PAY-2026', batches: [{ companyName: 'Alpha Inc', companyId: '1123456789', secCode: 'CCD', entryDescription: 'VENDOR PMT', effectiveDate: '2026-03-12', odfiRouting: '021000021', entries }] });
  it('validates ABA routing numbers and sanitises names', () => {
    expect(['021000021', '011401533', '091000019', '121000248'].every(abaOk)).toBe(true);
    expect(abaOk('021000022')).toBe(false); expect(abaOk('12345')).toBe(false);
    expect(field('Ñandú & Co. <script>', 22)).toBe('NANDU & CO. SCRIPT'.padEnd(22, ' '));
  });
  it('writes 94-character records in blocks of ten with consistent controls', () => {
    const { text, records, totalCredit, entryCount } = file();
    const lines = text.trimEnd().split('\n');
    expect(lines.every((l) => l.length === 94)).toBe(true);
    expect(lines.length % 10).toBe(0); expect(records).toBe(lines.length);
    expect(lines.map((l) => l[0]).join('').replace(/9+$/, '')).toBe('156668'); // file header, batch header, 3 entries, batch control (the file control 9 merges with the padding)
    expect(entryCount).toBe(3); expect(totalCredit).toBe(123457 + 123458 + 123459);
    const header = lines[0]!, batchHeader = lines[1]!, detail = lines[2]!, batchControl = lines[5]!, fileControl = lines[6]!;
    expect(header.slice(0, 13)).toBe('101 021000021'); expect(header.slice(13, 23)).toBe('1123456789'); expect(header.slice(23, 29)).toBe('260310'); expect(header.slice(29, 33)).toBe('1430');
    expect(batchHeader.slice(0, 4)).toBe('5220'); expect(batchHeader.slice(50, 53)).toBe('CCD'); expect(batchHeader.slice(69, 75)).toBe('260312');
    expect(detail.slice(0, 12)).toBe('622021000021'); expect(detail.slice(29, 39)).toBe('0000123457'); expect(detail.slice(54, 76).trim()).toBe('PROVEEDOR NANDU 1'); expect(detail.slice(79)).toBe('021000020000001');
    expect(batchControl.slice(0, 10)).toBe('8220000003'); expect(batchControl.slice(10, 20)).toBe(String(3 * 2100002).padStart(10, '0')); // entry hash = sum of the 8-digit RDFI ids
    expect(batchControl.slice(32, 44)).toBe(String(370374).padStart(12, '0'));
    expect(fileControl.slice(0, 13)).toBe('9000001000001'); expect(fileControl.slice(13, 21)).toBe('00000003');
  });
  it('rejects bad data instead of writing a broken file', () => {
    expect(() => file([entry(1, '021000022')])).toThrow(/routing/);
    expect(() => file([{ ...entry(1), accountNumber: '12ab' }])).toThrow(/account/);
    expect(() => file([{ ...entry(1), amountCents: 0 }])).toThrow(/amount/);
  });
});

describe('payment helpers', () => {
  it('spells check amounts', () => {
    expect(amountInWords('1234.56')).toBe('One thousand two hundred thirty-four and 56/100');
    expect(amountInWords('0.5')).toBe('Zero and 50/100'); expect(amountInWords('21000000.01')).toBe('Twenty-one million and 01/100');
    expect(amountInWords('100')).toBe('One hundred and 00/100'); expect(() => amountInWords('-1')).toThrow();
  });
  it('writes a neutral positive-pay file with voids', () => {
    expect(positivePayCsv([{ accountNumber: '123', checkNumber: 1001, issueDate: '2026-03-10', amount: '10.5', payee: 'Acme, Inc.', voided: false }, { accountNumber: '123', checkNumber: 1002, issueDate: '2026-03-10', amount: '3', payee: 'B', voided: true }]))
      .toBe('AccountNumber,CheckNumber,IssueDate,Amount,Payee,Type\r\n123,1001,2026-03-10,10.50,"Acme, Inc.",I\r\n123,1002,2026-03-10,3.00,B,V\r\n');
  });
  it('picks the 1099 threshold by year and splits withholding proportionally', () => {
    expect(threshold1099(2025)).toBe('600'); expect(threshold1099(2026)).toBe('2000');
    expect(withheldShare({ supplierId: 's', amount: '900', docTotal: '1000', docWithholding: '100', payDate: '2026-01-01' })).toMatchObject({ gross: expect.anything() });
    const s = withheldShare({ supplierId: 's', amount: '450', docTotal: '1000', docWithholding: '100', payDate: '2026-01-01' });
    expect(s.gross.toFixed(2)).toBe('500.00'); expect(s.withheld.toFixed(2)).toBe('50.00');
  });
});

describe('AP payments API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, admin: string, bank: string, s1: string, s2: string, s3: string;
  const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c1 }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  let n = 0;
  const invoice = async (supplierId: string, amount: string, o: object = {}) => {
    const d = (await api('post', 'ap/documents', { supplierId, kind: 'invoice', supplierRef: `INV-${++n}`, docDate: '2026-02-01', dueDate: '2026-03-01', lines: [{ accountId: acct['6400'], amount }], ...o }).expect(201)).body;
    await api('post', `ap/documents/${d.id}/submit`).expect(201);
    return (await api('post', `ap/documents/${d.id}/post`).expect(201)).body;
  };
  const doc = async (id: string) => (await api('get', `ap/documents/${id}`).expect(200)).body;
  const bal = async (code: string) => (await api('get', `gl/reports/ledger?accountId=${acct[code]}&from=2026-01-01&to=2026-12-31`).expect(200)).body.closingBalance as string;
  const batch = async (o: object = {}) => (await api('post', 'ap/payment-batches', { bankAccountId: bank, method: 'check', payDate: '2026-03-10', ...o }).expect(201)).body;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha Inc' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    acct['2350'] = (await api('post', 'gl/accounts', { code: '2350', name: 'Withholding payable', type: 'liability', parentId: acct['2000'] }).expect(201)).body.id;
    await api('put', 'ap/settings', { controlAccountId: acct['2100'], withholdingAccountId: acct['2350'] }).expect(200);
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('post', 'gl/journals', { entryDate: '2026-01-02', description: 'Opening cash', lines: [{ accountId: acct['1110'], debit: '100000' }, { accountId: acct['3100'], credit: '100000' }] }).then(async (r) => { await api('post', `gl/journals/${r.body.id}/submit`); await api('post', `gl/journals/${r.body.id}/post`); });
    for (const [code, name] of [['S-1', 'Acme Consulting'], ['S-2', 'Boricua Servicios'], ['S-3', 'No Bank Supplier']] as const) {
      const id = (await api('post', 'parties', { code, legalName: name, isSupplier: true, ...(code !== 'S-3' ? { taxIdType: 'ein', taxId: code === 'S-1' ? '123456789' : '660123456' } : {}) }).expect(201)).body.id;
      if (code === 'S-1') s1 = id; else if (code === 'S-2') s2 = id; else s3 = id;
      if (code !== 'S-3') await api('post', `parties/${id}/bank-accounts`, { bankName: 'Supplier Bank', holderName: name, routingNumber: code === 'S-1' ? '021000021' : '011401533', accountNumber: code === 'S-1' ? '000123456789' : '98765432' }).expect(201);
    }
  });
  afterAll(async () => { await ctx.close(); });

  it('manages company bank accounts', async () => {
    await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['6400'] }).expect(400); // must be an asset
    await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['1110'], routingNumber: '021000022' }).expect(400);
    const b = (await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['1110'], routingNumber: '021000021', accountNumber: '555000111222', achCompanyId: '1123456789', achCompanyName: 'ALPHA INC', nextCheckNumber: 5001 }).expect(201)).body;
    bank = b.id;
    expect(b).toMatchObject({ account_last4: '1222', next_check_number: 5001 }); expect(JSON.stringify(b)).not.toContain('555000111222');
    await api('post', 'ap/bank-accounts', { code: 'op', name: 'dup', bankName: 'x', glAccountId: acct['1110'] }).expect(409);
  });

  it('builds a check batch, books one entry per payment, numbers the checks and marks documents paid', async () => {
    const a = await invoice(s1, '1000.00'), b = await invoice(s1, '500.00'), c = await invoice(s2, '2000.00', { withholdingRate: '0.10' });
    const bt = await batch({ dueOnOrBefore: '2026-03-31' });
    expect(bt).toMatchObject({ status: 'draft', total: '3300.000000' }); expect(bt.payments).toHaveLength(2);
    expect(bt.payments.find((p: { supplier_id: string }) => p.supplier_id === s1)).toMatchObject({ amount: '1500.000000' });
    await api('post', `ap/payment-batches/${bt.id}/release`).expect(409); // not approved
    await api('post', 'ap/payment-batches', { bankAccountId: bank, method: 'check', payDate: '2026-03-10' }).expect(409); // documents already reserved by the draft
    expect((await api('post', `ap/payment-batches/${bt.id}/submit`).expect(201)).body.status).toBe('approved');
    const before = await bal('1110');
    const rel = (await api('post', `ap/payment-batches/${bt.id}/release`).expect(201)).body;
    expect(rel).toMatchObject({ status: 'released', number: expect.stringMatching(/^PAY-2026-/) });
    expect(rel.payments.map((p: { check_number: number }) => p.check_number).sort()).toEqual([5001, 5002]);
    expect(Number(before) - Number(await bal('1110'))).toBe(3300);
    expect(await doc(a.id)).toMatchObject({ amount_paid: '1000.000000', open_amount: '0' });
    expect(await doc(c.id)).toMatchObject({ withholding_total: '200.000000', amount_paid: '1800.000000', open_amount: '0' });
    expect((await api('get', `ap/suppliers/${s1}/open-items`).expect(200)).body.totalPayable).toBe('0');
    expect(await bal('2100')).toBe('0.00'); // payables net to zero after payment; withholding stays in 2350
    expect(await bal('2350')).toBe('200.00');
    const checks = (await api('get', `ap/payment-batches/${bt.id}/checks`).expect(200)).body;
    expect(checks.find((x: { payee: string }) => x.payee === 'Acme Consulting')).toMatchObject({ checkNumber: expect.any(Number), amount: '1500.00', amountInWords: 'One thousand five hundred and 00/100', memo: expect.stringContaining('INV-') });
    // a second release or edit is refused; paid documents cannot be voided
    await api('post', `ap/payment-batches/${bt.id}/release`).expect(409);
    await api('post', `ap/documents/${b.id}/void`).expect(409);
    // next batch continues the check sequence
    await invoice(s1, '10.00'); const b2 = await batch({ supplierId: s1 });
    await api('post', `ap/payment-batches/${b2.id}/submit`); expect((await api('post', `ap/payment-batches/${b2.id}/release`).expect(201)).body.payments[0].check_number).toBe(5003);
  });

  it('writes a positive-pay file and voids a check, reopening the invoice', async () => {
    const inv = await invoice(s2, '300.00');
    const bt = await batch({ supplierId: s2 }); await api('post', `ap/payment-batches/${bt.id}/submit`);
    const rel = (await api('post', `ap/payment-batches/${bt.id}/release`).expect(201)).body;
    const pay = rel.payments[0];
    const pp = await api('get', `ap/payment-batches/${bt.id}/positive-pay`).expect(200);
    expect(pp.headers['content-type']).toMatch(/text\/csv/); expect(pp.text).toContain(`555000111222,${pay.check_number},2026-03-10,300.00,Boricua Servicios,I`);
    expect(await doc(inv.id)).toMatchObject({ open_amount: '0' });
    const cash = await bal('1110');
    await api('post', `ap/payments/${pay.id}/void`, { reason: 'x' }).expect(400);
    const v = (await api('post', `ap/payments/${pay.id}/void`, { reason: 'Check lost in mail', date: '2026-03-20' }).expect(201)).body;
    expect(v.payments[0]).toMatchObject({ status: 'void', void_reason: 'Check lost in mail' });
    expect(await doc(inv.id)).toMatchObject({ open_amount: '300', amount_paid: '0.000000' });
    expect(Number(await bal('1110')) - Number(cash)).toBe(300);
    await api('post', `ap/payments/${pay.id}/void`, { reason: 'again' }).expect(409);
    expect((await api('get', `ap/payment-batches/${bt.id}/positive-pay`).expect(200)).text).toContain(',V');
    // the invoice can be paid again
    const again = await batch({ supplierId: s2 }); expect(again.total).toBe('300.000000');
    await api('delete', `ap/payment-batches/${again.id}`).expect(200);
  });

  it('originates an ACH file from supplier bank details', async () => {
    const i1 = await invoice(s1, '1234.56'), i2 = await invoice(s2, '78.90');
    await invoice(s3, '50.00');
    expect(msg(await api('post', 'ap/payment-batches', { bankAccountId: bank, method: 'ach', payDate: '2026-03-12' }).expect(400))).toMatch(/No bank account.*No Bank Supplier/);
    const bt = await batch({ method: 'ach', documents: [{ documentId: i1.id }, { documentId: i2.id, amount: '40.00' }] });
    expect(bt.total).toBe('1274.560000');
    await api('get', `ap/payment-batches/${bt.id}/ach-file`).expect(409); // not released
    await api('post', `ap/payment-batches/${bt.id}/submit`); await api('post', `ap/payment-batches/${bt.id}/release`).expect(201);
    expect(await doc(i2.id)).toMatchObject({ open_amount: '38.9' });
    const f = await api('get', `ap/payment-batches/${bt.id}/ach-file`).expect(200);
    const lines = f.text.trimEnd().split('\n');
    expect(lines.every((l: string) => l.length === 94)).toBe(true); expect(lines.length).toBe(10);
    expect(lines[0]!.slice(0, 13)).toBe('101 021000021'); expect(lines[2]).toContain('000123456789'); expect(lines[3]).toContain('98765432');
    expect(lines[2]!.slice(29, 39)).toBe('0000123456');
    expect(f.text).toContain('0000004000'); // 40.00 in cents
    await api('post', `ap/payments/${bt.payments[0].id}/void`, { reason: 'recall' }).expect(409); // file already generated
    await api('get', `ap/payment-batches/${bt.id}/checks`).expect(400);
  });

  it('guards the batch lifecycle', async () => {
    const i = await invoice(s1, '20.00');
    const bt = await batch({ supplierId: s1, documents: [{ documentId: i.id }] });
    await api('post', 'ap/payment-batches', { bankAccountId: bank, method: 'check', payDate: '2026-03-10', documents: [{ documentId: i.id, amount: '5' }] }).expect(409); // reserved
    await api('delete', `ap/payment-batches/${bt.id}/payments/${bt.payments[0].id}`).expect(409); // last payment
    await api('post', 'ap/payment-batches', { bankAccountId: bank, method: 'check', payDate: '2026-03-10', documents: [{ documentId: '01a27a38-e8b8-74d1-8b83-8394ae5350b1' }] }).expect(400);
    await api('post', `ap/payment-batches/${bt.id}/submit`);
    const rel = await api('post', `ap/payment-batches/${bt.id}/release`).expect(201);
    expect(rel.body.status).toBe('released');
    await api('delete', `ap/payment-batches/${bt.id}`).expect(409);
  });

  it('reports 1099 and 480.6 information returns with masked tax IDs unless exporting', async () => {
    await api('put', `ap/suppliers/${s1}/profile`, { form1099: '1099-NEC', box1099: '1' }).expect(200);
    await api('put', `ap/suppliers/${s2}/profile`, { form480: '480.6A', concept480: 'Servicios profesionales' }).expect(200);
    const f = (await api('get', 'ap/tax-forms/1099?year=2026').expect(200)).body;
    expect(f).toMatchObject({ threshold: '2000', rows: [{ name: 'Acme Consulting', form: '1099-NEC', taxId: '***-**-6789', missingTaxId: false }] });
    expect(Number(f.rows[0].amountPaid)).toBeGreaterThanOrEqual(2000);
    expect((await api('get', 'ap/tax-forms/1099?year=2026&threshold=100000').expect(200)).body.rows).toEqual([]);
    expect((await api('get', 'ap/tax-forms/1099?year=2025').expect(200)).body.rows).toEqual([]);
    const csv = await api('get', 'ap/tax-forms/1099?year=2026&format=csv').expect(200);
    expect(csv.text).toContain('Acme Consulting,ein,12-3456789,2764.56'); expect(csv.headers['content-disposition']).toContain('1099-2026.csv');
    const pr = (await api('get', 'ap/tax-forms/480?year=2026').expect(200)).body;
    expect(pr.rows).toHaveLength(1); expect(pr.rows[0]).toMatchObject({ name: 'Boricua Servicios', form: '480.6A', concept: 'Servicios profesionales', grossAmount: '2040.00', amountPaid: '1840.00', withheld: '200.00' });
    expect(pr.totalWithheld).toBe('200.00');
    // unprivileged users cannot export full tax IDs
    const h = { Authorization: `Bearer ${admin}` };
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'tf', name: 'tax viewer' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['ap.taxforms.read'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h).send({ email: 'tf@test.local', fullName: 'TF', password: 'User-Password-123' }).expect(201)).body;
    await http().put(`/api/v1/iam/users/${u.id}/roles`).set(h).send({ roleIds: [role] }).expect(200);
    const tok = (await http().post('/api/v1/auth/login').send({ email: 'tf@test.local', password: 'User-Password-123' }).expect(201)).body.accessToken;
    const as = { Authorization: `Bearer ${tok}`, 'X-Company-Id': c1 };
    await http().get('/api/v1/ap/tax-forms/1099?year=2026').set(as).expect(200);
    await http().get('/api/v1/ap/tax-forms/1099?year=2026&format=csv').set(as).expect(403);
    await http().get('/api/v1/ap/tax-forms/480?year=2026&reveal=true').set(as).expect(403);
  });
});
