import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { periodFor, renderNumber, validateFormat } from './numbering';
import { NumberingService } from './numbering.service';

describe('numbering format', () => {
  it('renders tokens and padding', () => {
    expect(renderNumber('INV-{YYYY}-{N:5}', 42, '2026-03-09')).toBe('INV-2026-00042');
    expect(renderNumber('{YY}{MM}/{N}', 7, '2026-03-09')).toBe('2603/7');
  });
  it('validates formats against the reset policy', () => {
    expect(validateFormat('INV-{N:5}', 'never')).toBeNull();
    expect(validateFormat('INV-{N}', 'yearly')).toMatch(/yearly/);
    expect(validateFormat('INV-{YYYY}-{N}', 'monthly')).toMatch(/monthly/);
    expect(validateFormat('INV-{YYYY}-{MM}-{N}', 'monthly')).toBeNull();
    expect(validateFormat('INV-{N}-{N}', 'never')).toMatch(/exactly one/);
    expect(validateFormat('INV-{X}-{N}', 'never')).toMatch(/malformed/);
    expect(validateFormat('INV-' + 'x'.repeat(80) + '{N}', 'never')).toMatch(/too long/);
  });
  it('buckets by period', () => {
    expect(periodFor('never', '2026-03-09')).toBe('');
    expect(periodFor('yearly', '2026-03-09')).toBe('2026');
    expect(periodFor('monthly', '2026-03-09')).toBe('2026-03');
  });
});

describe('document numbering service', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let svc: NumberingService;
  let admin: string;
  let c1: string;
  let c2: string;
  const http = () => request(app.getHttpServer());
  const as = (c = c1) => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c });

  beforeAll(async () => {
    ctx = await createTestApp();
    app = ctx.app;
    svc = app.get(NumberingService);
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('configures series per company and type, rejecting bad formats and duplicates', async () => {
    await http().post('/api/v1/numbering/series').set(as()).send({ docType: 'invoice', format: 'INV-{YYYY}-{N:4}', reset: 'yearly' }).expect(201);
    await http().post('/api/v1/numbering/series').set(as()).send({ docType: 'invoice', format: 'X-{N}' }).expect(409);
    await http().post('/api/v1/numbering/series').set(as()).send({ docType: 'bad', format: 'NOSEQ' }).expect(400);
    await http().post('/api/v1/numbering/series').set(as(c2)).send({ docType: 'invoice', format: 'B-{N}' }).expect(201);
    expect((await http().get('/api/v1/numbering/series').set(as()).expect(200)).body).toHaveLength(1);
  });

  it('issues unique, consecutive numbers under concurrency and resets per year', async () => {
    const nums = await Promise.all(Array.from({ length: 25 }, () => svc.allocate(c1, 'invoice', '2026-05-01')));
    expect(new Set(nums).size).toBe(25);
    expect([...nums].sort()[0]).toBe('INV-2026-0001');
    expect([...nums].sort()[24]).toBe('INV-2026-0025');
    expect(await svc.allocate(c1, 'invoice', '2027-01-02')).toBe('INV-2027-0001');
    expect((await http().get('/api/v1/numbering/preview?docType=invoice&date=2026-06-01').set(as()).expect(200)).body.number).toBe('INV-2026-0026');
    expect(await svc.allocate(c2, 'invoice', '2026-05-01')).toBe('B-1'); // separate company, separate counter
  });

  it('does not leave gaps for gapless series when the document transaction rolls back', async () => {
    const id = (await http().post('/api/v1/numbering/series').set(as()).send({ docType: 'check', format: 'CHK-{N:3}', gapless: true, startAt: 100 }).expect(201)).body.id;
    const issue = async (commit: boolean) => {
      const c = await ctx.pool.connect();
      try {
        await c.query('BEGIN');
        const n = await svc.allocate(c1, 'check', undefined, c);
        await c.query(commit ? 'COMMIT' : 'ROLLBACK');
        return n;
      } finally { c.release(); }
    };
    expect(await issue(true)).toBe('CHK-100');
    expect(await issue(false)).toBe('CHK-101'); // rolled back…
    expect(await issue(true)).toBe('CHK-101'); // …and handed out again
    // concurrent issuers on a gapless series are serialised
    const out = await Promise.all([issue(true), issue(true), issue(true)]);
    expect([...out].sort()).toEqual(['CHK-102', 'CHK-103', 'CHK-104']);
    // behaviour that affects uniqueness is frozen after first use; the format may still change
    await http().patch(`/api/v1/numbering/series/${id}`).set(as()).send({ startAt: 1, version: 1 }).expect(409);
    await http().patch(`/api/v1/numbering/series/${id}`).set(as()).send({ format: 'CK/{N:3}', version: 1 }).expect(200);
    expect(await svc.allocate(c1, 'check')).toBe('CK/105');
    await http().patch(`/api/v1/numbering/series/${id}`).set(as()).send({ format: 'Z-{N}', version: 1 }).expect(409); // stale version
  });

  it('refuses unknown series and bad dates', async () => {
    await expect(svc.allocate(c1, 'nothing')).rejects.toThrow(/No numbering series/);
    await expect(svc.allocate(c1, 'invoice', '2026-13-99x')).rejects.toThrow(/Invalid/);
  });
});
