import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { findPairs, groupPairs, normalizeName, similarity } from './dedupe-rules';

describe('duplicate rules', () => {
  it('normalises names', () => {
    expect(normalizeName('The ACME, Inc.')).toBe('acme');
    expect(normalizeName('Café  Núñez & Sons LLC')).toBe('cafe nunez and sons');
    expect(normalizeName('LLC')).toBe('llc'); // never reduces to nothing
  });
  it('scores similarity', () => {
    expect(similarity('acme tools', 'acme tools')).toBe(1);
    expect(similarity('acme tools', 'acme tool')).toBeGreaterThan(0.85);
    expect(similarity('acme tools', 'zenith bakery')).toBeLessThan(0.3);
  });
  it('finds pairs by tax id, email, name and typos, and groups transitively', () => {
    const items = [
      { id: 'a', name: 'Acme Inc', email: null, taxHash: 'h1' },
      { id: 'b', name: 'Totally Other', email: null, taxHash: 'h1' },
      { id: 'c', name: 'ACME, LLC', email: null, taxHash: null },
      { id: 'd', name: 'Jon Smith', email: 'J@x.test', taxHash: null },
      { id: 'e', name: 'John Smith', email: 'j@X.test', taxHash: null },
      { id: 'f', name: 'Bakery Rosa Maria', email: null, taxHash: null },
      { id: 'g', name: 'Bakery Rosa Maria 2', email: null, taxHash: null },
      { id: 'z', name: 'Zenith', email: null, taxHash: null },
    ];
    const pairs = findPairs(items);
    const reason = (a: string, b: string) => pairs.find((p) => p.a === a && p.b === b)?.reason;
    expect(reason('a', 'b')).toBe('tax_id'); expect(reason('a', 'c')).toBe('name'); expect(reason('d', 'e')).toBe('email'); expect(reason('f', 'g')).toBe('similar_name');
    const groups = groupPairs(pairs);
    expect(groups.map((g) => g.ids)).toEqual([['a', 'b', 'c'], ['d', 'e'], ['f', 'g']]);
    expect(groups.flatMap((g) => g.ids)).not.toContain('z');
  });
});

describe('duplicates API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string;
  const http = () => request(app.getHttpServer());
  const as = (c = c1) => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c });
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set(as(c)).send(body);

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('detects duplicates and merges with full traceability', async () => {
    const a = (await api('post', 'parties', { code: 'A1', legalName: 'Acme Inc', isCustomer: true, taxIdType: 'ein', taxId: '12-3456789' }).expect(201)).body;
    const b = (await api('post', 'parties', { code: 'A2', legalName: 'ACME Incorporated', isSupplier: true, email: 'ap@acme.test', phone: '555-1' }).expect(201)).body;
    const other = (await api('post', 'parties', { code: 'A3', legalName: 'Different Co', isCustomer: true, taxIdType: 'ein', taxId: '12-3456789' }).expect(201)).body;
    await api('post', 'parties', { code: 'Z1', legalName: 'Zenith Bakery', isCustomer: true }).expect(201);
    await api('post', `parties/${a.id}/contacts`, { name: 'Ann', isPrimary: true }).expect(201);
    await api('post', `parties/${b.id}/contacts`, { name: 'Bob', isPrimary: true }).expect(201);
    await api('post', `parties/${b.id}/addresses`, { line1: '1 Main', city: 'San Juan', isPrimary: true }).expect(201);
    const term = (await api('post', 'commercial/payment-terms', { code: 'N30', name: 'Net 30', dueDays: 30 }).expect(201)).body;
    await api('put', `commercial/parties/${b.id}/defaults`, { paymentTermsId: term.id }).expect(200);

    const groups = (await api('get', 'data/duplicates/parties').expect(200)).body;
    expect(groups).toHaveLength(1);
    expect(groups[0].parties.map((p: { id: string }) => p.id).sort()).toEqual([a.id, b.id, other.id].sort());
    expect(JSON.stringify(groups)).not.toContain('tax_id_hash');

    await api('post', 'data/duplicates/parties/merge', { survivorId: a.id, sourceId: a.id }).expect(400);
    await api('post', 'data/duplicates/parties/merge', { survivorId: a.id, sourceId: b.id }, c2).expect(404);
    const m = (await api('post', 'data/duplicates/parties/merge', { survivorId: a.id, sourceId: b.id }).expect(201)).body;
    expect(Object.keys(m.moved).sort()).toEqual(['md_party_addresses.party_id', 'md_party_contacts.party_id']);
    expect(m.filled).toMatchObject({ email: 'ap@acme.test', phone: '555-1', is_supplier: true, payment_terms_id: term.id });

    const merged = (await api('get', `parties/${a.id}`).expect(200)).body;
    expect(merged).toMatchObject({ email: 'ap@acme.test', is_customer: true, is_supplier: true, version: 2 });
    expect(merged.tax_id_masked).toMatch(/6789$/);
    expect(merged.contacts.map((c: { name: string; is_primary: boolean }) => [c.name, c.is_primary]).sort()).toEqual([['Ann', true], ['Bob', false]]);
    expect(merged.addresses).toHaveLength(1);
    await api('get', `parties/${b.id}`).expect(404);
    await api('post', 'data/duplicates/parties/merge', { survivorId: a.id, sourceId: b.id }).expect(404); // already absorbed

    const h = (await api('get', `data/duplicates/parties/${a.id}/history`).expect(200)).body;
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ survivor_id: a.id, merged_id: b.id });
    expect(h[0].snapshot.legal_name).toBe('ACME Incorporated');
    expect(JSON.stringify(h[0].snapshot)).not.toContain('tax_id_enc');
    expect((await api('get', `data/duplicates/parties/${b.id}/history`).expect(200)).body).toHaveLength(1);
    expect((await api('get', `data/duplicates/parties/${a.id}/history`, undefined, c2).expect(200)).body).toHaveLength(0);

    const audit = (await http().get('/api/v1/audit?entity=party&action=merge').set(as())).body;
    expect(JSON.stringify(audit)).toContain('mergeLogId');
  });
});
