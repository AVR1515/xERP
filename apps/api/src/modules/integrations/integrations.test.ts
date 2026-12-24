import type { INestApplication } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_EMAIL, ADMIN_PASSWORD, createTestApp } from '../../testing/test-app';
import { mapShopifyOrder, mapWooOrder, verifyShopSignature } from './ecommerce-rules';
import { buildPayload, isPublishable, matchesEvent, nextDelay, signBody, validPattern, verifySignature } from './events';
import { isPrivateAddress, validateUrl } from './net-guard';
import { signS3 } from './sigv4';
import { WebhooksService } from './webhooks.service';

describe('integration rules', () => {
  it('matches event patterns and hides plumbing entities', () => {
    expect(matchesEvent(['sales_order.*'], 'sales_order.create')).toBe(true); expect(matchesEvent(['sales_order.*'], 'ar_document.create')).toBe(false); expect(matchesEvent(['*.post'], 'ar_document.post')).toBe(true); expect(matchesEvent(['*'], 'x.y')).toBe(true); expect(matchesEvent(['ar_document.post'], 'ar_document.void')).toBe(false);
    expect(['*', 'a.b', 'a.*', '*.b'].every(validPattern)).toBe(true); expect(['', 'a', 'A.b', 'a.b.c', '*.*x'].some(validPattern)).toBe(false);
    expect(isPublishable('api_client')).toBe(false); expect(isPublishable('webhook_endpoint')).toBe(false); expect(isPublishable('connector')).toBe(false); expect(isPublishable('grc_privacy_request')).toBe(false); expect(isPublishable('sales_order')).toBe(true);
    const big = buildPayload({ id: 'i', entity: 'e', entityId: null, action: 'a', companyId: 'c', actor: null, data: { x: 'y'.repeat(70_000) } }); expect(big).toMatchObject({ data: null, dataTruncated: true, type: 'e.a' });
  });
  it('signs bodies, rejects tampering and stale timestamps, and backs off', () => {
    const h = signBody('whsec_x', '{"a":1}', 1_700_000_000); expect(h).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/); expect(verifySignature('whsec_x', '{"a":1}', h, 1_700_000_100)).toBe(true);
    expect(verifySignature('whsec_x', '{"a":2}', h, 1_700_000_100)).toBe(false); expect(verifySignature('whsec_y', '{"a":1}', h, 1_700_000_100)).toBe(false); expect(verifySignature('whsec_x', '{"a":1}', h, 1_700_001_000)).toBe(false); expect(verifySignature('whsec_x', '', 'garbage', 1)).toBe(false);
    expect([1, 2, 3, 4, 5, 6].map(nextDelay)).toEqual([60, 300, 1800, 7200, 21600, null]);
  });
  it('blocks private destinations and non-https URLs', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '224.0.0.1', 'not-an-ip']) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
    expect(() => validateUrl('http://example.com', false)).toThrow(/https/); expect(() => validateUrl('https://u:p@example.com', false)).toThrow(/Credentials/); expect(() => validateUrl('nope', false)).toThrow(/Invalid/); expect(validateUrl('http://localhost:1', true).hostname).toBe('localhost'); expect(validateUrl('https://example.com/x', false).pathname).toBe('/x');
  });
  it('produces the AWS documented SigV4 signature', () => {
    const h = signS3({ method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), region: 'us-east-1', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', now: new Date('2013-05-24T00:00:00Z'), headers: { range: 'bytes=0-9' } });
    expect(h.Authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  });
  it('maps Shopify and WooCommerce orders and verifies their HMAC', () => {
    const s = mapShopifyOrder({ id: 99, name: '#1001', email: 'Jane@X.com', currency: 'USD', customer: { first_name: 'Jane', last_name: 'Doe' }, line_items: [{ sku: ' W1 ', quantity: 2, price: '10.00', title: 'Widget' }, { sku: '', quantity: 0, title: 'Bad' }], shipping_address: { address1: '1 Main', city: 'Miami', province_code: 'FL', zip: '33101' } });
    expect(s).toMatchObject({ externalId: '99', number: '#1001', email: 'jane@x.com', customerName: 'Jane Doe', shippingNote: '1 Main, Miami, FL, 33101' }); expect(s.lines).toEqual([{ sku: 'W1', qty: '2', price: '10.00', title: 'Widget' }, { sku: null, qty: '0', price: null, title: 'Bad' }]);
    expect(mapWooOrder({ id: 7, number: '7', billing: { email: 'a@b.co', first_name: 'A' }, line_items: [{ sku: 'W1', quantity: 1, price: 5, name: 'Widget' }] })).toMatchObject({ externalId: '7', email: 'a@b.co', lines: [{ sku: 'W1', qty: '1', price: '5' }] }); expect(() => mapShopifyOrder({})).toThrow(/missing id/);
    const body = '{"id":1}'; const sig = createHmac('sha256', 'sec').update(body).digest('base64'); expect(verifyShopSignature('sec', body, sig)).toBe(true); expect(verifyShopSignature('sec', body + ' ', sig)).toBe(false); expect(verifyShopSignature('sec', body, undefined)).toBe(false); expect(verifyShopSignature('other', body, sig)).toBe(false);
  });
});

