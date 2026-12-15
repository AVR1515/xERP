import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { maskTaxId, normalizeTaxId, validRouting } from './party-rules';

describe('party rules', () => {
  it('validates and formats tax IDs', () => {
    expect(normalizeTaxId('ein', '123456789')).toEqual({ ok: true, value: '12-3456789' });
    expect(normalizeTaxId('ein', '12-345678')).toMatchObject({ ok: false });
    expect(normalizeTaxId('ssn', '123-45-6789')).toEqual({ ok: true, value: '123-45-6789' });
    expect(normalizeTaxId('ssn', '000-12-3456')).toMatchObject({ ok: false });
    expect(normalizeTaxId('ssn', '123-00-6789')).toMatchObject({ ok: false });
    expect(normalizeTaxId('ssn', '12a-45-6789')).toMatchObject({ ok: false });
    expect(maskTaxId('ssn', '6789')).toBe('***-**-6789');
  });
  it('checks ABA routing numbers', () => {
    expect(validRouting('021000021')).toBe(true); // JPMorgan Chase
    expect(validRouting('021000022')).toBe(false);
    expect(validRouting('12345')).toBe(false);
  });
});

describe('parties API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string, reader: string;
  const http = () => request(app.getHttpServer());
  const as = (t = admin, c = c1) => ({ Authorization: `Bearer ${t}`, 'X-Company-Id': c });

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    const role = (await http().post('/api/v1/iam/roles').set(h).send({ code: 'pr', name: 'PR' }).expect(201)).body.id;
    await http().put(`/api/v1/iam/roles/${role}/permissions`).set(h).send({ permissions: ['md.parties.read'] }).expect(200);
    const u = (await http().post('/api/v1/iam/users').set(h).send({ email: 'r@test.local', fullName: 'R', password: 'Reader-Password-1' }).expect(201)).body;
    await http().put(`/api/v1/iam/users/${u.id}/roles`).set(h).send({ roleIds: [role] }).expect(200);
    reader = (await http().post('/api/v1/auth/login').send({ email: 'r@test.local', password: 'Reader-Password-1' }).expect(201)).body.accessToken;
  });
  afterAll(async () => { await ctx.close(); });

  it('creates parties with several roles, encrypting and masking the tax ID', async () => {
    const p = (await http().post('/api/v1/parties').set(as()).send({ code: 'C-001', legalName: 'Caribe Foods LLC', isCustomer: true, isSupplier: true, taxIdType: 'ein', taxId: '660123456', email: 'ap@caribe.example' }).expect(201)).body;
    expect(p.tax_id_masked).toBe('**-***3456');
    expect(JSON.stringify(p)).not.toContain('660123456');
    const row = (await ctx.pool.query('SELECT tax_id_enc, tax_id_hash FROM md_parties WHERE id = $1', [p.id])).rows[0];
    expect(row.tax_id_enc).not.toContain('66');
    expect(row.tax_id_hash).toHaveLength(64);
    await http().post('/api/v1/parties').set(as()).send({ code: 'c-001', legalName: 'Dup', isCustomer: true }).expect(409);
    await http().post('/api/v1/parties').set(as()).send({ code: 'X', legalName: 'No role' }).expect(400);
    await http().post('/api/v1/parties').set(as()).send({ code: 'Y', legalName: 'Bad', isOther: true, taxIdType: 'ssn', taxId: '000-00-0000' }).expect(400);
    await http().post('/api/v1/parties').set(as(admin, c2)).send({ code: 'C-001', legalName: 'Same code other company', isCustomer: true }).expect(201);
    // audit never contains the number
    const a = await ctx.pool.query("SELECT after::text AS a FROM audit_log WHERE entity = 'party' AND action = 'create'");
    expect(a.rows.map((r) => r.a).join()).not.toContain('660123456');
  });

  it('reveals the full tax ID only with permission, and audits it', async () => {
    const id = (await http().get('/api/v1/parties?q=caribe').set(as()).expect(200)).body[0].id;
    await http().post(`/api/v1/parties/${id}/reveal-tax-id`).set(as(reader)).expect(403);
    expect((await http().post(`/api/v1/parties/${id}/reveal-tax-id`).set(as()).expect(201)).body.taxId).toBe('66-0123456');
    expect((await ctx.pool.query("SELECT count(*)::int n FROM audit_log WHERE action = 'reveal_tax_id'")).rows[0].n).toBe(1);
    await http().post('/api/v1/parties').set(as(reader)).send({ code: 'Z', legalName: 'z', isOther: true }).expect(403);
    await http().post(`/api/v1/parties/${id}/reveal-tax-id`).set(as(admin, c2)).expect(404);
  });

  it('filters, updates with optimistic locking and soft-deletes', async () => {
    await http().post('/api/v1/parties').set(as()).send({ code: 'E-1', legalName: 'Ana Pérez', personType: 'individual', isEmployee: true, taxIdType: 'ssn', taxId: '123-45-6789' }).expect(201);
    expect((await http().get('/api/v1/parties?kind=employee').set(as()).expect(200)).body).toHaveLength(1);
    expect((await http().get('/api/v1/parties?kind=supplier').set(as()).expect(200)).body).toHaveLength(1);
    expect((await http().get('/api/v1/parties?q=%25').set(as()).expect(200)).body).toHaveLength(0); // wildcard is literal
    const p = (await http().get('/api/v1/parties?kind=employee').set(as()).expect(200)).body[0];
    const u = (await http().patch(`/api/v1/parties/${p.id}`).set(as()).send({ legalName: 'Ana M. Pérez', version: p.version }).expect(200)).body;
    expect(u.legal_name).toBe('Ana M. Pérez');
    expect(u.tax_id_masked).toBe('***-**-6789');
    await http().patch(`/api/v1/parties/${p.id}`).set(as()).send({ legalName: 'x', version: p.version }).expect(409);
    await http().patch(`/api/v1/parties/${p.id}`).set(as()).send({ isEmployee: false, version: u.version }).expect(400); // would leave no role
    await http().delete(`/api/v1/parties/${p.id}`).set(as()).expect(200);
    await http().get(`/api/v1/parties/${p.id}`).set(as()).expect(404);
  });

  it('manages contacts, addresses and bank accounts with a single primary each', async () => {
    const id = (await http().get('/api/v1/parties?q=caribe').set(as()).expect(200)).body[0].id;
    await http().post(`/api/v1/parties/${id}/contacts`).set(as()).send({ name: 'Luis', email: 'luis@caribe.example', isPrimary: true }).expect(201);
    const two = (await http().post(`/api/v1/parties/${id}/contacts`).set(as()).send({ name: 'Marta', isPrimary: true }).expect(201)).body;
    expect(two.contacts.filter((c: { is_primary: boolean }) => c.is_primary).map((c: { name: string }) => c.name)).toEqual(['Marta']);
    await http().post(`/api/v1/parties/${id}/addresses`).set(as()).send({ type: 'billing', line1: '1 Calle Sol', city: 'San Juan', state: 'PR', postalCode: '00901', country: 'PR', isPrimary: true }).expect(201);
    const addr = (await http().post(`/api/v1/parties/${id}/addresses`).set(as()).send({ type: 'shipping', line1: 'Muelle 4', city: 'Ponce', state: 'PR', isPrimary: true }).expect(201)).body;
    expect(addr.addresses.filter((a: { is_primary: boolean }) => a.is_primary)).toHaveLength(2); // primary is per address type
    await http().post(`/api/v1/parties/${id}/bank-accounts`).set(as()).send({ bankName: 'B', holderName: 'H', routingNumber: '021000022', accountNumber: '123456789' }).expect(400);
    await http().post(`/api/v1/parties/${id}/bank-accounts`).set(as()).send({ bankName: 'B', holderName: 'H', routingNumber: '021000021', accountNumber: '12ab' }).expect(400);
    const bk = (await http().post(`/api/v1/parties/${id}/bank-accounts`).set(as()).send({ bankName: 'Banco', holderName: 'Caribe Foods', routingNumber: '021000021', accountNumber: '000123456789' }).expect(201)).body;
    const acct = bk.bankAccounts[0];
    expect(acct.account_last4).toBe('6789');
    expect(JSON.stringify(bk)).not.toContain('000123456789');
    expect((await http().post(`/api/v1/parties/${id}/bank-accounts/${acct.id}/reveal`).set(as()).expect(201)).body.accountNumber).toBe('000123456789');
    await http().post(`/api/v1/parties/${id}/bank-accounts/${acct.id}/reveal`).set(as(reader)).expect(403);
    await http().delete(`/api/v1/parties/${id}/contacts/${two.contacts[0].id}`).set(as()).expect(200);
    await http().post(`/api/v1/parties/${id}/widgets`).set(as()).send({}).expect(400);
    await http().patch(`/api/v1/parties/${id}/contacts/${two.contacts[0].id}`).set(as(admin, c2)).send({ name: 'x' }).expect(404);
    expect((await http().get(`/api/v1/parties/${id}`).set(as()).expect(200)).body.contacts).toHaveLength(1);
  });
});
