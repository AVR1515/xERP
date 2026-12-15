import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { buildTree, checkDimensions, checkParent, defaultNormal, STANDARD_US, wouldCycle } from './gl-rules';

describe('gl rules', () => {
  it('derives normal balances and checks parents', () => {
    expect(['asset', 'expense'].map((t) => defaultNormal(t as 'asset'))).toEqual(['debit', 'debit']);
    expect(['liability', 'equity', 'revenue'].map((t) => defaultNormal(t as 'asset'))).toEqual(['credit', 'credit', 'credit']);
    expect(checkParent({ type: 'asset' }, { type: 'liability', is_postable: false })).toMatch(/liability/);
    expect(checkParent({ type: 'asset' }, { type: 'asset', is_postable: false })).toBeNull();
  });
  it('detects cycles and builds trees', () => {
    const m = new Map<string, string | null>([['a', null], ['b', 'a'], ['c', 'b']]);
    expect(wouldCycle('a', 'c', m)).toBe(true); expect(wouldCycle('a', 'a', m)).toBe(true); expect(wouldCycle('c', 'a', m)).toBe(false); expect(wouldCycle('c', null, m)).toBe(false);
    const t = buildTree([{ id: 'a', parent_id: null }, { id: 'b', parent_id: 'a' }, { id: 'c', parent_id: 'a' }]);
    expect(t).toHaveLength(1); expect(t[0]!.children.map((x) => x.node.id)).toEqual(['b', 'c']);
  });
  it('applies required/forbidden dimension rules', () => {
    const rules = [{ dimensionCode: 'PROJECT', requirement: 'required' as const }, { dimensionCode: 'REGION', requirement: 'forbidden' as const }];
    expect(checkDimensions(rules, { dimensions: { PROJECT: 'P1', REGION: '' } })).toEqual([]);
    expect(checkDimensions(rules, { dimensions: { PROJECT: '', REGION: 'PR' } })).toHaveLength(2);
  });
  it('has a consistent standard chart', () => {
    const codes = new Set(STANDARD_US.map((a) => a[0]));
    expect(codes.size).toBe(STANDARD_US.length);
    for (const [, , type, parent] of STANDARD_US) if (parent) expect(STANDARD_US.find((a) => a[0] === parent)![2]).toBe(type);
    for (const [code, , , , postable] of STANDARD_US) if (postable) expect(STANDARD_US.some((a) => a[3] === code), code).toBe(false);
  });
});

