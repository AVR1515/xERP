import type { INestApplication } from '@nestjs/common';
import { strToU8, zipSync } from 'fflate';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { readXlsx, writeXlsx } from './xlsx';
import { parseBool, parseCsv, safeCell, tableToRecords, toCsv } from './import-rules';

describe('csv rules', () => {
  it('parses quotes, embedded commas/newlines, CRLF and BOM', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","he said ""hi"""\r\n"line1\nline2",z\r\n')).toEqual([['a', 'b'], ['x, y', 'he said "hi"'], ['line1\nline2', 'z']]);
    expect(parseCsv('a,b\n\n1,\n')).toEqual([['a', 'b'], ['1', '']]);
    expect(() => parseCsv('a,"b')).toThrow(/Unterminated/);
  });
  it('round-trips and neutralises formulas on export', () => {
    expect(safeCell('=1+1')).toBe("'=1+1");
    expect(safeCell('-5')).toBe("'-5");
    const csv = toCsv(['a', 'b'], [['x,y', '"q"'], ['=cmd', null]]);
    expect(parseCsv(csv)).toEqual([['a', 'b'], ['x,y', '"q"'], ["'=cmd", '']]);
  });
  it('normalises headers and booleans', () => {
    const t = tableToRecords([['Legal Name', 'CODE', 'zzz'], ['A', 'c1', 'q'], ['', '', '']], ['legal_name', 'code']);
    expect(t.unknown).toEqual(['zzz']);
    expect(t.records).toEqual([{ line: 2, data: { legal_name: 'A', code: 'c1', zzz: 'q' } }]);
    expect(parseBool('Yes')).toBe(true); expect(parseBool('no')).toBe(false); expect(parseBool('')).toBeUndefined();
    expect(() => parseBool('maybe')).toThrow();
  });
});

describe('xlsx', () => {
  it('round-trips text, escapes XML and strips control characters', () => {
    const t = readXlsx(writeXlsx('S', ['a', 'b'], [['x & <y>', 'q"r'], ['', 'é\u0001z']]));
    expect(t).toEqual([['a', 'b'], ['x & <y>', 'q"r'], ['', 'éz']]);
  });
  it('reads shared strings (incl. rich text), numbers, booleans and gaps from other producers', () => {
    const X = '<?xml version="1.0"?>';
    const zip = zipSync({
      'xl/workbook.xml': strToU8(`${X}<workbook xmlns:r="r"><sheets><sheet name="A" sheetId="1" r:id="rId9"/></sheets></workbook>`),
      'xl/_rels/workbook.xml.rels': strToU8(`${X}<Relationships><Relationship Id="rId9" Type="t" Target="worksheets/data.xml"/></Relationships>`),
      'xl/sharedStrings.xml': strToU8(`${X}<sst><si><t>name</t></si><si><r><t>Rich </t></r><r><t>Item</t></r></si><si><t>sku</t></si></sst>`),
      'xl/worksheets/data.xml': strToU8(`${X}<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>2</v></c><c r="C1" t="s"><v>0</v></c></row><row r="2"><c r="A2"><v>42</v></c><c r="B2" t="b"><v>1</v></c><c r="C2" t="s"><v>1</v></c></row></sheetData></worksheet>`),
    });
    expect(readXlsx(zip)).toEqual([['sku', '', 'name'], ['42', 'true', 'Rich Item']]);
  });
  it('rejects garbage', () => { expect(() => readXlsx(strToU8('nope'))).toThrow(/valid/); });
});

describe('bulk import/export API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let app: INestApplication;
  let c1: string, c2: string, admin: string;
  const http = () => request(app.getHttpServer());
  const as = (c = c1) => ({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c });
  const api = (m: 'get' | 'post' | 'delete' | 'patch', path: string, body?: object, c = c1) => http()[m](`/api/v1/${path}`).set(as(c)).send(body);
  const upload = (entity: string, body: Buffer | string, format = 'csv', c = c1) =>
    http().post(`/api/v1/data/imports/${entity}/preview?format=${format}&filename=t.${format}`).set(as(c)).set('Content-Type', 'application/octet-stream').send(Buffer.from(body));

  beforeAll(async () => {
    ctx = await createTestApp(); app = ctx.app;
    admin = (await http().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken;
    const h = { Authorization: `Bearer ${admin}` };
    c1 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'AA', name: 'Alpha' }).expect(201)).body.id;
    c2 = (await http().post('/api/v1/org/companies').set(h).send({ code: 'BB', name: 'Beta' }).expect(201)).body.id;
    await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201);
    await api('post', 'catalog/categories', { code: 'TOOLS', name: 'Tools' }).expect(201);
    await api('post', 'parties', { code: 'EXIST', legalName: 'Existing', isCustomer: true }).expect(201);
  });
  afterAll(async () => { await ctx.close(); });

  it('previews with per-row errors, commits only valid rows, then undoes', async () => {
    const csv = [
      'code,legal_name,roles,tax_id_type,tax_id,email',
      'C1,Acme Inc,customer;supplier,ein,12-3456789,a@acme.test',
      'C2,,customer,,,',
      'C3,Bad Email,customer,,,not-an-email',
      'EXIST,Dup With Db,customer,,,',
      'C1,Dup In File,customer,,,',
      'C6,No Role,,,,',
      'C7,Tax Without Type,customer,,123,',
      'C8,Zed Corp,supplier,,,',
    ].join('\n');
    const pv = (await upload('parties', csv).expect(201)).body;
    expect(pv).toMatchObject({ status: 'previewed', total: 8, valid_count: 2, error_count: 6 });
    const bad = Object.fromEntries(pv.rows.map((r: { line: number; errors: string[] }) => [r.line, r.errors.join('|')]));
    expect(bad[2]).toBe(''); expect(bad[3]).toMatch(/legal_name/); expect(bad[4]).toMatch(/email/); expect(bad[5]).toMatch(/already exists/); expect(bad[6]).toMatch(/duplicate of line 2/);
    expect(bad[7]).toMatch(/roles/); expect(bad[8]).toMatch(/tax_id_type/);
    // Preview writes nothing.
    expect((await api('get', 'parties?q=Acme')).body).toHaveLength(0);
    const done = (await api('post', `data/imports/${pv.id}/commit`).expect(201)).body;
    expect(done.status).toBe('committed'); expect(done.result.created).toHaveLength(2); expect(done.result.failed).toHaveLength(0);
    await api('post', `data/imports/${pv.id}/commit`).expect(409);
    expect((await api('get', 'parties?q=Acme')).body).toHaveLength(1);
    // Edit one created record, then undo: the edited one is kept.
    const zed = done.result.created[1].id;
    await api('patch', `parties/${zed}`, { phone: '555-0100', version: 1 }).expect(200);
    const undone = (await api('post', `data/imports/${pv.id}/undo`).expect(201)).body;
    expect(undone.status).toBe('undone'); expect(undone.result.removed).toHaveLength(1); expect(undone.result.kept).toEqual([{ id: zed, reason: 'modified after import' }]);
    expect((await api('get', 'parties?q=Acme')).body).toHaveLength(0);
    await api('post', `data/imports/${pv.id}/undo`).expect(409);
    // Other companies cannot see the job.
    await api('get', `data/imports/${pv.id}`, undefined, c2).expect(404);
  });

  it('imports products resolving categories and units by code, from CSV and XLSX', async () => {
    const csv = 'sku,name,type,category,base_uom,sellable\nHAM-1,Hammer,goods,tools,ea,yes\nSAW-1,Saw,goods,NOPE,EA,\nDRL-1,Drill,goods,TOOLS,BOX,\nNL-1,Nail,goods,,EA,maybe';
    const pv = (await upload('products', csv).expect(201)).body;
    expect(pv).toMatchObject({ valid_count: 1, error_count: 3 });
    expect(pv.rows[1].errors[0]).toMatch(/category/); expect(pv.rows[2].errors[0]).toMatch(/unit/); expect(pv.rows[3].errors[0]).toMatch(/sellable/);
    await api('post', `data/imports/${pv.id}/commit`).expect(201);
    expect((await api('get', 'catalog/products?q=Hammer')).body).toHaveLength(1);

    const pv2 = (await upload('products', Buffer.from(writeXlsx('p', ['SKU', 'Name', 'Base UOM'], [['X-1', 'Xlsx Item', 'EA'], ['X-2', 'Rich Item', 'EA']])), 'xlsx').expect(201)).body;
    expect(pv2).toMatchObject({ valid_count: 2, error_count: 0 });
    expect(pv2.rows[1].data.name).toBe('Rich Item');
    await api('post', `data/imports/${pv2.id}/commit`).expect(201);
    // Cancel a previewed job.
    const pv3 = (await upload('products', 'sku,name,base_uom\nC-1,Cancel me,EA').expect(201)).body;
    await api('delete', `data/imports/${pv3.id}`).expect(200);
    await api('post', `data/imports/${pv3.id}/commit`).expect(409);
  });

  it('rejects bad files', async () => {
    await upload('parties', '').expect(400);
    await upload('parties', 'code\nA1').expect(400); // missing legal_name column
    await upload('parties', 'a,"b').expect(400);
    await upload('parties', 'not a zip', 'xlsx').expect(400);
    await upload('widgets', 'a').expect(400);
    await upload('parties', 'code,legal_name\n', 'csv').expect(400);
  });

  it('exports CSV and XLSX without exposing tax IDs, and serves templates', async () => {
    await api('post', 'parties', { code: 'TX', legalName: '=HYPERLINK("x")', isSupplier: true, taxIdType: 'ein', taxId: '98-7654321' }).expect(201);
    const csv = (await http().get('/api/v1/data/export/parties?format=csv').set(as()).buffer().expect(200)).text;
    expect(csv).toContain("'=HYPERLINK"); expect(csv).toContain('***4321'); expect(csv).not.toContain('987654321'); expect(csv).not.toContain('98-7654321');
    const res = await http().get('/api/v1/data/export/products?format=xlsx').set(as()).buffer().parse((r, cb) => { const b: Buffer[] = []; r.on('data', (d: Buffer) => b.push(d)); r.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
    expect(readXlsx(new Uint8Array(res.body as Buffer))[1]![0]).toBe('HAM-1');
    const tpl = (await http().get('/api/v1/data/templates/products').set(as()).expect(200)).text;
    expect(tpl.trim()).toBe('sku,name,description,type,category,base_uom,purchasable,sellable,status');
    await http().get('/api/v1/data/export/parties').set(as(c2)).expect(200);
    await http().get('/api/v1/data/export/parties').expect(401);
  });
});
