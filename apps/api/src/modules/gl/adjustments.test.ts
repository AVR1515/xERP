import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { JournalsService } from './journals.service';
import { addDays, dueOccurrences, nextOccurrence } from './recurrence-rules';

describe('recurrence rules', () => {
  it('keeps the anchor day across short months', () => {
    expect(nextOccurrence('2026-01-31', 'monthly', 31)).toBe('2026-02-28');
    expect(nextOccurrence('2026-02-28', 'monthly', 31)).toBe('2026-03-31');
    expect(nextOccurrence('2028-01-31', 'monthly', 31)).toBe('2028-02-29');
    expect(nextOccurrence('2026-11-30', 'quarterly', 30)).toBe('2027-02-28');
    expect(nextOccurrence('2028-02-29', 'yearly', 29)).toBe('2029-02-28');
    expect(nextOccurrence('2026-12-15', 'monthly', 15)).toBe('2027-01-15');
    expect(nextOccurrence('2026-12-28', 'weekly', 28)).toBe('2027-01-04');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
  });
  it('lists due occurrences with end date and cap', () => {
    expect(dueOccurrences('2026-01-31', 'monthly', 31, '2026-04-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    expect(dueOccurrences('2026-01-15', 'monthly', 15, '2026-12-31', '2026-03-20')).toEqual(['2026-01-15', '2026-02-15', '2026-03-15']);
    expect(dueOccurrences('2026-01-15', 'monthly', 15, '2026-01-14')).toEqual([]);
    expect(dueOccurrences('2020-01-01', 'weekly', 1, '2026-01-01', null, 5)).toHaveLength(5);
  });
});

describe('reversals, recurring, adjusting, reclass and revaluation API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, admin: string;
  const acct: Record<string, string> = {};
  let periods: { id: string; number: number }[];
  const http = () => request(app.getHttpServer());
  const as = () => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c1 });
  const api = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) => http()[m](`/api/v1/${path}`).set(as()).send(body);
  const line = (a: string, side: 'debit' | 'credit', amount: string, extra: object = {}) => ({ accountId: acct[a], [side]: amount, ...extra });
  const post = async (lines: object[], extra: object = {}) => {
    const j = (await api('post', 'gl/journals', { entryDate: '2026-01-15', description: 'Entry', lines, ...extra }).expect(201)).body;
    await api('post', `gl/journals/${j.id}/submit`).expect(201);
    return (await api('post', `gl/journals/${j.id}/post`).expect(201)).body;
  };
  const get = async (id: string) => (await api('get', `gl/journals/${id}`).expect(200)).body;
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    periods = (await api('post', 'gl/fiscal-years', { startYear: 2026, adjustmentPeriod: true }).expect(201)).body.periods;
    for (const n of [0, 1, 2]) await api('post', `gl/periods/${periods[n]!.id}/open`).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  it('reverses a posted journal exactly once and links both entries', async () => {
    const orig = await post([line('1110', 'debit', '250.00'), line('4100', 'credit', '250.00')]);
    await api('post', `gl/journals/${orig.id}/reverse`, { date: '2026-01-10' }).expect(400); // before the entry
    await api('post', `gl/periods/${periods[1]!.id}/close`).expect(409); // sanity: January is still open, so February cannot close first
    const rev = (await api('post', `gl/journals/${orig.id}/reverse`, { date: '2026-02-01' }).expect(201)).body;
    expect(rev).toMatchObject({ status: 'posted', kind: 'reversal', reverses_id: orig.id, total_debit: '250.000000' });
    expect(rev.description).toMatch(/^Reversal of JE-2026-000001/);
    expect(rev.lines.map((l: { account_code: string; debit: string; credit: string }) => [l.account_code, Number(l.debit), Number(l.credit)])).toEqual([['1110', 0, 250], ['4100', 250, 0]]);
    expect((await get(orig.id)).reversed_by_id).toBe(rev.id);
    await api('post', `gl/journals/${orig.id}/reverse`, { date: '2026-02-01' }).expect(409);
    await api('post', `gl/journals/${rev.id}/reverse`, { date: '2026-02-02' }).expect(409);
    const draft = (await api('post', 'gl/journals', { entryDate: '2026-01-20', description: 'd', lines: [line('1110', 'debit', '1'), line('4100', 'credit', '1')] }).expect(201)).body;
    await api('post', `gl/journals/${draft.id}/reverse`, { date: '2026-02-01' }).expect(409);
    // A reversal into a period that is not open fails and leaves the original unreversed.
    const o2 = await post([line('1110', 'debit', '5'), line('4100', 'credit', '5')]);
    expect(msg(await api('post', `gl/journals/${o2.id}/reverse`, { date: '2026-04-01' }).expect(400))).toMatch(/not been opened/);
    expect((await get(o2.id)).reversed_by_id).toBeNull();
    expect((await api('get', 'gl/journals').expect(200)).body.filter((j: { source_ref: string }) => j.source_ref === o2.id)).toHaveLength(0);
  });

  it('posts automatic reversals when due and reports the ones that cannot', async () => {
    await api('post', 'gl/journals', { entryDate: '2026-01-31', description: 'bad', autoReverseOn: '2026-01-31', lines: [line('6100', 'debit', '1'), line('2200', 'credit', '1')] }).expect(201)
      .then(async (r) => expect(msg(await api('post', `gl/journals/${r.body.id}/submit`).expect(400))).toMatch(/after the entry date/));
    const accrual = await post([line('6100', 'debit', '900'), line('2200', 'credit', '900')], { entryDate: '2026-01-31', autoReverseOn: '2026-02-01', description: 'Accrued payroll' });
    const stuck = await post([line('6100', 'debit', '10'), line('2200', 'credit', '10')], { entryDate: '2026-01-31', autoReverseOn: '2026-04-01' });
    const svc = app.get(JournalsService);
    expect(await svc.processAutoReversals('2026-01-31', c1)).toEqual({ reversed: 0, failed: [] }); // not yet due
    const r = await svc.processAutoReversals('2026-02-05', c1);
    expect(r.reversed).toBe(1); expect(r.failed).toEqual([]);
    const a = await get(accrual.id);
    expect(a.reversed_by_id).toBeTruthy();
    const rev = await get(a.reversed_by_id);
    expect(rev).toMatchObject({ kind: 'reversal', reverses_id: accrual.id, status: 'posted' });
    expect(new Date(rev.entry_date).toISOString().slice(0, 10)).toBe('2026-02-01');
    expect(await svc.processAutoReversals('2026-02-05', c1)).toEqual({ reversed: 0, failed: [] }); // idempotent
    void stuck;
    const late = await svc.processAutoReversals('2026-04-02', c1); // April is still a future period
    expect(late.reversed).toBe(0); expect(late.failed).toHaveLength(1); expect(late.failed[0]!.error).toMatch(/not been opened/);
    expect((await api('post', 'gl/journals/process-auto-reversals').expect(201)).body).toMatchObject({ reversed: expect.any(Number) });
  });

  it('posts adjusting entries into the year-end adjustment period only', async () => {
    const adj = (await api('post', 'gl/journals', { entryDate: '2026-12-31', kind: 'adjusting', adjustmentPeriod: true, description: 'Audit adjustment', lines: [line('6500', 'debit', '40'), line('1590', 'credit', '40')] }).expect(201)).body;
    expect(msg(await api('post', `gl/journals/${adj.id}/submit`).expect(400))).toMatch(/not been opened/);
    await api('post', `gl/periods/${periods[12]!.id}/open`).expect(201);
    await api('post', `gl/journals/${adj.id}/submit`).expect(201);
    const posted = (await api('post', `gl/journals/${adj.id}/post`).expect(201)).body;
    expect(posted).toMatchObject({ kind: 'adjusting', adjustment_period: true, period_id: periods[12]!.id });
    const regular = await post([line('6500', 'debit', '1'), line('1590', 'credit', '1')], { entryDate: '2026-03-01' });
    expect(regular.period_id).toBe(periods[2]!.id);
  });

  it('reclassifies amounts between accounts as an approvable draft', async () => {
    const r = (await api('post', 'gl/journals/reclass', { date: '2026-02-10', description: 'Move rent to utilities', amount: '100.00', from: { accountId: acct['6200'] }, to: { accountId: acct['6300'] } }).expect(201)).body;
    expect(r).toMatchObject({ status: 'draft', kind: 'reclass' });
    expect(r.lines.map((l: { account_code: string; debit: string; credit: string }) => [l.account_code, Number(l.debit), Number(l.credit)])).toEqual([['6200', 0, 100], ['6300', 100, 0]]);
    const rev = (await api('post', 'gl/journals/reclass', { date: '2026-02-10', description: 'Revenue to service', amount: '30', from: { accountId: acct['4100'] }, to: { accountId: acct['4200'] } }).expect(201)).body;
    expect(rev.lines.map((l: { account_code: string; debit: string; credit: string }) => [l.account_code, Number(l.debit), Number(l.credit)])).toEqual([['4100', 30, 0], ['4200', 0, 30]]);
    await api('post', `gl/journals/${r.id}/submit`).expect(201);
    expect((await api('post', `gl/journals/${r.id}/post`).expect(201)).body.status).toBe('posted');
    await api('post', 'gl/journals/reclass', { date: '2026-02-10', description: 'x', amount: '0', from: { accountId: acct['4100'] }, to: { accountId: acct['4200'] } }).expect(400);
  });

  it('generates recurring entries, catches up, stays idempotent, and surfaces failures', async () => {
    const t = (await api('post', 'gl/recurring', { name: 'Monthly rent', frequency: 'monthly', startDate: '2026-01-31', description: 'Rent', lines: [line('6200', 'debit', '1200'), line('1110', 'credit', '1200')] }).expect(201)).body;
    expect(t).toMatchObject({ anchor_day: 31, active: true, runs_count: 0 });
    await api('post', 'gl/recurring', { name: 'bad', frequency: 'monthly', startDate: '2026-01-31', description: 'x', lines: [line('6200', 'debit', '5'), line('1110', 'credit', '4')] }).expect(400);
    const run1 = (await api('post', 'gl/recurring/run', { asOf: '2026-03-31' }).expect(201)).body;
    expect(run1).toEqual([{ templateId: t.id, generated: ['2026-01-31', '2026-02-28', '2026-03-31'] }]);
    expect((await api('post', 'gl/recurring/run', { asOf: '2026-03-31' }).expect(201)).body).toEqual([]); // nothing due now
    const rows = (await api('get', 'gl/journals?q=Rent').expect(200)).body.filter((j: { source: string }) => j.source === 'recurring');
    expect(rows).toHaveLength(3); expect(rows.every((j: { status: string; kind: string }) => j.status === 'posted' && j.kind === 'recurring')).toBe(true);
    const after = (await api('get', 'gl/recurring').expect(200)).body[0];
    expect(after).toMatchObject({ runs_count: 3, last_error: null }); expect(after.next_run).toBe('2026-04-30T00:00:00.000Z');
    // April is not open: the run records the error, keeps next_run, and succeeds after the period opens.
    const fail = (await api('post', 'gl/recurring/run', { asOf: '2026-04-30' }).expect(201)).body[0];
    expect(fail.generated).toEqual([]); expect(fail.error).toMatch(/not been opened/);
    expect((await api('get', 'gl/recurring').expect(200)).body[0].last_error).toMatch(/not been opened/);
    await api('post', `gl/periods/${periods[3]!.id}/open`).expect(201);
    expect((await api('post', 'gl/recurring/run', { asOf: '2026-04-30' }).expect(201)).body[0].generated).toEqual(['2026-04-30']);

    // Draft mode with automatic reversal date; pause/resume; end date deactivates.
    const d = (await api('post', 'gl/recurring', { name: 'Accrual', frequency: 'monthly', startDate: '2026-02-15', endDate: '2026-02-20', autoPost: false, autoReverse: true, description: 'Accrued utilities', lines: [line('6300', 'debit', '75'), line('2200', 'credit', '75')] }).expect(201)).body;
    await api('post', `gl/recurring/${d.id}/pause`).expect(201);
    expect((await api('post', 'gl/recurring/run', { asOf: '2026-03-01' }).expect(201)).body).toEqual([]);
    await api('post', `gl/recurring/${d.id}/resume`).expect(201);
    expect((await api('post', 'gl/recurring/run', { asOf: '2026-03-01' }).expect(201)).body).toEqual([{ templateId: d.id, generated: ['2026-02-15'] }]);
    const draft = (await api('get', 'gl/journals?status=draft&q=Accrued').expect(200)).body[0];
    expect(draft).toMatchObject({ source: 'recurring', status: 'draft' }); expect(draft.auto_reverse_on).toBe('2026-03-01T00:00:00.000Z');
    await api('patch', `gl/journals/${draft.id}`, { description: 'Accrued utilities (reviewed)', version: draft.version }).expect(200);
    expect((await api('get', 'gl/recurring').expect(200)).body.find((x: { id: string }) => x.id === d.id).active).toBe(false); // finished
    await api('delete', `gl/recurring/${t.id}`).expect(200);
    expect((await api('get', 'gl/recurring').expect(200)).body.map((x: { id: string }) => x.id)).not.toContain(t.id);
  });

  it('revalues foreign-currency balances, auto-reverses, and refuses overlapping runs', async () => {
    await api('patch', `gl/accounts/${acct['1200']}`, { isFxRevalue: true, version: (await api('get', `gl/accounts/${acct['1200']}`).expect(200)).body.version }).expect(200);
    const gl = (await api('post', 'gl/accounts', { code: '4950', name: 'Unrealised FX gain/loss', type: 'revenue' }).expect(201)).body.id;
    await api('put', 'locale/rates', { from: 'EUR', to: 'USD', date: '2026-01-01', rate: '1.10' }).expect(200);
    await post([line('1200', 'debit', '1000.00'), line('4100', 'credit', '1000.00')], { currency: 'EUR', entryDate: '2026-01-15' });
    const base = { asOf: '2026-01-31', gainLossAccountId: gl };
    expect((await api('post', 'gl/revaluation', base).expect(201)).body).toMatchObject({ lines: [], journal: null, netUnrealised: '0.00' }); // rate unchanged
    await api('put', 'locale/rates', { from: 'EUR', to: 'USD', date: '2026-01-31', rate: '1.15' }).expect(200);
    const dry = (await api('post', 'gl/revaluation', { ...base, dryRun: true }).expect(201)).body;
    expect(dry.lines).toEqual([{ accountId: acct['1200'], accountCode: '1200', currency: 'EUR', foreignBalance: '1000', carryingBase: '1100.00', rate: '1.15', revaluedBase: '1150.00', adjustment: '50.00' }]);
    expect(dry.journal).toBeNull();
    const done = (await api('post', 'gl/revaluation', base).expect(201)).body;
    const j = await get(done.journal.id);
    expect(j).toMatchObject({ kind: 'revaluation', status: 'posted', currency: 'USD', total_debit: '50.000000' });
    expect(j.lines.map((l: { account_code: string; debit: string; credit: string }) => [l.account_code, Number(l.debit), Number(l.credit)])).toEqual([['1200', 50, 0], ['4950', 0, 50]]);
    expect(j.auto_reverse_on).toBe('2026-02-01T00:00:00.000Z');
    expect((await api('post', 'gl/revaluation', base).expect(201)).body.journal.id).toBe(done.journal.id); // same run is idempotent
    expect(msg(await api('post', 'gl/revaluation', { ...base, asOf: '2026-02-28' }).expect(409))).toMatch(/Reverse the previous revaluation/);
    expect((await app.get(JournalsService).processAutoReversals('2026-02-02', c1)).failed).toEqual([]);
    expect((await get(done.journal.id)).reversed_by_id).toBeTruthy();
    // After the reversal, a new run starts from the transaction-date balance again.
    await api('put', 'locale/rates', { from: 'EUR', to: 'USD', date: '2026-02-28', rate: '1.05' }).expect(200);
    const feb = (await api('post', 'gl/revaluation', { ...base, asOf: '2026-02-28' }).expect(201)).body;
    expect(feb.lines[0]).toMatchObject({ carryingBase: '1100.00', revaluedBase: '1050.00', adjustment: '-50.00' });
    expect((await get(feb.journal.id)).lines.map((l: { account_code: string; debit: string; credit: string }) => [l.account_code, Number(l.debit), Number(l.credit)])).toEqual([['1200', 0, 50], ['4950', 50, 0]]);
    await api('post', 'gl/revaluation', { ...base, gainLossAccountId: acct['1000'] }).expect(400); // header account
  });

  it('reports missing exchange rates instead of guessing', async () => {
    await post([line('1200', 'debit', '10'), line('4100', 'credit', '10')], { currency: 'GBP', exchangeRate: '1.30', entryDate: '2026-03-02' });
    const gl = (await api('get', 'gl/accounts').expect(200)).body.find((a: { code: string }) => a.code === '4950').id;
    await app.get(JournalsService).processAutoReversals('2026-03-02', c1); // the February revaluation reverses first
    expect(msg(await api('post', 'gl/revaluation', { asOf: '2026-03-31', gainLossAccountId: gl }).expect(400))).toMatch(/GBP->USD/);
  });
});
