import { describe, expect, it } from 'vitest';
import { XerpClient, XerpError, type FetchLike } from './index';

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => ({ status, ok: status < 400, headers: { get: (n: string) => headers[n] ?? null }, text: async () => (body === undefined ? '' : JSON.stringify(body)) });
function mock(handler: (c: Call, n: number) => ReturnType<typeof reply>) { const calls: Call[] = []; const fetch: FetchLike = async (url, init) => { const c = { url, method: init.method, headers: init.headers, body: init.body }; calls.push(c); return handler(c, calls.length); }; return { calls, fetch }; }
const common = { baseUrl: 'https://erp.test/', sleep: async () => undefined };

describe('XerpClient', () => {
  it('requires credentials', () => { expect(() => new XerpClient({ baseUrl: 'x' })).toThrow(/apiKey/); expect(() => new XerpClient({ baseUrl: '' , apiKey: 'k' })).toThrow(/baseUrl/); });
  it('sends an API key and company header, builds the query and parses JSON', async () => {
    const m = mock(() => reply(200, [{ id: 1 }], { 'X-RateLimit-Limit': '600', 'X-RateLimit-Remaining': '599', 'X-RateLimit-Reset': '42' }));
    const c = new XerpClient({ ...common, apiKey: 'xs_abc', companyId: 'co-1', fetch: m.fetch });
    expect(await c.get('/gl/accounts', { q: 'cash', limit: 5, skip: undefined })).toEqual([{ id: 1 }]);
    expect(m.calls[0]).toMatchObject({ url: 'https://erp.test/api/v1/gl/accounts?q=cash&limit=5', method: 'GET', headers: { Authorization: 'Bearer xs_abc', 'X-Company-Id': 'co-1' } }); expect(c.lastRate).toEqual({ limit: 600, remaining: 599, resetSeconds: 42 });
  });
  it('exchanges client credentials once, caches the token and refreshes before expiry or on 401', async () => {
    let t = 0; let issued = 0; const m = mock((c) => c.url.endsWith('/oauth/token') ? reply(200, { access_token: `tok${++issued}`, expires_in: 3600 }) : reply(200, { ok: true }));
    const c = new XerpClient({ ...common, clientId: 'xc_1', clientSecret: 'xs_1', fetch: m.fetch, now: () => t });
    await c.get('/a'); await c.get('/b'); expect(issued).toBe(1); expect(JSON.parse(m.calls[0]!.body!)).toEqual({ grant_type: 'client_credentials', client_id: 'xc_1', client_secret: 'xs_1' }); expect(m.calls[1]!.headers.Authorization).toBe('Bearer tok1');
    t = 3_560_000; await c.get('/c'); expect(issued).toBe(2);
    let first = true; const m2 = mock((c2) => c2.url.endsWith('/oauth/token') ? reply(200, { access_token: `n${m2.calls.length}`, expires_in: 3600 }) : first ? ((first = false), reply(401, { error: { message: 'expired' } })) : reply(200, 'fine'));
    expect(await new XerpClient({ ...common, clientId: 'a', clientSecret: 'b', fetch: m2.fetch }).get('/x')).toBe('fine'); expect(m2.calls.filter((x) => x.url.endsWith('/oauth/token'))).toHaveLength(2);
  });
  it('fails authentication with a typed error', async () => {
    const m = mock(() => reply(401, { error: 'invalid_client' })); const e = await new XerpClient({ ...common, clientId: 'a', clientSecret: 'b', fetch: m.fetch }).get('/x').catch((x) => x);
    expect(e).toBeInstanceOf(XerpError); expect(e).toMatchObject({ status: 401, isAuth: true });
  });
  it('retries 429 honouring Retry-After, then gives up with the server message', async () => {
    const waits: number[] = []; let n = 0; const m = mock(() => (++n < 3 ? reply(429, { error: { message: 'Rate limit exceeded' } }, { 'Retry-After': '7' }) : reply(200, { done: true })));
    const c = new XerpClient({ ...common, apiKey: 'k', fetch: m.fetch, sleep: async (ms) => { waits.push(ms); } }); expect(await c.post('/x', { a: 1 })).toEqual({ done: true }); expect(waits).toEqual([7000, 7000]); expect(m.calls[0]!.body).toBe('{"a":1}');
    const always = mock(() => reply(429, { error: { message: 'Rate limit exceeded' } })); const err = await new XerpClient({ ...common, apiKey: 'k', maxRetries: 1, fetch: always.fetch }).get('/x').catch((x) => x);
    expect(err).toMatchObject({ status: 429, message: 'Rate limit exceeded', isRateLimited: true }); expect(always.calls).toHaveLength(2);
  });
  it('does not retry client errors and joins validation messages', async () => {
    const m = mock(() => reply(400, { error: { message: ['name required', 'bad date'] } })); const e = (await new XerpClient({ ...common, apiKey: 'k', fetch: m.fetch }).post('/x').catch((x) => x)) as Error;
    expect(e.message).toBe('name required; bad date'); expect(m.calls).toHaveLength(1);
  });
  it('paginates cursor endpoints', async () => {
    const m = mock((c) => (c.url.includes('cursor=p2') ? reply(200, { items: [3], nextCursor: null }) : reply(200, { items: [1, 2], nextCursor: 'p2' }))); const got: number[] = [];
    for await (const i of new XerpClient({ ...common, apiKey: 'k', fetch: m.fetch }).paginate<number>('/audit/log', { limit: 2 })) got.push(i); expect(got).toEqual([1, 2, 3]);
  });
});
