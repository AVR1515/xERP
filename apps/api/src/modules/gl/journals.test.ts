import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PG_POOL } from '../../db/db.module';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { lineShapeErrors, toBase } from './journal-rules';

describe('journal rules', () => {
  it('validates line shape and currency decimals', () => {
    expect(lineShapeErrors([{ accountId: 'a', debit: '10.00' }, { accountId: 'b', credit: '10' }], 2)).toEqual([]);
    expect(lineShapeErrors([{ accountId: 'a' }], 2)[0]).toMatch(/Line 1/);
    expect(lineShapeErrors([{ accountId: 'a', debit: '1', credit: '1' }], 2)).toHaveLength(1);
    expect(lineShapeErrors([{ accountId: 'a', debit: '1.5' }], 0)[0]).toMatch(/at most 0 decimals/);
  });
  it('converts to base with exact half-even rounding and balances', () => {
    const r = toBase([{ accountId: 'a', debit: '100.00' }, { accountId: 'b', credit: '100.00' }], '1.0850', 2, 2);
    expect(r).toMatchObject({ totalDebit: '108.50', totalCredit: '108.50', balanced: true, transactionBalanced: true });
    // Three-way split: 33.33 + 33.33 + 33.34 each rounds differently than the single 100.00 line; the difference is absorbed.
    const s = toBase([{ accountId: 'a', debit: '33.33' }, { accountId: 'b', debit: '33.33' }, { accountId: 'c', debit: '33.34' }, { accountId: 'd', credit: '100.00' }], '0.8333', 2, 2);
    expect(s.transactionBalanced).toBe(true); expect(s.balanced).toBe(true); expect(s.totalDebit).toBe(s.totalCredit);
    expect(toBase([{ accountId: 'a', debit: '10' }, { accountId: 'b', credit: '9' }], '1', 2, 2)).toMatchObject({ balanced: false, transactionBalanced: false });
  });
});