describe('general ledger setup API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string;
  const http = () => request(app.getHttpServer());
  const as = (c = c1) => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c });
  const api = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set(as(c)).send(body);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('manages books with a single primary', async () => {
    const gaap = (await api('post', 'gl/books', { code: 'GAAP', name: 'US GAAP', kind: 'gaap' }).expect(201)).body;
    expect(gaap.is_primary).toBe(true);
    const tax = (await api('post', 'gl/books', { code: 'TAX', name: 'Fiscal', kind: 'fiscal' }).expect(201)).body;
    expect(tax.is_primary).toBe(false);
    await api('post', 'gl/books', { code: 'gaap', name: 'dup', kind: 'gaap' }).expect(409);
    await api('patch', `gl/books/${gaap.id}`, { status: 'inactive' }).expect(400);
    await api('patch', `gl/books/${tax.id}`, { isPrimary: true }).expect(200);
    const books = (await api('get', 'gl/books').expect(200)).body;
    expect(books.filter((b: { is_primary: boolean }) => b.is_primary).map((b: { code: string }) => b.code)).toEqual(['TAX']);
    expect((await api('get', 'gl/books', undefined, c2).expect(200)).body).toHaveLength(0);
  });

  it('enforces a consistent account hierarchy', async () => {
    const hdr = (await api('post', 'gl/accounts', { code: '1000', name: 'Assets', type: 'asset', isPostable: false }).expect(201)).body;
    expect(hdr.normal_balance).toBe('debit');
    const cash = (await api('post', 'gl/accounts', { code: '1110', name: 'Cash', type: 'asset', parentId: hdr.id }).expect(201)).body;
    await api('post', 'gl/accounts', { code: '1000', name: 'dup', type: 'asset' }).expect(409);
    await api('post', 'gl/accounts', { code: '2100', name: 'AP', type: 'liability', parentId: hdr.id }).expect(400); // type mismatch
    await api('post', 'gl/accounts', { code: '1111', name: 'Under postable', type: 'asset', parentId: cash.id }).expect(400);
    await api('patch', `gl/accounts/${hdr.id}`, { isPostable: true, version: 1 }).expect(400); // has children
    await api('patch', `gl/accounts/${hdr.id}`, { parentId: cash.id, version: 1 }).expect(400); // loop
    await api('patch', `gl/accounts/${cash.id}`, { name: 'Cash on hand', version: 99 }).expect(409);
    const upd = (await api('patch', `gl/accounts/${cash.id}`, { name: 'Cash on hand', version: 1 }).expect(200)).body;
    expect(upd).toMatchObject({ name: 'Cash on hand', version: 2 });
    await api('delete', `gl/accounts/${hdr.id}`).expect(409);
    await api('patch', `gl/accounts/${hdr.id}`, { status: 'inactive', version: 1 }).expect(400); // active child
    const contra = (await api('post', 'gl/accounts', { code: '1590', name: 'Accum. depreciation', type: 'asset', normalBalance: 'credit' }).expect(201)).body;
    expect(contra.normal_balance).toBe('credit');
    const tree = (await api('get', 'gl/accounts?tree=1').expect(200)).body;
    expect(tree.find((n: { node: { code: string } }) => n.node.code === '1000').children).toHaveLength(1);
    await api('get', `gl/accounts/${cash.id}`, undefined, c2).expect(404);
    await api('delete', `gl/accounts/${contra.id}`).expect(200);
    await api('get', `gl/accounts/${contra.id}`).expect(404);
  });

  it('seeds the standard chart idempotently', async () => {
    const first = (await api('post', 'gl/accounts/seed-standard', undefined, c2).expect(201)).body;
    expect(first).toMatchObject({ added: STANDARD_US.length, bookCreated: true });
    expect((await api('post', 'gl/accounts/seed-standard', undefined, c2).expect(201)).body).toMatchObject({ added: 0, bookCreated: false });
    const accts = (await api('get', 'gl/accounts', undefined, c2).expect(200)).body;
    expect(accts.find((a: { code: string }) => a.code === '1250').normal_balance).toBe('credit');
    expect(accts.find((a: { code: string }) => a.code === '4900').normal_balance).toBe('debit');
    expect(accts.find((a: { code: string }) => a.code === '1110').parent_id).toBe(accts.find((a: { code: string }) => a.code === '1100').id);
  });

  it('validates posting lines against dimensions, cost centers and funds', async () => {
    const exp = (await api('post', 'gl/accounts', { code: '6100', name: 'Salaries', type: 'expense' }).expect(201)).body;
    const hdr = (await api('post', 'gl/accounts', { code: '6000', name: 'Opex header', type: 'expense', isPostable: false }).expect(201)).body;
    const proj = (await api('post', 'gl/dimensions', { code: 'PROJECT', name: 'Project' }).expect(201)).body;
    const region = (await api('post', 'gl/dimensions', { code: 'REGION', name: 'Region' }).expect(201)).body;
    await api('post', 'gl/dimensions', { code: 'project', name: 'dup' }).expect(409);
    await api('post', `gl/dimensions/${proj.id}/values`, { code: 'P1', name: 'Project One' }).expect(201);
    const withV = (await api('post', `gl/dimensions/${proj.id}/values`, { code: 'P2', name: 'Project Two' }).expect(201)).body;
    await api('post', `gl/dimensions/${proj.id}/values`, { code: 'P1', name: 'dup' }).expect(409);
    await api('post', `gl/dimensions/${region.id}/values`, { code: 'PR', name: 'Puerto Rico' }).expect(201);
    await api('put', `gl/accounts/${exp.id}/dimensions`, [{ dimensionId: proj.id, requirement: 'required' }, { dimensionId: region.id, requirement: 'forbidden' }]).expect(200);
    await api('put', `gl/accounts/${exp.id}/dimensions`, [{ dimensionId: proj.id, requirement: 'required' }, { dimensionId: proj.id, requirement: 'forbidden' }]).expect(400);
    await api('put', `gl/accounts/${exp.id}/dimensions`, [{ dimensionId: proj.id, requirement: 'required' }, { dimensionId: region.id, requirement: 'forbidden' }], c2).expect(404);

    const cc = (await api('post', 'gl/cost-centers', { code: 'OPS', name: 'Operations' }).expect(201)).body;
    const sub = (await api('post', 'gl/cost-centers', { code: 'OPS-PR', name: 'Ops PR', parentId: cc.id }).expect(201)).body;
    await api('patch', `gl/cost-centers/${cc.id}`, { parentId: sub.id }).expect(400);
    expect((await api('get', 'gl/cost-centers?tree=1').expect(200)).body[0].children).toHaveLength(1);
    const fund = (await api('post', 'gl/funds', { code: 'GRANT1', name: 'Grant 1', restriction: 'temporarily_restricted', validFrom: '2026-01-01', validTo: '2026-12-31' }).expect(201)).body;
    await api('post', 'gl/funds', { code: 'BAD', name: 'bad', validFrom: '2026-02-01', validTo: '2026-01-01' }).expect(400);

    const chk = async (b: object) => (await api('post', 'gl/check-line', b).expect(201)).body;
    expect(await chk({ accountId: exp.id, dimensions: { PROJECT: 'P1' }, costCenterId: cc.id, fundId: fund.id, date: '2026-06-01' })).toEqual({ ok: true, errors: [] });
    expect((await chk({ accountId: exp.id })).errors).toEqual(['Dimension PROJECT is required for this account']);
    expect((await chk({ accountId: exp.id, dimensions: { project: 'P1', region: 'PR' } })).errors).toEqual(['Dimension REGION is not allowed for this account']);
    expect((await chk({ accountId: exp.id, dimensions: { PROJECT: 'NOPE' } })).errors[0]).toMatch(/not found/);
    expect((await chk({ accountId: hdr.id })).errors).toEqual(['Header accounts cannot be posted to']);
    expect((await chk({ accountId: exp.id, dimensions: { PROJECT: 'P1' }, fundId: fund.id, date: '2027-01-01' })).errors).toEqual(['Posting date is outside the fund validity period']);
    await api('patch', `gl/cost-centers/${cc.id}`, { status: 'inactive' }).expect(200);
    expect((await chk({ accountId: exp.id, dimensions: { PROJECT: 'P1' }, costCenterId: cc.id })).errors).toEqual(['Cost center not found or inactive']);
    await api('patch', `gl/dimension-values/${withV.values.find((v: { code: string }) => v.code === 'P2').id}`, { status: 'inactive' }).expect(200);
    expect((await chk({ accountId: exp.id, dimensions: { PROJECT: 'P2' } })).errors[0]).toMatch(/inactive/);
    await api('patch', `gl/funds/${fund.id}`, { status: 'inactive' }).expect(200);
    expect((await chk({ accountId: exp.id, dimensions: { PROJECT: 'P1' }, fundId: fund.id })).errors).toEqual(['Fund not found or inactive']);
  });
});
