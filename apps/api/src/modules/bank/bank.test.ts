import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { pickAuto, reconcile, ruleMatches, scoreCandidates } from './match-rules';
import { fingerprint, parseBai2, parseCsv, parseOfx, parseStatement } from './statement-parsers';

export const OFX = `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD
<BANKACCTFROM><BANKID>021000021<ACCTID>000123456789<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20260301<DTEND>20260331
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260305120000<TRNAMT>1500.00<FITID>T1<NAME>ACH DEPOSIT CARIBE RETAIL<MEMO>INV 1001</STMTTRN>
<STMTTRN><TRNTYPE>CHECK<DTPOSTED>20260310<TRNAMT>-250.00<FITID>T2<CHECKNUM>1001<NAME>CHECK 1001</STMTTRN>
<STMTTRN><TRNTYPE>FEE<DTPOSTED>20260331<TRNAMT>-15.00<FITID>T3<NAME>MONTHLY SERVICE FEE &amp; MAINT</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>1235.00<DTASOF>20260331</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

describe('statement parsers', () => {
  it('parses OFX (SGML) with balances, check numbers and entities', () => {
    const p = parseOfx(OFX);
    expect(p).toMatchObject({ currency: 'USD', accountHint: '000123456789', periodStart: '2026-03-01', periodEnd: '2026-03-31', closingBalance: '1235' });
    expect(p.lines).toHaveLength(3);
    expect(p.lines[0]).toMatchObject({ date: '2026-03-05', amount: '1500', fitid: 'T1', description: 'ACH DEPOSIT CARIBE RETAIL - INV 1001' });
    expect(p.lines[1]).toMatchObject({ amount: '-250', reference: '1001' });
    expect(p.lines[2]!.description).toBe('MONTHLY SERVICE FEE & MAINT');
    expect(() => parseOfx('hello')).toThrow(/Not an OFX/);
    expect(() => parseOfx('<OFX><STMTTRN><DTPOSTED>20260101</STMTTRN></OFX>')).toThrow(/TRNAMT/);
  });
  it('parses CSV with an amount column, quoted fields and US dates', () => {
    const p = parseCsv('Date,Description,Amount,Balance\n03/05/2026,"ACH, CARIBE",1500.00,"1,500.00"\n3/10/2026,CHECK 1001,(250.00),1250.00\n');
    expect(p.lines.map((l) => [l.date, l.description, l.amount])).toEqual([['2026-03-05', 'ACH, CARIBE', '1500'], ['2026-03-10', 'CHECK 1001', '-250']]);
    expect(p).toMatchObject({ closingBalance: '1250', periodStart: '2026-03-05', periodEnd: '2026-03-10' });
  });
  it('parses CSV with debit/credit columns, semicolons, dmy dates and a custom mapping', () => {
    const p = parseCsv('Fecha;Descripción;Débito;Crédito\n05/03/2026;Depósito;;100,50\n'.replace('100,50', '100.50'), { dateFormat: 'dmy' });
    expect(p.lines[0]).toMatchObject({ date: '2026-03-05', amount: '100.5' });
    const q = parseCsv('d,what,out,in\n2026-03-01,Rent,800,\n2026-03-02,Sale,,50\n', { dateColumn: 'd', descriptionColumn: 'what', debitColumn: 'out', creditColumn: 'in' });
    expect(q.lines.map((l) => l.amount)).toEqual(['-800', '50']);
    expect(parseCsv('Date,Amount,Description\n2026-03-01,10,x\n', { invertSign: true }).lines[0]!.amount).toBe('-10');
    expect(() => parseCsv('Date,Amount\nnot-a-date,5\n')).toThrow(/unrecognised date/);
    expect(() => parseCsv('Date,Amount\n2026-03-01,abc\n')).toThrow(/valid amount/);
    expect(() => parseCsv('Foo,Bar\n1,2\n')).toThrow(/No date column/);
    expect(() => parseCsv('Date,Foo\n2026-02-30,2\n')).toThrow(/No amount column/);
    expect(() => parseCsv('Date,Amount\n2026-02-30,2\n')).toThrow(/not a valid date/);
  });
  it('parses BAI2 with credit/debit type codes, continuation records and balances', () => {
    const bai = ['01,SENDER,RECEIVER,260331,1200,1,80,1,2/', '02,RECEIVER,SENDER,1,260331,1200,USD,2/', '03,000123456789,USD,010,100000,,,015,123500,,/', '16,195,150000,,BR1,CHK55,ACH DEPOSIT CARIBE/', '16,475,25000,,BR2,1001,CHECK 1001/', '16,108,5000,,BR3,,INTEREST', '88,PAID/', '49,0,5/', '98,0,1,5/', '99,0,1,7/'].join('\n');
    const p = parseBai2(bai);
    expect(p).toMatchObject({ currency: 'USD', accountHint: '000123456789', openingBalance: '1000', closingBalance: '1235', periodEnd: '2026-03-31', warnings: [] });
    expect(p.lines.map((l) => [l.amount, l.description, l.reference, l.type])).toEqual([['1500', 'ACH DEPOSIT CARIBE', 'CHK55', '195'], ['-250', 'CHECK 1001', '1001', '475'], ['50', 'INTEREST,PAID', 'BR3', '108']]);
    expect(() => parseBai2('hello')).toThrow(/Not a BAI2/);
  });
  it('dispatches by format and fingerprints lines stably', () => {
    expect(() => parseStatement('ofx', '   ')).toThrow(/empty/);
    const l = { date: '2026-03-01', description: 'X', reference: null, amount: '5.00', fitid: null, type: null };
    expect(fingerprint(l, 0)).toBe(fingerprint({ ...l, amount: '5' }, 0));
    expect(fingerprint(l, 0)).not.toBe(fingerprint(l, 1));
    expect(fingerprint({ ...l, fitid: 'A1' }, 3)).toBe('fitid:A1');
  });
});

describe('matching rules', () => {
  const c = (id: string, date: string, amount: string, description = '') => ({ id, journalId: id, journalNumber: null, date, description, amount, source: 'x' });
  it('scores by amount, date proximity and reference', () => {
    const line = { date: '2026-03-10', amount: '-250.00', description: 'CHECK 1001', reference: '1001' };
    const s = scoreCandidates(line, [c('a', '2026-03-08', '-250', 'Payment PAY-1 check 1001'), c('b', '2026-03-09', '-250', 'other'), c('c', '2026-03-10', '-251'), c('d', '2026-02-01', '-250')], 7);
    expect(s.map((x) => x.id)).toEqual(['a', 'b']); expect(s[0]!.reasons).toContain('reference');
    expect(pickAuto(s)?.id).toBe('a'); expect(pickAuto([s[1]!])?.id).toBe('b'); expect(pickAuto(scoreCandidates({ ...line, reference: null }, [c('a', '2026-03-08', '-250'), c('b', '2026-03-09', '-250')], 7))).toBeNull();
  });
  it('applies rule conditions', () => {
    const r = { matchText: 'service fee', direction: 'debit' as const, amountMin: null, amountMax: '50' };
    expect(ruleMatches(r, { description: 'MONTHLY SERVICE FEE', amount: '-15' })).toBe(true);
    expect(ruleMatches(r, { description: 'MONTHLY SERVICE FEE', amount: '15' })).toBe(false);
    expect(ruleMatches(r, { description: 'MONTHLY SERVICE FEE', amount: '-75' })).toBe(false);
    expect(ruleMatches(r, { description: 'rent', amount: '-5' })).toBe(false);
  });
  it('reconciles adjusted bank and book balances', () => {
    const r = reconcile('1235', '1500', ['300', '-100'], ['-15']);
    expect(r).toMatchObject({ depositsInTransit: '300', outstandingChecks: '100', unrecorded: '-15', adjustedBank: '1435', adjustedBook: '1485', difference: '-50' });
    expect(reconcile('1000', '985', [], ['15']).difference).toBe('0');
  });
});

describe('bank API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, bank: string;
  const acct: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  let stmt: { id: string }; let lines: { id: string; amount: string; description: string; status: string }[];

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body;
    for (const p of fy.periods) await api('post', `gl/periods/${p.id}/open`).expect(201);
    await api('put', 'ar/settings', { controlAccountId: acct['1200'] }).expect(200);
    bank = (await api('post', 'ap/bank-accounts', { code: 'OP', name: 'Operating', bankName: 'Chase', glAccountId: acct['1110'], accountNumber: '000123456789' }).expect(201)).body.id;
    // book: a deposit that clears, a cheque that clears, a deposit in transit and an outstanding cheque
    const je = async (date: string, desc: string, debit: string, credit: string, amount: string) => { const j = (await api('post', 'gl/journals', { entryDate: date, description: desc, lines: [{ accountId: debit, debit: amount }, { accountId: credit, credit: amount }] }).expect(201)).body; await api('post', `gl/journals/${j.id}/submit`); await api('post', `gl/journals/${j.id}/post`).expect(201); return j; };
    await je('2026-03-05', 'Deposit INV 1001 Caribe', acct['1110']!, acct['4100']!, '1500');
    await je('2026-03-10', 'Rent check 1001', acct['6200']!, acct['1110']!, '250');
    await je('2026-03-30', 'Deposit in transit', acct['1110']!, acct['4100']!, '300');
    await je('2026-03-29', 'Utilities check 1002', acct['6300']!, acct['1110']!, '100');
  });
  afterAll(async () => { await ctx.close(); });

  it('imports an OFX statement, rejects duplicates and mismatched accounts', async () => {
    expect(msg(await api('post', `bank/accounts/${bank}/statements`, { format: 'ofx', content: 'garbage' }).expect(400))).toMatch(/Not an OFX/);
    expect(msg(await api('post', `bank/accounts/${bank}/statements`, { format: 'ofx', content: OFX.replace('000123456789', '999999999999') }).expect(400))).toMatch(/does not match/);
    expect(msg(await api('post', `bank/accounts/${bank}/statements`, { format: 'ofx', content: OFX.replace('<CURDEF>USD', '<CURDEF>EUR') }).expect(400))).toMatch(/in EUR/);
    const r = (await api('post', `bank/accounts/${bank}/statements`, { format: 'ofx', content: OFX, fileName: 'march.ofx' }).expect(201)).body;
    stmt = r;
    expect(r).toMatchObject({ imported: 3, skipped: 0, status: 'open', periodEnd: '2026-03-31', closingBalance: '1235', unmatched: 3, accountCode: 'OP' });
    expect(msg(await api('post', `bank/accounts/${bank}/statements`, { format: 'ofx', content: OFX }).expect(409))).toMatch(/already been imported/);
    lines = (await api('get', `bank/statements/${stmt.id}/lines`).expect(200)).body;
    expect(lines.map((l) => l.amount)).toEqual(['1500', '-250', '-15']);
    // an overlapping statement only brings the new lines
    const ofx2 = OFX.replace('</BANKTRANLIST>', '<STMTTRN><TRNTYPE>INT<DTPOSTED>20260331<TRNAMT>2.00<FITID>T4<NAME>INTEREST</STMTTRN></BANKTRANLIST>');
    const r2 = (await api('post', `bank/accounts/${bank}/statements`, { format: 'ofx', content: ofx2 }).expect(201)).body;
    expect(r2).toMatchObject({ imported: 1, skipped: 3 });
    await api('post', `bank/lines/${(await api('get', `bank/statements/${r2.id}/lines`).expect(200)).body[0].id}/ignore`).expect(201);
  });

  it('suggests candidates and matches manually, validating totals and ownership', async () => {
    const dep = lines[0]!;
    const cand = (await api('get', `bank/lines/${dep.id}/candidates`).expect(200)).body;
    expect(cand.suggestions).toHaveLength(1); expect(cand.suggestions[0]).toMatchObject({ amount: '1500', reasons: expect.arrayContaining(['amount', 'same date']) });
    const unmatched = (await api('get', `bank/accounts/${bank}/unmatched-gl`).expect(200)).body;
    expect(unmatched.map((u: { amount: string }) => u.amount)).toEqual(['1500', '-250', '-100', '300']);
    const opening = unmatched.find((u: { amount: string }) => u.amount === '300');
    expect(msg(await api('post', `bank/lines/${dep.id}/match`, { journalLineIds: [opening.id] }).expect(400))).toMatch(/total 300\.00 but the bank line is 1500\.00/);
    const ok = (await api('post', `bank/lines/${dep.id}/match`, { journalLineIds: [cand.suggestions[0].id] }).expect(201)).body;
    expect(ok).toMatchObject({ status: 'matched', matches: [expect.objectContaining({ method: 'manual' })] });
    await api('post', `bank/lines/${dep.id}/match`, { journalLineIds: [cand.suggestions[0].id] }).expect(409);
    expect((await api('delete', `bank/lines/${dep.id}/match`).expect(200)).body.status).toBe('unmatched');
    await api('post', `bank/lines/${dep.id}/match`, { journalLineIds: [cand.suggestions[0].id] }).expect(201);
    await api('get', `bank/lines/${dep.id}/candidates`, undefined, c2).expect(404);
  });

  it('auto-matches unambiguous lines and books bank-only items through rules', async () => {
    expect(msg(await api('post', 'bank/rules', { name: 'Nothing', accountId: acct['6900'] }).expect(400))).toMatch(/text to look for/);
    await api('post', 'bank/rules', { name: 'Bank fees', matchText: 'service fee', direction: 'debit', amountMax: '100', accountId: acct['6900'], memo: 'Bank service fee' }).expect(201);
    await api('post', 'bank/rules', { name: 'Bad account', matchText: 'x', accountId: acct['6000'] }).expect(400);
    const dry = (await api('post', `bank/accounts/${bank}/auto-match`, { statementId: stmt.id, dryRun: true }).expect(201)).body;
    expect(dry).toMatchObject({ dryRun: true, matched: 1, byRule: 1, remaining: 0 });
    expect((await api('get', `bank/statements/${stmt.id}/lines?status=unmatched`).expect(200)).body).toHaveLength(2); // dry run changed nothing
    const run = (await api('post', `bank/accounts/${bank}/auto-match`, { statementId: stmt.id }).expect(201)).body;
    expect(run).toMatchObject({ matched: 1, byRule: 1 });
    const after = (await api('get', `bank/statements/${stmt.id}/lines`).expect(200)).body;
    expect(after.map((l: { status: string }) => l.status)).toEqual(['matched', 'matched', 'matched']);
    expect(after[2].matches[0]).toMatchObject({ method: 'rule', description: 'Bank service fee' });
  });

  it('reconciles: outstanding items, balance check, finalize and lock', async () => {
    const r = (await api('get', `bank/statements/${stmt.id}/reconciliation`).expect(200)).body;
    expect(r).toMatchObject({ statementClosing: '1235', glBalance: '1435', depositsInTransit: '300', outstandingChecks: '100', unrecorded: '0', adjustedBank: '1435', adjustedBook: '1435', difference: '0', balanced: true, canFinalize: true });
    expect(r.outstanding.map((o: { amount: string }) => o.amount)).toEqual(['-100', '300']);
    await api('put', `bank/statements/${stmt.id}/balances`, { closingBalance: '1200' }).expect(200);
    expect(msg(await api('post', `bank/statements/${stmt.id}/finalize`).expect(409))).toMatch(/out of balance by -35/);
    await api('put', `bank/statements/${stmt.id}/balances`, { closingBalance: '1235' }).expect(200);
    const done = (await api('post', `bank/statements/${stmt.id}/finalize`).expect(201)).body;
    expect(done.statement.status).toBe('reconciled');
    expect(msg(await api('post', `bank/statements/${stmt.id}/finalize`).expect(409))).toMatch(/already reconciled/);
    await api('delete', `bank/lines/${lines[0]!.id}/match`).expect(409);
    await api('put', `bank/statements/${stmt.id}/balances`, { closingBalance: '1' }).expect(409);
    const list = (await api('get', `bank/accounts`).expect(200)).body;
    expect(list[0]).toMatchObject({ code: 'OP', glBalance: '1435', unmatchedGl: 2, lastStatement: expect.objectContaining({ status: 'open' }) });
  });

  it('books a bank-only transaction manually and keeps rules/accounts per company', async () => {
    const sts = (await api('get', `bank/statements?bankAccountId=${bank}`).expect(200)).body;
    const second = sts.find((x: { id: string }) => x.id !== stmt.id);
    const ln = (await api('get', `bank/statements/${second.id}/lines`).expect(200)).body[0];
    expect(ln).toMatchObject({ status: 'ignored', amount: '2' });
    await api('post', `bank/lines/${ln.id}/adjust`, { accountId: acct['4200'] }).expect(409); // ignored lines are not booked
    await api('post', `bank/lines/${ln.id}/unignore`).expect(201);
    await api('post', `bank/lines/${ln.id}/adjust`, { accountId: acct['1110'] }).expect(400);
    const adj = (await api('post', `bank/lines/${ln.id}/adjust`, { accountId: acct['4200'], memo: 'Bank interest' }).expect(201)).body;
    expect(adj).toMatchObject({ status: 'matched', journalId: expect.any(String), matches: [expect.objectContaining({ method: 'adjustment', description: 'Bank interest' })] });
    const bal = (await api('get', `gl/reports/ledger?accountId=${acct['1110']}&from=2026-01-01&to=2026-12-31`).expect(200)).body.closingBalance;
    expect(bal).toBe('1437.00');
    expect((await api('get', 'bank/rules', undefined, c2).expect(200)).body).toEqual([]);
    expect((await api('get', 'bank/accounts', undefined, c2).expect(200)).body).toEqual([]);
    const rules = (await api('get', 'bank/rules').expect(200)).body; expect(rules).toHaveLength(1);
    await api('put', `bank/rules/${rules[0].id}`, { ...rules[0], id: undefined, active: false }).expect(200);
    await api('delete', `bank/rules/${rules[0].id}`).expect(200); await api('delete', `bank/rules/${rules[0].id}`).expect(404);
  });
});
