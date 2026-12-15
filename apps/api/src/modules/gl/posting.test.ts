import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { evaluate, getPath, matches, parseExpr, renderTemplate, validateRule } from './posting-rules';

describe('posting rule language', () => {
  const p = { invoice: { subtotal: '100.00', tax: '11.50', total: 111.5, qty: 3, number: 'INV-1' }, party: { name: 'Acme' } };
  it('evaluates expressions exactly', () => {
    expect(evaluate('invoice.subtotal + invoice.tax', p).toFixed(2)).toBe('111.50');
    expect(evaluate('invoice.total - invoice.tax?', p).toFixed(2)).toBe('100.00');
    expect(evaluate('(invoice.subtotal * 2 + 1) / 4', p).toFixed(4)).toBe('50.2500');
    expect(evaluate('invoice.discount?', p).toFixed()).toBe('0');
    expect(evaluate('-invoice.qty', p).toFixed()).toBe('-3');
    expect(evaluate('0.1 + 0.2', p).toFixed()).toBe('0.3');
  });
  it('rejects bad input safely', () => {
    expect(() => evaluate('invoice.discount', p)).toThrow(/Missing payload field/);
    expect(() => evaluate('party.name', p)).toThrow(/not a number/);
    expect(() => evaluate('1 / 0', p)).toThrow(/Division by zero/);
    for (const bad of ['', '1 +', '(1', '1 2', 'process.exit()', '1; 2', '"x"']) expect(() => parseExpr(bad), bad).toThrow();
    expect(() => evaluate('constructor.name', {})).toThrow(); // no prototype access
  });
  it('resolves paths, conditions and templates', () => {
    expect(getPath(p, 'invoice.number')).toBe('INV-1'); expect(getPath(p, 'invoice.x.y')).toBeUndefined(); expect(getPath(p, '__proto__.polluted')).toBeUndefined();
    expect(matches([{ path: 'invoice.total', op: 'gte', value: 100 }, { path: 'party.name', op: 'eq', value: 'Acme' }], p)).toBe(true);
    expect(matches([{ path: 'invoice.total', op: 'lt', value: 100 }], p)).toBe(false);
    expect(matches([{ path: 'party.name', op: 'in', value: ['Acme', 'X'] }, { path: 'invoice.number', op: 'exists' }], p)).toBe(true);
    expect(matches([{ path: 'invoice.missing', op: 'gt', value: 1 }], p)).toBe(false);
    expect(renderTemplate('Invoice {invoice.number} for {party.name} {nope}', p)).toBe('Invoice INV-1 for Acme');
  });
  it('validates rules statically', () => {
    expect(validateRule([{ side: 'debit', accountId: 'a', amount: 'x' }, { side: 'credit', accountId: 'b', amount: 'x' }], [])).toEqual([]);
    expect(validateRule([{ side: 'debit', accountId: 'a', amount: 'x' }], []).length).toBeGreaterThan(0);
    expect(validateRule([{ side: 'debit', amount: 'x' }, { side: 'credit', accountId: 'b', accountPath: 'c', amount: '1 +' }], []).length).toBe(3);
  });
});