describe('manual journals API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, maker: string, adminId: string;
  const acct: Record<string, string> = {};
  let periods: { id: string; number: number }[];
  const http = () => request(app.getHttpServer());
  const as = (who = admin, c = c1) => ({ Authorization: `Bearer ${who}`, 'X-Company-Id': c });
  const api = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, who = admin, c = c1) => http()[m](`/api/v1/${path}`).set(as(who, c)).send(body);
  const line = (a: string, side: 'debit' | 'credit', amount: string, extra: object = {}) => ({ accountId: acct[a], [side]: amount, ...extra });
  const draft = async (lines: object[], extra: object = {}, who = maker) => (await api('post', 'gl/journals', { entryDate: '2026-01-15', description: 'Test entry', lines, ...extra }, who).expect(201)).body;

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    adminId = (await http().get('/api/v1/auth/me').set(h).expect(200)).body.id;
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'maker', name: 'maker' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['gl.journals.read', 'gl.journals.create', 'workflow.requests.submit', 'workflow.requests.read'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h).send({ email: 'maker@test.local', fullName: 'Maker', password: 'User-Password-123' }).expect(201)).body;
    await http().put(`/api/v1/iam/users/${u.id}/roles`).set(h).send({ roleIds: [role] }).expect(200);
    maker = (await http().post('/api/v1/auth/login').send({ email: 'maker@test.local', password: 'User-Password-123' }).expect(201)).body.accessToken;
    await api('post', 'gl/accounts/seed-standard');
    for (const a of (await api('get', 'gl/accounts').expect(200)).body) acct[a.code] = a.id;
    const fy = (await api('post', 'gl/fiscal-years', { startYear: 2026 }).expect(201)).body;
    periods = fy.periods;
    await api('post', `gl/periods/${periods[0]!.id}/open`).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  it('validates a draft, posts it with a gapless number and makes it immutable', async () => {
    const j = await draft([line('1110', 'debit', '250.00'), line('4100', 'credit', '250.00')]);
    expect(j).toMatchObject({ status: 'draft', number: null, total_debit: '250.000000', total_credit: '250.000000' });
    await api('post', `gl/journals/${j.id}/post`, undefined, maker).expect(403); // maker cannot post
    await api('post', `gl/journals/${j.id}/post`, undefined, admin).expect(409); // not approved
    const unbalanced = await draft([line('1110', 'debit', '10.00'), line('4100', 'credit', '9.00')]);
    expect((await api('get', `gl/journals/${unbalanced.id}/check`).expect(200)).body.errors[0]).toMatch(/must be equal/);
    await api('post', `gl/journals/${unbalanced.id}/submit`, undefined, maker).expect(400);
    await api('delete', `gl/journals/${unbalanced.id}`, undefined, maker).expect(200);
    await api('get', `gl/journals/${unbalanced.id}`).expect(404);

    const sub = (await api('post', `gl/journals/${j.id}/submit`, undefined, maker).expect(201)).body;
    expect(sub.status).toBe('approved'); // no approval policy configured
    await api('patch', `gl/journals/${j.id}`, { description: 'x', version: sub.version }, maker).expect(409);
    const posted = (await api('post', `gl/journals/${j.id}/post`, undefined, admin).expect(201)).body;
    expect(posted).toMatchObject({ status: 'posted', number: 'JE-2026-000001', posted_by: adminId });
    expect(posted.period_id).toBe(periods[0]!.id);
    const second = await draft([line('1110', 'debit', '5'), line('4100', 'credit', '5')]);
    await api('post', `gl/journals/${second.id}/submit`, undefined, maker).expect(201);
    expect((await api('post', `gl/journals/${second.id}/post`).expect(201)).body.number).toBe('JE-2026-000002');
    await api('post', `gl/journals/${j.id}/post`).expect(409);
    await api('delete', `gl/journals/${j.id}`, undefined, maker).expect(409);

    // The database itself refuses to alter a posted journal.
    const pool = app.get<Pool>(PG_POOL);
    await expect(pool.query(`UPDATE gl_journals SET description = 'hacked' WHERE id = $1`, [j.id])).rejects.toThrow(/immutable/);
    await expect(pool.query(`UPDATE gl_journal_lines SET debit = 1, debit_base = 1 WHERE journal_id = $1 AND debit > 0`, [j.id])).rejects.toThrow(/immutable/);
    await expect(pool.query(`DELETE FROM gl_journal_lines WHERE journal_id = $1`, [j.id])).rejects.toThrow(/immutable/);
    await expect(pool.query(`DELETE FROM gl_journals WHERE id = $1`, [j.id])).rejects.toThrow(/cannot be deleted/);
    await api('get', `gl/journals/${j.id}`, undefined, admin, c2).expect(404);
    expect((await api('get', 'gl/journals?status=posted').expect(200)).body).toHaveLength(2);
  });

  it('enforces period, account, dimension and control rules at submit and post time', async () => {
    const feb = await draft([line('1110', 'debit', '1'), line('4100', 'credit', '1')], { entryDate: '2026-02-10' });
    expect((await api('post', `gl/journals/${feb.id}/submit`, undefined, maker).expect(400)).body.error.message.join()).toMatch(/not been opened/);
    const header = await draft([line('1000', 'debit', '1'), line('4100', 'credit', '1')]);
    expect((await api('post', `gl/journals/${header.id}/submit`, undefined, maker).expect(400)).body.error.message.join()).toMatch(/Line 1: Header accounts/);
    // Control account rejects manual postings.
    await api('patch', `gl/accounts/${acct['1200']}`, { isControl: true, version: 1 }).expect(200);
    const ctl = await draft([line('1200', 'debit', '1'), line('4100', 'credit', '1')]);
    expect((await api('post', `gl/journals/${ctl.id}/submit`, undefined, maker).expect(400)).body.error.message.join()).toMatch(/Control accounts/);
    // Required dimension.
    const dim = (await api('post', 'gl/dimensions', { code: 'PROJECT', name: 'Project' }).expect(201)).body;
    await api('post', `gl/dimensions/${dim.id}/values`, { code: 'P1', name: 'One' }).expect(201);
    await api('put', `gl/accounts/${acct['6100']}/dimensions`, [{ dimensionId: dim.id, requirement: 'required' }]).expect(200);
    const nd = await draft([line('6100', 'debit', '1'), line('1110', 'credit', '1')]);
    expect((await api('post', `gl/journals/${nd.id}/submit`, undefined, maker).expect(400)).body.error.message.join()).toMatch(/PROJECT is required/);
    const withDim = (await api('patch', `gl/journals/${nd.id}`, { lines: [line('6100', 'debit', '1', { dimensions: { PROJECT: 'P1' } }), line('1110', 'credit', '1')], version: nd.version }, maker).expect(200)).body;
    await api('post', `gl/journals/${nd.id}/submit`, undefined, maker).expect(201);
    // The period closes between approval and posting: posting re-validates.
    await api('post', `gl/periods/${periods[0]!.id}/close`).expect(201);
    expect((await api('post', `gl/journals/${withDim.id}/post`).expect(400)).body.error.message.join()).toMatch(/closed/);
    await api('post', `gl/periods/${periods[0]!.id}/reopen`).expect(201);
    await api('post', `gl/journals/${withDim.id}/post`).expect(201);
  });

  it('handles multi-currency journals with looked-up or explicit rates', async () => {
    await api('put', 'locale/rates', { from: 'EUR', to: 'USD', date: '2026-01-01', rate: '1.0850' }).expect(200);
    const eur = await draft([line('1110', 'debit', '100.00'), line('4100', 'credit', '100.00')], { currency: 'EUR' });
    expect(eur).toMatchObject({ currency: 'EUR', exchange_rate: '1.0850000000', total_debit: '108.500000', total_credit: '108.500000' });
    expect(eur.lines[0]).toMatchObject({ debit: '100.000000', debit_base: '108.500000' });
    const explicit = await draft([line('1110', 'debit', '100.00'), line('4100', 'credit', '100.00')], { currency: 'EUR', exchangeRate: '1.1' });
    expect(explicit.total_debit).toBe('110.000000');
    await api('post', 'gl/journals', { entryDate: '2026-01-15', description: 'x', currency: 'GBP', lines: [line('1110', 'debit', '1'), line('4100', 'credit', '1')] }, maker).expect(400); // no GBP rate
    await api('post', 'gl/journals', { entryDate: '2026-01-15', description: 'x', currency: 'JPY', exchangeRate: '0.007', lines: [line('1110', 'debit', '10.5'), line('4100', 'credit', '10.5')] }, maker).expect(400); // JPY has no decimals
    const eurId = eur.id;
    await api('post', `gl/journals/${eurId}/submit`, undefined, maker).expect(201);
    expect((await api('post', `gl/journals/${eurId}/post`).expect(201)).body.status).toBe('posted');
  });

  it('routes large journals through approval, then posts after approval; rejection returns it for edits', async () => {
    const pol = { entityType: 'gl_journal', name: 'Large journals', minAmount: '1000', steps: [{ name: 'Controller', approverType: 'user', approverId: adminId }] };
    await api('post', 'approvals/policies', pol).expect(201);
    const small = await draft([line('1110', 'debit', '999'), line('4100', 'credit', '999')]);
    expect((await api('post', `gl/journals/${small.id}/submit`, undefined, maker).expect(201)).body.status).toBe('approved');
    const big = await draft([line('1110', 'debit', '5000'), line('4100', 'credit', '5000')]);
    const pending = (await api('post', `gl/journals/${big.id}/submit`, undefined, maker).expect(201)).body;
    expect(pending.status).toBe('pending_approval'); expect(pending.approval_id).toBeTruthy();
    await api('post', `gl/journals/${big.id}/post`).expect(409);
    await api('patch', `gl/journals/${big.id}`, { description: 'x', version: pending.version }, maker).expect(409);
    await api('post', `approvals/requests/${pending.approval_id}/approve`, { comment: 'ok' }).expect(201);
    expect((await api('get', `gl/journals/${big.id}`).expect(200)).body.status).toBe('approved');
    expect((await api('post', `gl/journals/${big.id}/post`).expect(201)).body.status).toBe('posted');

    const other = await draft([line('1110', 'debit', '2000'), line('4100', 'credit', '2000')]);
    const p2 = (await api('post', `gl/journals/${other.id}/submit`, undefined, maker).expect(201)).body;
    await api('post', `approvals/requests/${p2.approval_id}/reject`, { comment: 'wrong account' }).expect(201);
    const rej = (await api('get', `gl/journals/${other.id}`).expect(200)).body;
    expect(rej.status).toBe('rejected');
    const fixed = (await api('patch', `gl/journals/${other.id}`, { lines: [line('1110', 'debit', '2000'), line('4200', 'credit', '2000')], version: rej.version }, maker).expect(200)).body;
    expect(fixed.status).toBe('draft'); expect(fixed.lines[1].account_code).toBe('4200');
  });

  it('accepts attachments on a journal through the platform service', async () => {
    const j = await draft([line('1110', 'debit', '1'), line('4100', 'credit', '1')]);
    await http().post(`/api/v1/records/gl_journal/${j.id}/attachments?filename=support.pdf`).set(as()).set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-1.4 test')).expect(201);
    expect((await api('get', `records/gl_journal/${j.id}/attachments`).expect(200)).body).toHaveLength(1);
  });
});
