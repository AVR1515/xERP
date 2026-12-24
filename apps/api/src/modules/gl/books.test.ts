import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';

describe('Parallel books and close checklist', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, co: string, fiscal: string, primary: string;
  const acct: Record<string, string> = {}; let periods: { id: string; number: number; name: string }[] = [];
  const http = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) => http()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': co }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join(' ');
  const post = async (date: string, lines: [string, string, string][], bookId?: string, descr = 'Seed') => {
    const j = (await api('post', 'gl/journals', { entryDate: date, description: descr, bookId, lines: lines.map(([c, d, cr]) => ({ accountId: acct[c], ...(d !== '0' ? { debit: d } : { credit: cr }) })) }).expect(201)).body;
    await api('post', `gl/journals/${j.id}/submit`).expect(201); await api('post', `gl/journals/${j.id}/post`).expect(201); return j.id as string;
  };
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app; admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    co = (await http().post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'PB', name: 'Books Co' }).expect(201)).body.id;
    await api('post', 'gl/accounts/seed-standard'); for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    periods = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body.periods; for (const p of periods.slice(0, 3)) await api('post', `gl/periods/${p.id}/open`).expect(201);
    const books = (await api('get', 'gl/books').expect(200)).body; primary = books.find((b: { is_primary: boolean }) => b.is_primary).id;
    fiscal = (await api('post', 'gl/books', { code: 'TAX', name: 'Tax basis', kind: 'fiscal', currency: 'USD' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('synchronises the primary book into a parallel book, idempotently', async () => {
    await post('2026-01-05', [['1110', '50000', '0'], ['3300', '0', '50000']]); await post('2026-01-20', [['1500', '12000', '0'], ['1110', '0', '12000']]); await post('2026-02-10', [['6100', '800', '0'], ['1110', '0', '800']]);
    const st = (await api('get', 'gl/books-status?through=2026-12-31').expect(200)).body; expect(st.find((b: { code: string }) => b.code === 'TAX').unsynced).toBe(3);
    await api('post', `gl/books/${primary}/sync`, {}).expect(400);
    const s = (await api('post', `gl/books/${fiscal}/sync`, { through: '2026-12-31' }).expect(201)).body; expect(s).toMatchObject({ candidates: 3, copied: 3, remaining: 0 }); expect(s.failed).toEqual([]);
    expect((await api('post', `gl/books/${fiscal}/sync`, { through: '2026-12-31' }).expect(201)).body).toMatchObject({ candidates: 0, copied: 0 });
    const c = (await api('get', `gl/reports/book-comparison?bookId=${fiscal}&asOf=2026-12-31`).expect(200)).body; expect(c).toMatchObject({ inSync: true, differences: 0, primary: 'GAAP', book: 'TAX' }); expect(c.rows.find((r: { code: string }) => r.code === '1110')).toMatchObject({ primary: '37200.00', book: '37200.00' });
  });
  it('shows book-specific adjustments as reconciling differences', async () => {
    await post('2026-02-28', [['6900', '3000', '0'], ['1590', '0', '3000']], fiscal, 'Tax depreciation (accelerated)');
    const c = (await api('get', `gl/reports/book-comparison?bookId=${fiscal}&asOf=2026-12-31&onlyDifferences=true`).expect(200)).body;
    expect(c).toMatchObject({ inSync: false, differences: 2 }); expect(c.rows.map((r: { code: string; difference: string }) => [r.code, r.difference])).toEqual([['1590', '-3000.00'], ['6900', '3000.00']]);
    expect(c.impact).toEqual({ assets: '-3000.00', liabilities: '0.00', equity: '0.00', netIncome: '-3000.00' });
    await api('get', `gl/reports/book-comparison?bookId=${primary}&asOf=2026-12-31`).expect(400);
    const p = (await api('get', `gl/reports/trial-balance?from=2026-01-01&to=2026-12-31&bookId=${fiscal}`).expect(200)).body; expect(JSON.stringify(p)).toContain('3000');
    await post('2026-02-15', [['1110', '700', '0'], ['4100', '0', '700']]); expect((await api('post', `gl/books/${fiscal}/sync`, { through: '2026-12-31' }).expect(201)).body.copied).toBe(1);
  });
  it('runs the close checklist: blockers, sign-offs and a guarded close', async () => {
    const jan = periods[0]!.id; const feb = periods[1]!.id;
    expect((await api('get', `gl/close/${jan}`).expect(200)).body).toMatchObject({ initialized: false, ready: false });
    const g = (await api('post', `gl/close/${jan}/init`).expect(201)).body; expect(g.tasks).toHaveLength(7); await api('post', `gl/close/${jan}/init`).expect(409);
    const manual = g.tasks.filter((t: { auto: boolean }) => !t.auto); expect(g.tasks.filter((t: { auto: boolean }) => t.auto)).toHaveLength(3); expect(g.tasks.filter((t: { auto: boolean; done: boolean }) => t.auto && !t.done)).toHaveLength(0);
    await api('post', `gl/close/${jan}/tasks/${g.tasks[0].id}/complete`, {}).expect(409); // automatic
    expect(msg(await api('post', `gl/close/${jan}/close`).expect(409))).toMatch(/Bank reconciliations reviewed: pending sign-off/);
    expect(msg(await api('post', `gl/periods/${jan}/close`).expect(409))).toMatch(/close checklist is incomplete/);
    let last = g; for (const t of manual) last = (await api('post', `gl/close/${jan}/tasks/${t.id}/complete`, { note: 'ok' }).expect(201)).body; expect(last.ready).toBe(true);
    const re = (await api('post', `gl/close/${jan}/tasks/${manual[0].id}/reopen`).expect(201)).body; expect(re.ready).toBe(false); await api('post', `gl/close/${jan}/tasks/${manual[0].id}/complete`, {}).expect(201);
    // an unposted journal and an unsynchronised primary journal block the February close
    await api('post', `gl/close/${feb}/init`).expect(201); const draft = (await api('post', 'gl/journals', { entryDate: '2026-02-20', description: 'Draft', lines: [{ accountId: acct['1110'], debit: '5' }, { accountId: acct['4100'], credit: '5' }] }).expect(201)).body;
    const b1 = (await api('get', `gl/close/${feb}`).expect(200)).body; expect(b1.tasks.find((t: { check_code: string }) => t.check_code === 'journals_posted')).toMatchObject({ done: false, detail: '1 unposted journal(s)' });
    await api('post', `gl/journals/${draft.id}/submit`).expect(201); await api('post', `gl/journals/${draft.id}/post`).expect(201); const b2 = (await api('get', `gl/close/${feb}`).expect(200)).body; expect(b2.tasks.find((t: { check_code: string }) => t.check_code === 'books_synced').detail).toMatch(/TAX: 1/);
    const done = (await api('post', `gl/close/${jan}/close`).expect(201)).body; expect(done.period.status).toBe('closed');
    await api('post', `gl/close/${jan}/tasks/${manual[0].id}/reopen`).expect(409);
  });
});