describe('event posting engine API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string;
  const acct: Record<string, string> = {};
  let jan: string;
  const http = () => request(app.getHttpServer());
  const as = (c = c1) => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c });
  const api = (m: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set(as(c)).send(body);
  const ev = (ref: string, extra: object = {}) => ({ eventType: 'ar.invoice', sourceModule: 'ar', sourceRef: ref, date: '2026-01-20', payload: { invoice: { number: ref, subtotal: '100.00', tax: '11.50', total: '111.50' }, party: { name: 'Acme' } }, ...extra });
  async function setup(c: string) {
    await api('post', 'gl/accounts/seed-standard', undefined, c);
    const ids: Record<string, string> = {};
    for (const a of (await api('get', 'gl/accounts', undefined, c).expect(200)).body) ids[a.code] = a.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }, c).expect(201)).body;
    return { ids, jan: fy.periods[0].id as string };
  }
  const ruleBody = (ids: Record<string, string>, extra: object = {}) => ({
    eventType: 'ar.invoice', name: 'AR invoice', description: 'Invoice {invoice.number} - {party.name}',
    lines: [{ side: 'debit', accountId: ids['1200'], amount: 'invoice.total', memo: 'Receivable {invoice.number}' }, { side: 'credit', accountId: ids['4100'], amount: 'invoice.subtotal' }, { side: 'credit', accountId: ids['2300'], amount: 'invoice.tax?' }], ...extra,
  });

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    const s = await setup(c1); Object.assign(acct, s.ids); jan = s.jan;
  });
  afterAll(async () => { await ctx.close(); });

  it('validates rules when saved', async () => {
    await api('post', 'gl/posting-rules', { eventType: 'x.y', name: 'bad', lines: [{ side: 'debit', accountId: acct['1200'], amount: 'a +' }, { side: 'credit', accountId: acct['4100'], amount: 'a' }] }).expect(400);
    await api('post', 'gl/posting-rules', { eventType: 'x.y', name: 'header', lines: [{ side: 'debit', accountId: acct['1000'], amount: 'a' }, { side: 'credit', accountId: acct['4100'], amount: 'a' }] }).expect(400);
    await api('post', 'gl/posting-rules', { eventType: 'x.y', name: 'one-sided', lines: [{ side: 'debit', accountId: acct['1200'], amount: 'a' }, { side: 'debit', accountId: acct['4100'], amount: 'a' }] }).expect(400);
    await api('post', 'gl/posting-rules', { eventType: 'Bad Type', name: 'n', lines: [] }).expect(400);
  });

  it('records a failed event when nothing can post yet, then posts it on retry', async () => {
    const noRule = (await api('post', 'gl/events', ev('INV-0')).expect(201)).body;
    expect(noRule).toMatchObject({ status: 'failed' }); expect(noRule.error).toMatch(/No posting rule exists/);
    const rule = (await api('post', 'gl/posting-rules', ruleBody(acct)).expect(201)).body;
    const closed = (await api('post', 'gl/events', ev('INV-1')).expect(201)).body;
    expect(closed).toMatchObject({ status: 'failed', attempts: 1 }); expect(closed.error).toMatch(/not been opened/);
    expect((await api('get', 'gl/journals').expect(200)).body).toHaveLength(0); // nothing left behind
    await api('post', 'gl/events/' + closed.id + '/retry').expect(201).then((r) => expect(r.body.status).toBe('failed'));
    await api('post', `gl/periods/${jan}/open`).expect(201);
    const retried = (await api('post', `gl/events/${closed.id}/retry`).expect(201)).body;
    expect(retried).toMatchObject({ status: 'posted', rule_id: rule.id, attempts: 3 });
    const j = (await api('get', `gl/journals/${retried.journal_id}`).expect(200)).body;
    expect(j).toMatchObject({ status: 'posted', number: 'JE-2026-000001', source: 'event:ar.invoice', source_ref: 'INV-1', description: 'Invoice INV-1 - Acme', total_debit: '111.500000' });
    expect(j.lines.map((l: { account_code: string; debit: string; credit: string }) => [l.account_code, Number(l.debit), Number(l.credit)])).toEqual([['1200', 111.5, 0], ['4100', 0, 100], ['2300', 0, 11.5]]);
    expect(j.lines[0].description).toBe('Receivable INV-1');
    await api('post', `gl/events/${retried.id}/retry`).expect(409); // only failed events retry
    // The earlier no-rule event can now be retried too.
    expect((await api('post', 'gl/events/retry-failed').expect(201)).body).toEqual({ retried: 1, posted: 1, stillFailing: 0 });
  });

  it('is idempotent: re-sending or racing the same event never duplicates the journal', async () => {
    const first = (await api('post', 'gl/events', ev('INV-2')).expect(201)).body;
    const again = (await api('post', 'gl/events', ev('INV-2')).expect(201)).body;
    expect(first).toMatchObject({ status: 'posted', duplicate: false }); expect(again).toMatchObject({ status: 'posted', duplicate: true, journal_id: first.journal_id });
    await api('post', 'gl/events', ev('INV-2', { payload: { invoice: { subtotal: '1', total: '1' } } })).expect(409);
    const results = await Promise.all(Array.from({ length: 6 }, () => api('post', 'gl/events', ev('INV-3'))));
    expect(new Set(results.map((r) => r.body.journal_id)).size).toBe(1);
    expect(results.filter((r) => r.body.duplicate === false)).toHaveLength(1);
    const journals = (await api('get', 'gl/journals?status=posted').expect(200)).body;
    expect(journals.filter((j: { source_ref: string }) => j.source_ref === 'INV-3')).toHaveLength(1);
    expect(journals.map((j: { number: string }) => j.number).sort()).toEqual(['JE-2026-000001', 'JE-2026-000002', 'JE-2026-000003', 'JE-2026-000004']); // INV-1, INV-0 (retried), INV-2, INV-3: gapless
  });

  it('selects rules by condition and priority, resolves accounts/cost centers/dimensions from the payload', async () => {
    const cc = (await api('post', 'gl/cost-centers', { code: 'OPS', name: 'Ops' }).expect(201)).body;
    const dim = (await api('post', 'gl/dimensions', { code: 'PROJECT', name: 'Project' }).expect(201)).body;
    await api('post', `gl/dimensions/${dim.id}/values`, { code: 'P1', name: 'One' }).expect(201);
    await api('post', 'gl/posting-rules', ruleBody(acct, { name: 'Service invoices', priority: 10, conditions: [{ path: 'invoice.kind', op: 'eq', value: 'service' }],
      lines: [{ side: 'debit', accountId: acct['1200'], amount: 'invoice.total' }, { side: 'credit', accountPath: 'invoice.revenueAccount', amount: 'invoice.total', costCenterPath: 'invoice.costCenter', dimensions: { PROJECT: 'invoice.project' } }] })).expect(201);
    const svc = (await api('post', 'gl/events', ev('INV-4', { payload: { invoice: { kind: 'service', total: '80.00', revenueAccount: '4200', costCenter: 'OPS', project: 'P1' } } })).expect(201)).body;
    expect(svc.status).toBe('posted');
    const j = (await api('get', `gl/journals/${svc.journal_id}`).expect(200)).body;
    expect(j.lines[1]).toMatchObject({ account_code: '4200', cost_center_id: cc.id, dimensions: { PROJECT: 'P1' } });
    const std = (await api('post', 'gl/events', ev('INV-5')).expect(201)).body;
    expect((await api('get', `gl/journals/${std.journal_id}`).expect(200)).body.lines).toHaveLength(3); // standard rule
    const badAcct = (await api('post', 'gl/events', ev('INV-6', { payload: { invoice: { kind: 'service', total: '5', revenueAccount: '9999' } } })).expect(201)).body;
    expect(badAcct).toMatchObject({ status: 'failed' }); expect(badAcct.error).toMatch(/account "9999"/);
  });

  it('refuses unbalanced or negative rule results and previews without writing', async () => {
    await api('post', 'gl/posting-rules', { eventType: 'ap.bill', name: 'Bad balance', lines: [{ side: 'debit', accountId: acct['6100'], amount: 'bill.total' }, { side: 'credit', accountId: acct['2100'], amount: 'bill.total - 1' }] }).expect(201);
    await api('post', 'gl/posting-rules', { eventType: 'ap.neg', name: 'Negative', lines: [{ side: 'debit', accountId: acct['6100'], amount: 'bill.total - 100' }, { side: 'credit', accountId: acct['2100'], amount: 'bill.total' }] }).expect(201);
    const bill = (type: string, ref: string, date = '2026-01-21') => ({ eventType: type, sourceModule: 'ap', sourceRef: ref, date, payload: { bill: { total: '50' } } });
    expect((await api('post', 'gl/events/preview', bill('ap.bill', 'B-1')).expect(400)).body.error.message).toMatch(/does not balance/);
    expect((await api('post', 'gl/events', bill('ap.bill', 'B-1')).expect(201)).body).toMatchObject({ status: 'failed' });
    expect((await api('post', 'gl/events', bill('ap.neg', 'B-2')).expect(201)).body.error).toMatch(/negative/);

    const eventsBefore = (await api('get', 'gl/events').expect(200)).body.length;
    const pv = (await api('post', 'gl/events/preview', ev('INV-PV')).expect(201)).body;
    expect(pv).toMatchObject({ wouldPost: true, balanced: true, errors: [], rule: { name: 'AR invoice' } }); expect(pv.journal.lines).toHaveLength(3);
    const closedPv = (await api('post', 'gl/events/preview', ev('INV-PV', { date: '2026-05-01' })).expect(201)).body;
    expect(closedPv.wouldPost).toBe(false); expect(closedPv.errors[0]).toMatch(/No fiscal period|not been opened/);
    expect((await api('get', 'gl/events').expect(200)).body).toHaveLength(eventsBefore); // preview wrote nothing
    expect((await api('get', 'gl/events?status=failed').expect(200)).body.length).toBeGreaterThan(0);
  });

  it('is reproducible: the same rules and event yield the same journal in another company; companies are isolated', async () => {
    const s2 = await setup(c2);
    await api('post', 'gl/periods/' + s2.jan + '/open', undefined, c2).expect(201);
    await api('post', 'gl/posting-rules', ruleBody(s2.ids), c2).expect(201);
    const a = (await api('post', 'gl/events', ev('INV-X')).expect(201)).body, b = (await api('post', 'gl/events', ev('INV-X'), c2).expect(201)).body;
    expect(b.status).toBe('posted'); expect(b.journal_id).not.toBe(a.journal_id);
    const shape = async (id: string, c: string) => (await api('get', `gl/journals/${id}`, undefined, c).expect(200)).body.lines.map((l: { account_code: string; debit: string; credit: string }) => [l.account_code, l.debit, l.credit]);
    expect(await shape(b.journal_id, c2)).toEqual(await shape(a.journal_id, c1));
    await api('get', `gl/events/${a.id}`, undefined, c2).expect(404);
    await api('get', `gl/journals/${a.journal_id}`, undefined, c2).expect(404);
  });
});
