/**
 * xERP SDK — a small, dependency-free client for the public REST API (v1).
 *
 *   const xerp = new XerpClient({ baseUrl: 'https://erp.example.com', clientId: 'xc_…', clientSecret: 'xs_…' });
 *   const accounts = await xerp.get<Account[]>('/gl/accounts');
 *
 * Authentication is either an API key (`apiKey`, sent as a Bearer token) or OAuth2 client credentials
 * (`clientId` + `clientSecret`, exchanged for a one-hour token that is cached and refreshed automatically).
 * Rate-limited (429) and transient (502/503/504) responses are retried with the server's Retry-After.
 */
export type Query = Record<string, string | number | boolean | undefined | null>;
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; ok: boolean; headers: { get(name: string): string | null }; text(): Promise<string> }>;

export interface XerpOptions {
  baseUrl: string;
  apiKey?: string;
  clientId?: string;
  clientSecret?: string;
  /** Sent as X-Company-Id; optional for API clients (they belong to one company). */
  companyId?: string;
  fetch?: FetchLike;
  /** Retries after 429/502/503/504 (default 3). */
  maxRetries?: number;
  /** Upper bound for one wait between retries, in ms (default 30 000). */
  maxRetryWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export class XerpError extends Error {
  constructor(readonly status: number, message: string, readonly body: unknown, readonly requestId?: string) { super(message); this.name = 'XerpError'; }
  get isRateLimited() { return this.status === 429; }
  get isAuth() { return this.status === 401 || this.status === 403; }
}

export interface RateInfo { limit: number | null; remaining: number | null; resetSeconds: number | null }

export class XerpClient {
  private token: { value: string; expiresAt: number } | null = null;
  private readonly o: Required<Pick<XerpOptions, 'maxRetries' | 'maxRetryWaitMs'>> & XerpOptions;
  /** Rate-limit headers of the most recent response. */
  lastRate: RateInfo = { limit: null, remaining: null, resetSeconds: null };

  constructor(options: XerpOptions) {
    if (!options.baseUrl) throw new Error('baseUrl is required');
    if (!options.apiKey && !(options.clientId && options.clientSecret)) throw new Error('Provide apiKey, or clientId and clientSecret');
    this.o = { maxRetries: 3, maxRetryWaitMs: 30_000, ...options, baseUrl: options.baseUrl.replace(/\/+$/, '') };
  }

  private get fetcher(): FetchLike { return this.o.fetch ?? ((url, init) => fetch(url, init) as ReturnType<FetchLike>); }
  private sleep(ms: number) { return (this.o.sleep ?? ((n: number) => new Promise<void>((r) => setTimeout(r, n))))(ms); }
  private now() { return (this.o.now ?? Date.now)(); }
  private url(path: string, query?: Query) {
    const qs = new URLSearchParams(); for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) qs.set(k, String(v));
    const s = qs.toString(); return `${this.o.baseUrl}/api/v1${path.startsWith('/') ? path : `/${path}`}${s ? `?${s}` : ''}`;
  }

  /** Returns a valid access token (or the API key), refreshing one minute before expiry. */
  async accessToken(): Promise<string> {
    if (this.o.apiKey) return this.o.apiKey;
    if (this.token && this.token.expiresAt - 60_000 > this.now()) return this.token.value;
    const res = await this.fetcher(this.url('/oauth/token'), { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ grant_type: 'client_credentials', client_id: this.o.clientId, client_secret: this.o.clientSecret }) });
    const text = await res.text(); const body = text ? JSON.parse(text) as { access_token?: string; expires_in?: number; error?: { message?: string } | string } : {};
    if (!res.ok || !body.access_token) throw new XerpError(res.status, `Authentication failed (${res.status})`, body);
    this.token = { value: body.access_token, expiresAt: this.now() + (body.expires_in ?? 3600) * 1000 }; return this.token.value;
  }

  async request<T = unknown>(method: string, path: string, opts: { query?: Query; body?: unknown; companyId?: string } = {}): Promise<T> {
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Bearer ${await this.accessToken()}` };
      const company = opts.companyId ?? this.o.companyId; if (company) headers['X-Company-Id'] = company;
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await this.fetcher(this.url(path, opts.query), { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) });
      const num = (h: string) => { const v = res.headers.get(h); return v === null || v === '' || Number.isNaN(Number(v)) ? null : Number(v); };
      this.lastRate = { limit: num('X-RateLimit-Limit'), remaining: num('X-RateLimit-Remaining'), resetSeconds: num('X-RateLimit-Reset') };
      const text = await res.text(); let body: unknown = text; try { body = text ? JSON.parse(text) : null; } catch { /* keep text */ }
      if (res.ok) return body as T;
      if (res.status === 401 && !this.o.apiKey && !refreshed) { this.token = null; refreshed = true; continue; }
      if ([429, 502, 503, 504].includes(res.status) && attempt < this.o.maxRetries) {
        const after = num('Retry-After'); await this.sleep(Math.min(this.o.maxRetryWaitMs, after !== null ? after * 1000 : 500 * 2 ** attempt)); continue;
      }
      const e = (body as { error?: { message?: unknown } | string } | null)?.error; const m = typeof e === 'string' ? e : Array.isArray(e?.message) ? (e.message as unknown[]).join('; ') : typeof e?.message === 'string' ? e.message : `HTTP ${res.status}`;
      throw new XerpError(res.status, m, body, res.headers.get('X-Request-Id') ?? undefined);
    }
  }
  get<T = unknown>(path: string, query?: Query) { return this.request<T>('GET', path, { query }); }
  post<T = unknown>(path: string, body?: unknown, query?: Query) { return this.request<T>('POST', path, { body: body ?? {}, query }); }
  put<T = unknown>(path: string, body?: unknown, query?: Query) { return this.request<T>('PUT', path, { body: body ?? {}, query }); }
  delete<T = unknown>(path: string, query?: Query) { return this.request<T>('DELETE', path, { query }); }
  /** Who am I: the principal, company and scopes behind the credentials. */
  whoami() { return this.get<{ principal: 'user' | 'api_client'; id: string; name: string; companyId: string | null; scopes?: string[]; apiVersion: string }>('/public/whoami'); }
  /** Follows `nextCursor` pages of endpoints that return `{ items, nextCursor }`. */
  async *paginate<T>(path: string, query: Query = {}): AsyncGenerator<T> {
    let cursor: string | null | undefined;
    do { const page = await this.get<{ items: T[]; nextCursor: string | null }>(path, { ...query, ...(cursor ? { cursor } : {}) }); for (const i of page.items) yield i; cursor = page.nextCursor; } while (cursor);
  }
}
