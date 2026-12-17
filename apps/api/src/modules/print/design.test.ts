import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { DOC_TYPES } from './default-templates';
import { compileDesign, defaultDesign, DesignError } from './design';
import { compile, render } from './template-engine';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('design compiler', () => {
  it('compiles every default design in both languages into a valid, renderable template', () => {
    for (const dt of DOC_TYPES) for (const loc of ['en', 'es'] as const) {
      const c = compileDesign(dt, defaultDesign(dt), loc);
      expect(() => compile(c.source)).not.toThrow();
      expect(c.css).toContain('@page { size: letter; margin: 14mm; }');
    }
  });
  it('honours style settings, block order and options', () => {
    const d = defaultDesign('ar_invoice');
    const c = compileDesign('ar_invoice', { ...d, style: { ...d.style, accent: '#aa3300', font: 'serif', fontSize: 11, margin: 10, paper: 'a4', zebra: true }, logo: PNG, blocks: [{ type: 'header', align: 'center' }, { type: 'lines', columns: ['description', 'amount'] }, { type: 'totals', rows: ['total'] }, { type: 'text', text: 'Pay by {{dueDate}}\n<b>x</b>', bold: true, align: 'right' }] }, 'es');
    expect(c.css).toContain('#aa3300'); expect(c.css).not.toContain('#1f4e8c'); expect(c.css).toContain('size: A4; margin: 10mm'); expect(c.css).toContain('Georgia'); expect(c.css).toContain('nth-child(even)');
    expect(c.source).toContain(`<img src="${PNG}"`); expect(c.source).toContain('Descripción'); expect(c.source).not.toContain('Precio unit.'); expect(c.source).toContain('&lt;b&gt;x&lt;/b&gt;'); expect(c.source).toContain('Pay by {{date dueDate}}<br>');
    expect(c.source.indexOf('class="head"')).toBeLessThan(c.source.indexOf('<table>'));
    expect(c.source).toContain('ANULADO'); // the void stamp is always there and cannot be designed away
    const html = render(compile(c.source), { company: { name: 'Co' }, title: 'Invoice', number: 'N-1', docDate: '2026-03-05', dueDate: '2026-04-04', lines: [{ description: 'A', amount: '5.00' }], total: '5.00', taxes: [], isVoid: true }, { locale: 'es', currency: 'USD' });
    expect(html).toContain('Pay by 4 abr 2026'); expect(html).toContain('class="stamp"'); expect(html).not.toContain('<b>x</b>');
  });
  it('rejects unsafe or invalid designs', () => {
    const d = defaultDesign('ar_invoice'); const bad = (x: unknown, re: RegExp, dt: 'ar_invoice' | 'ar_receipt' | 'ap_check' = 'ar_invoice') => expect(() => compileDesign(dt, x)).toThrow(re);
    bad({ ...d, logo: 'https://evil.example/x.png' }, /logo must be an embedded/);
    bad({ ...d, logo: 'data:image/svg+xml;base64,PHN2Zz4=' }, /logo must be an embedded/);
    bad({ ...d, style: { ...d.style, accent: 'red;}</style><script>' } }, /colour/);
    bad({ ...d, blocks: [...d.blocks, { type: 'text', text: '{{constructor}}' }] }, /Unknown merge field/);
    bad({ ...d, blocks: [...d.blocks, { type: 'text', text: 'a {{#each x}} b' }] }, /Unknown merge field|Malformed/);
    bad({ ...d, blocks: [...d.blocks, { type: 'text', text: 'broken {{ x' }] }, /Malformed/);
    bad({ ...d, blocks: [{ type: 'check' }, ...d.blocks] }, /not available/);
    bad({ ...d, blocks: [{ type: 'header' }] }, /needs a "lines" block/);
    bad({ ...d, blocks: [{ type: 'lines', columns: ['amount', 'nope'] }] }, /Unknown column/);
    bad({ ...d, blocks: [{ type: 'lines', columns: ['amount'] }, { type: 'totals', rows: ['subtotal'] }] }, /must include the total/);
    bad({ ...d, blocks: [{ type: 'lines', columns: ['amount'] }, { type: 'lines', columns: ['amount'] }] }, /Only one/);
    bad({ ...d, blocks: [] }, /blocks/);
    bad({ blocks: [{ type: 'stub' }] }, /needs a "check" block/, 'ap_check');
    expect(DesignError).toBeDefined();
  });
});

describe('designer API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string; let c1: string;
  const api = (m: 'get' | 'post' | 'put', path: string, body?: object) => request(app.getHttpServer())[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c1 }).send(body);
  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await request(app.getHttpServer()).post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    c1 = (await request(app.getHttpServer()).post('/api/v1/org/companies').set({ Authorization: `Bearer ${admin}` }).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
  });
  afterAll(async () => { await ctx.close(); });

  it('offers a starting design, previews designs and keeps the design when saving', async () => {
    const info = (await api('get', 'print/templates/design/ar_invoice').expect(200)).body;
    expect(info.allowedBlocks).toContain('totals'); expect(info.design.blocks[0].type).toBe('header'); expect(info.columns).toContain('unitPrice');
    const design = { ...info.design, logo: PNG, style: { ...info.design.style, accent: '#336699' } };
    const pv = (await api('post', 'print/templates/preview', { docType: 'ar_invoice', locale: 'en', design }).expect(201)).body.html as string;
    expect(pv).toContain('#336699'); expect(pv).toContain('Consulting services'); expect(pv).toContain('Caribe Retail Group');
    await api('post', 'print/templates/preview', { docType: 'ar_invoice', design: { ...design, logo: 'http://x/y.png' } }).expect(400);
    await api('post', 'print/templates/preview', { docType: 'ar_invoice' }).expect(400);
    const t = (await api('post', 'print/templates', { docType: 'ar_invoice', name: 'Designed', locale: 'en', design, isDefault: true }).expect(201)).body;
    expect(t.design.style.accent).toBe('#336699'); expect(t.source).toContain('{{#each lines}}'); expect(t.css).toContain('#336699');
    const upd = (await api('put', `print/templates/${t.id}`, { docType: 'ar_invoice', name: 'Designed', locale: 'en', design: { ...design, style: { ...design.style, accent: '#112233' } }, version: t.version }).expect(200)).body;
    expect(upd.css).toContain('#112233'); expect(upd.version).toBe(t.version + 1);
    // saving hand-written HTML detaches the design
    const raw = (await api('put', `print/templates/${t.id}`, { docType: 'ar_invoice', name: 'Designed', locale: 'en', source: '<p>{{number}}</p>', css: '', version: upd.version }).expect(200)).body;
    expect(raw.design).toBeNull();
  });
});