interface Hit { url: string; method: string; headers: http.IncomingHttpHeaders; body: string }
function listen(handler: (req: Hit, res: http.ServerResponse) => void) {
  const hits: Hit[] = []; const server = http.createServer((req, res) => { const chunks: Buffer[] = []; req.on('data', (c: Buffer) => chunks.push(c)); req.on('end', () => { const h = { url: req.url ?? '', method: req.method ?? '', headers: req.headers, body: Buffer.concat(chunks).toString() }; hits.push(h); handler(h, res); }); });
  return new Promise<{ hits: Hit[]; url: string; close: () => void }>((r) => server.listen(0, '127.0.0.1', () => r({ hits, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() })));
}
function fakeSmtp() {
  const mails: string[] = []; const server = net.createServer((sock) => { let data = false; let buf = ''; sock.write('220 fake ESMTP\r\n'); sock.on('data', (d) => { buf += d.toString(); if (data) { if (buf.includes('\r\n.\r\n')) { mails.push(buf); buf = ''; data = false; sock.write('250 queued\r\n'); } return; }
    let i; while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i).toUpperCase(); buf = buf.slice(i + 2); if (line.startsWith('EHLO') || line.startsWith('HELO')) sock.write('250-fake\r\n250 OK\r\n'); else if (line.startsWith('DATA')) { sock.write('354 go\r\n'); data = true; if (buf.includes('\r\n.\r\n')) { mails.push(buf); buf = ''; data = false; sock.write('250 queued\r\n'); } break; } else if (line.startsWith('QUIT')) { sock.write('221 bye\r\n'); sock.end(); } else sock.write('250 OK\r\n'); } }); });
  return new Promise<{ mails: string[]; port: number; close: () => void }>((r) => server.listen(0, '127.0.0.1', () => r({ mails, port: (server.address() as AddressInfo).port, close: () => server.close() })));
}

describe('Webhooks and connectors API', () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>; let app: INestApplication; let admin: string, co: string, co2: string, wh: WebhooksService; let recv: Awaited<ReturnType<typeof listen>>; let status = 200;
  const http2 = () => request(app.getHttpServer());
  const api = (m: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, c = co) => http2()[m](`/api/v1/${path}`).set({ Authorization: `Bearer ${admin}`, 'X-Company-Id': c }).send(body);
  const msg = (r: { body: { error: { message: string | string[] } } }) => [r.body.error.message].flat().join('; ');
  beforeAll(async () => {
    process.env.OUTBOUND_ALLOW_PRIVATE = 'true'; ctx = await createTestApp(); app = ctx.app; wh = app.get(WebhooksService); admin = (await http2().post('/api/v1/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(201)).body.accessToken; const h = { Authorization: `Bearer ${admin}` };
    co = (await http2().post('/api/v1/org/companies').set(h).send({ code: 'INTA', name: 'Int A' }).expect(201)).body.id; co2 = (await http2().post('/api/v1/org/companies').set(h).send({ code: 'INTB', name: 'Int B' }).expect(201)).body.id;
    recv = await listen((_h, res) => { res.statusCode = status; res.end('ok'); });
  });
  afterAll(async () => { recv.close(); delete process.env.OUTBOUND_ALLOW_PRIVATE; await ctx.close(); });

  it('queues events with the change, signs deliveries and retries with backoff', async () => {
    expect(msg(await api('post', 'integrations/webhooks', { name: 'bad', url: recv.url, events: ['nope'] }).expect(400))).toContain('entity.action'); await api('post', 'integrations/webhooks', { name: 'bad', url: 'ftp://x', events: ['*'] }).expect(400);
    const ep = (await api('post', 'integrations/webhooks', { name: 'ERP sink', url: `${recv.url}/hook`, events: ['party.*'] }).expect(201)).body; expect(ep.secret).toMatch(/^whsec_/); expect(JSON.stringify((await api('get', 'integrations/webhooks').expect(200)).body)).not.toContain(ep.secret);
    expect((await ctx.pool.query('SELECT secret_enc FROM wh_endpoints WHERE id = $1', [ep.id])).rows[0].secret_enc).not.toContain(ep.secret); await api('post', 'integrations/webhooks', { name: 'ERP sink', url: recv.url, events: ['*'] }).expect(409);
    const party = (await api('post', 'parties', { code: 'WH1', legalName: 'Hooked Customer', isCustomer: true }).expect(201)).body; await api('post', 'gl/accounts/seed-standard');
    const d1 = (await api('get', `integrations/webhooks/deliveries?endpointId=${ep.id}`).expect(200)).body; expect(d1).toHaveLength(1); expect(d1[0]).toMatchObject({ status: 'pending', event_type: expect.stringMatching(/^party\./), attempts: 0 });
    status = 500; expect(await wh.deliverDue()).toBe(1); let d = (await api('get', `integrations/webhooks/deliveries/${d1[0].id}`).expect(200)).body; expect(d).toMatchObject({ status: 'pending', attempts: 1, last_status: 500, last_error: 'HTTP 500' }); expect(new Date(d.next_attempt_at).getTime()).toBeGreaterThan(Date.now() + 50_000);
    expect(await wh.deliverDue()).toBe(0); await ctx.pool.query(`UPDATE wh_deliveries SET next_attempt_at = now() WHERE id = $1`, [d.id]); status = 200; expect(await wh.deliverDue()).toBe(1);
    d = (await api('get', `integrations/webhooks/deliveries/${d.id}`).expect(200)).body; expect(d).toMatchObject({ status: 'delivered', attempts: 2 }); const last = recv.hits[recv.hits.length - 1]!;
    expect(last).toMatchObject({ method: 'POST', url: '/hook' }); expect(last.headers['x-xerp-event']).toMatch(/^party\./); expect(verifySignature(ep.secret, last.body, last.headers['x-xerp-signature'] as string, Math.floor(Date.now() / 1000))).toBe(true);
    const ev = JSON.parse(last.body); expect(ev).toMatchObject({ entity: 'party', entityId: party.id, companyId: co, actor: ADMIN_EMAIL }); expect(ev.id).toBe(d.event_id);
    expect((await api('get', 'integrations/webhooks/deliveries', undefined, co2).expect(200)).body).toEqual([]); expect((await api('get', 'integrations/webhooks/events').expect(200)).body.map((x: { type: string }) => x.type)).toContain('party.create');
  });

  it('tests, redelivers, rotates, auto-disables and protects against private targets', async () => {
    const ep = (await api('post', 'integrations/webhooks', { name: 'Second', url: recv.url, events: ['*.create'] }).expect(201)).body; status = 200;
    expect((await api('post', `integrations/webhooks/${ep.id}/test`).expect(201)).body).toEqual({ ok: true, status: 200, error: null }); expect(JSON.parse(recv.hits[recv.hits.length - 1]!.body)).toMatchObject({ type: 'ping', data: { message: 'xERP webhook test' } });
    const dl = (await ctx.pool.query(`SELECT id FROM wh_deliveries WHERE endpoint_id = $1 LIMIT 1`, [ep.id])).rows[0]; const before = recv.hits.length; const re = (await api('post', `integrations/webhooks/deliveries/${dl?.id ?? '00000000-0000-4000-8000-000000000000'}/redeliver`)).status; expect(dl ? re : 404).toBe(dl ? 201 : 404); if (dl) expect(recv.hits.length).toBe(before + 1);
    const rot = (await api('post', `integrations/webhooks/${ep.id}/rotate-secret`).expect(201)).body; expect(rot.secret).not.toBe(ep.secret); await api('post', `integrations/webhooks/${ep.id}/test`).expect(201); expect(verifySignature(rot.secret, recv.hits[recv.hits.length - 1]!.body, recv.hits[recv.hits.length - 1]!.headers['x-xerp-signature'] as string, Math.floor(Date.now() / 1000))).toBe(true);
    status = 500; await api('post', 'parties', { code: 'WH2', legalName: 'Another', isCustomer: true }).expect(201); await ctx.pool.query('UPDATE wh_endpoints SET consecutive_failures = 29 WHERE id = $1', [ep.id]); await wh.deliverDue(50);
    const after = (await api('get', 'integrations/webhooks').expect(200)).body.find((x: { id: string }) => x.id === ep.id); expect(after).toMatchObject({ active: false, disabledReason: expect.stringContaining('30 consecutive') }); expect((await api('put', `integrations/webhooks/${ep.id}`, { active: true }).expect(200)).body).toMatchObject({ active: true, consecutiveFailures: 0 });
    status = 200; process.env.OUTBOUND_ALLOW_PRIVATE = 'false'; expect(msg(await api('post', 'integrations/webhooks', { name: 'Local', url: 'http://localhost:9/x', events: ['*'] }).expect(400))).toContain('https');
    const priv = (await api('post', 'integrations/webhooks', { name: 'Metadata', url: 'https://169.254.169.254/latest', events: ['*'] }).expect(201)).body; expect((await api('post', `integrations/webhooks/${priv.id}/test`).expect(201)).body).toMatchObject({ ok: false, status: null, error: 'Destination is not allowed' }); process.env.OUTBOUND_ALLOW_PRIVATE = 'true';
    await api('delete', `integrations/webhooks/${priv.id}`).expect(200); expect(await ctx.pool.query(`SELECT count(*)::int AS n FROM wh_deliveries WHERE event_type LIKE 'api_client.%' OR event_type LIKE 'webhook%'`).then((r) => r.rows[0].n)).toBe(0);
  });

  it('uploads to S3-compatible storage with a signed request and lists objects', async () => {
    const s3 = await listen((h, res) => { if (h.method === 'GET') { res.setHeader('Content-Type', 'application/xml'); res.end('<ListBucketResult><Contents><Key>exports/a.csv</Key><Size>12</Size></Contents></ListBucketResult>'); } else res.end(''); });
    try {
      await api('post', 'integrations/connections', { type: 's3', name: 'Backups', config: { endpoint: s3.url, region: 'us-east-1', bucket: 'my-bucket', accessKeyId: 'AKIATEST', prefix: 'exports/' } }).expect(400);
      const c = (await api('post', 'integrations/connections', { type: 's3', name: 'Backups', config: { endpoint: s3.url, region: 'us-east-1', bucket: 'my-bucket', accessKeyId: 'AKIATEST', prefix: 'exports/' }, secret: 'topsecretkey' }).expect(201)).body; expect(JSON.stringify(c)).not.toContain('topsecretkey'); expect(c.hasSecret).toBe(true);
      expect((await api('post', `integrations/connections/${c.id}/test`).expect(201)).body).toEqual({ ok: true, message: 'Bucket reachable' });
      expect((await api('post', `integrations/connections/${c.id}/storage/upload`, { key: 'report 1.csv', text: 'a,b\n1,2\n', contentType: 'text/csv' }).expect(201)).body).toEqual({ key: 'exports/report 1.csv', bytes: 8 });
      const put = s3.hits.find((x) => x.method === 'PUT')!; expect(put.url).toBe('/my-bucket/exports/report%201.csv'); expect(put.body).toBe('a,b\n1,2\n'); expect(put.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIATEST\/\d{8}\/us-east-1\/s3\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/); expect(put.headers['x-amz-content-sha256']).toMatch(/^[0-9a-f]{64}$/);
      await api('post', `integrations/connections/${c.id}/storage/upload`, { key: '../etc/passwd', text: 'x' }).expect(400); await api('post', `integrations/connections/${c.id}/storage/upload`, { key: 'a', text: 'x', base64: 'eA==' }).expect(400);
      expect((await api('post', `integrations/connections/${c.id}/storage/list`, {}).expect(201)).body.objects).toEqual([{ key: 'exports/a.csv', size: 12 }]); expect((await api('get', `integrations/connections/${c.id}/logs`).expect(200)).body.map((l: { action: string }) => l.action)).toEqual(expect.arrayContaining(['test', 'upload']));
      await api('put', `integrations/connections/${c.id}`, { status: 'inactive' }).expect(200); await api('post', `integrations/connections/${c.id}/storage/upload`, { key: 'a', text: 'x' }).expect(409);
    } finally { s3.close(); }
  });

  it('sends mail through a company SMTP connection', async () => {
    const smtp = await fakeSmtp();
    try {
      const c = (await api('post', 'integrations/connections', { type: 'smtp', name: 'Mail', config: { host: '127.0.0.1', port: smtp.port, from: 'Acme <billing@acme.test>' } }).expect(201)).body;
      expect((await api('post', `integrations/connections/${c.id}/test`).expect(201)).body.ok).toBe(true);
      const r = (await api('post', `integrations/connections/${c.id}/email/send`, { to: 'cust@example.com', subject: 'Invoice 1', text: 'Hello there' }).expect(201)).body; expect(r.accepted).toEqual(['cust@example.com']); expect(smtp.mails[0]).toContain('Subject: Invoice 1'); expect(smtp.mails[0]).toContain('billing@acme.test'); expect(smtp.mails[0]).toContain('Hello there');
      await api('post', `integrations/connections/${c.id}/email/send`, { to: 'not-an-email', subject: 's', text: 't' }).expect(400);
    } finally { smtp.close(); }
    const bad = (await api('post', 'integrations/connections', { type: 'smtp', name: 'Dead', config: { host: '127.0.0.1', port: 1, from: 'a@b.co' } }).expect(201)).body; expect((await api('post', `integrations/connections/${bad.id}/test`).expect(201)).body.ok).toBe(false);
  });

  it('imports shop orders from signed webhooks, idempotently', async () => {
    await api('post', 'gl/accounts/seed-standard'); await api('put', 'ar/settings', { controlAccountId: (await api('get', 'gl/accounts').expect(200)).body.find((a: { code: string }) => a.code === '1200').id }).expect(200);
    const ea = (await api('post', 'catalog/uoms', { code: 'EA', name: 'Each' }).expect(201)).body.id; await api('post', 'catalog/products', { sku: 'W1', name: 'Widget', baseUomId: ea, type: 'goods' }).expect(201);
    const web = (await api('post', 'parties', { code: 'WEB', legalName: 'Web Guests', isCustomer: true }).expect(201)).body.id; const jane = (await api('post', 'parties', { code: 'JANE', legalName: 'Jane Doe', isCustomer: true, email: 'jane@x.com' }).expect(201)).body.id;
    await api('post', 'integrations/connections', { type: 'shopify', name: 'Bad', config: { defaultCustomerId: '00000000-0000-4000-8000-000000000000' } }).expect(400);
    const c = (await api('post', 'integrations/connections', { type: 'shopify', name: 'Shop', config: { defaultCustomerId: web } }).expect(201)).body; expect(c.sharedSecret).toMatch(/^whs_/); expect(c.inboundPath).toBe(`/api/v1/connectors/inbound/${c.id}`); expect((await api('post', `integrations/connections/${c.id}/test`).expect(201)).body.ok).toBe(true);
    const post = (payload: object | string, secret = c.sharedSecret as string, header = 'x-shopify-hmac-sha256') => { const body = typeof payload === 'string' ? payload : JSON.stringify(payload); return http2().post(c.inboundPath).set('Content-Type', 'application/json').set(header, createHmac('sha256', secret).update(body).digest('base64')).send(body); };
    const order = { id: 5001, name: '#1001', email: 'Jane@x.com', currency: 'USD', line_items: [{ sku: 'W1', quantity: 3, price: '12.50', title: 'Widget' }] };
    await http2().post(c.inboundPath).set('Content-Type', 'application/json').send(JSON.stringify(order)).expect(401); await post(order, 'whs_wrong').expect(401);
    const r = (await post(order).expect(200)).body; expect(r).toMatchObject({ status: 'created', number: expect.stringMatching(/^SO-/) }); const so = (await api('get', `sales/orders/${r.orderId}`).expect(200)).body;
    expect(so).toMatchObject({ customer_id: jane, customer_po: '#1001', status: 'draft' }); expect((await ctx.pool.query('SELECT source, external_ref FROM sales_orders WHERE id = $1', [r.orderId])).rows[0]).toEqual({ source: 'ecommerce', external_ref: `shopify:${c.id}:5001` }); expect(so.lines[0]).toMatchObject({ sku: 'W1', qty: '3.000000', unit_price: '12.500000', discount_pct: '0.0000' });
    expect((await post(order).expect(200)).body).toMatchObject({ status: 'duplicate', orderId: r.orderId }); expect((await post({ ...order, id: 5002, name: '#1002', email: 'guest@y.com' }).expect(200)).body.status).toBe('created'); expect((await api('get', 'sales/orders').expect(200)).body.find((o: { customer_po: string }) => o.customer_po === '#1002').customer_id).toBe(web);
    expect(msg(await post({ ...order, id: 5003, line_items: [{ sku: 'NOPE', quantity: 1, price: '1', title: 'x' }] }).expect(422))).toContain('Unknown SKU: NOPE'); expect((await post({ hello: 'world' }).expect(200)).body.status).toBe('ignored'); expect((await post('webhook_id=5').expect(200)).body.status).toBe('ignored');
    expect((await api('post', `integrations/connections/${c.id}/orders/import`, { ...order, id: 5004, name: '#1004' }).expect(201)).body.status).toBe('created'); expect((await api('get', `integrations/connections/${c.id}/logs`).expect(200)).body.some((l: { ok: boolean }) => !l.ok)).toBe(true);
    const wc = (await api('post', 'integrations/connections', { type: 'woocommerce', name: 'Woo', config: { defaultCustomerId: web }, secret: 'woo-shared' }).expect(201)).body; const wb = JSON.stringify({ id: 77, number: '77', billing: { email: 'w@w.co' }, line_items: [{ sku: 'W1', quantity: 1, price: 9, name: 'Widget' }] });
    await http2().post(wc.inboundPath).set('x-wc-webhook-signature', createHmac('sha256', 'woo-shared').update(wb).digest('base64')).set('Content-Type', 'application/json').send(wb).expect(200); expect((await api('get', 'integrations/connections', undefined, co2).expect(200)).body).toEqual([]);
    await api('put', `integrations/connections/${c.id}`, { status: 'inactive' }).expect(200); await post({ ...order, id: 9 }).expect(404);
  });
});
