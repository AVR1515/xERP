import { useSyncExternalStore } from 'react';

interface Tokens { accessToken: string; refreshToken: string; expiresIn: number }
export interface Me { id: string; email: string; fullName: string; permissions: string[]; twoFactorEnabled?: boolean }
export interface Company { id: string; code: string; name: string; base_currency: string; timezone: string; status: string; version: number }

export interface Prefs { locale: string | null; timezone: string | null }
interface State { me: Me | null; companyId: string | null; ready: boolean; prefs: Prefs }

const ls = typeof localStorage === 'undefined' ? null : localStorage;
const ss = typeof sessionStorage === 'undefined' ? null : sessionStorage;

let access: string | null = null;
let accessExpiresAt = 0;
let state: State = { me: null, companyId: ls?.getItem('xerp.company') ?? null, ready: false, prefs: { locale: ls?.getItem('xerp.locale') ?? null, timezone: null } };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => { state = { ...state, ...patch }; listeners.forEach((l) => l()); };

export const useSession = () => useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => state);

function store(t: Tokens) {
  access = t.accessToken;
  accessExpiresAt = Date.now() + t.expiresIn * 1000;
  ss!.setItem('xerp.refresh', t.refreshToken);
}

let refreshing: Promise<boolean> | null = null;
async function refresh(): Promise<boolean> {
  const rt = ss!.getItem('xerp.refresh');
  if (!rt) return false;
  refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: rt }) })
    .then(async (r) => { if (!r.ok) return false; store(await r.json()); return true; })
    .catch(() => false)
    .finally(() => { refreshing = null; });
  return refreshing;
}

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Authenticated JSON request. Adds the bearer token and the active company, refreshing the token when it is about to expire. */
/** Authenticated request with a binary body and/or response (file upload, download). */
export async function requestBlob(method: string, path: string, body?: Blob): Promise<Response> {
  if (access && accessExpiresAt - Date.now() < 30_000) await refresh();
  const headers: Record<string, string> = {};
  if (access) headers.Authorization = `Bearer ${access}`;
  if (state.companyId) headers['X-Company-Id'] = state.companyId;
  if (body) headers['Content-Type'] = 'application/octet-stream';
  const res = await fetch(path, { method, headers, body });
  if (!res.ok) { let m = res.statusText; try { m = [(await res.json())?.error?.message].flat().join(', ') || m; } catch { /* not JSON */ } throw new ApiError(res.status, m); }
  return res;
}

/** POSTs JSON and returns the file the server answers with (report exports), as a blob plus its suggested file name. */
export async function requestDownload(path: string, body: unknown): Promise<{ blob: Blob; filename: string; truncated: boolean }> {
  if (access && accessExpiresAt - Date.now() < 30_000) await refresh();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (access) headers.Authorization = `Bearer ${access}`;
  if (state.companyId) headers['X-Company-Id'] = state.companyId;
  const res = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) { let m = res.statusText; try { m = [(await res.json())?.error?.message].flat().join(', ') || m; } catch { /* not JSON */ } throw new ApiError(res.status, m); }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'report';
  return { blob: await res.blob(), filename: name, truncated: res.headers.get('X-Report-Truncated') === 'true' };
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (access && accessExpiresAt - Date.now() < 30_000) await refresh();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (access) headers.Authorization = `Bearer ${access}`;
  if (state.companyId) headers['X-Company-Id'] = state.companyId;
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, [json?.error?.message].flat().join(', ') || res.statusText);
  return json as T;
}

export async function refreshMe() { set({ me: await request<Me>('GET', '/api/v1/auth/me') }); }

export async function loadMe() {
  try {
    if (!access && !(await refresh())) return set({ ready: true });
    const me = await request<Me>('GET', '/api/v1/auth/me');
    const prefs = await request<Prefs>('GET', '/api/v1/locale/preferences');
    if (prefs.locale) ls?.setItem('xerp.locale', prefs.locale);
    set({ me, ready: true, prefs: { locale: prefs.locale ?? state.prefs.locale, timezone: prefs.timezone } });
    await ensureCompany();
  } catch {
    set({ me: null, ready: true });
  }
}

export async function ensureCompany() {
  const companies = await request<Company[]>('GET', '/api/v1/org/companies');
  const valid = companies.find((c) => c.id === state.companyId) ?? companies.find((c) => c.status === 'active');
  setCompany(valid?.id ?? null);
}

export function setCompany(id: string | null) {
  if (id) ls?.setItem('xerp.company', id); else ls?.removeItem('xerp.company');
  set({ companyId: id });
}

export interface LoginResult { mfaToken?: string }
export interface AuthProvider { id: string; type: 'oidc' | 'ldap' | 'saml'; name: string }

async function post(path: string, body: unknown) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, json?.error?.message ?? 'Unable to sign in');
  return json;
}

async function accept(json: { mfaRequired?: boolean; mfaToken?: string }): Promise<LoginResult> {
  if (json.mfaRequired) return { mfaToken: json.mfaToken };
  store(json as unknown as Tokens);
  await loadMe();
  return {};
}

/** Password sign-in. Resolves with an `mfaToken` when a second factor is still required. */
export const login = async (email: string, password: string) => accept(await post('/api/v1/auth/login', { email, password }));
export const loginMfa = async (mfaToken: string, input: { code?: string; recoveryCode?: string }) => accept(await post('/api/v1/auth/login/mfa', { mfaToken, ...input }));
export const ldapLogin = async (providerId: string, username: string, password: string) => accept(await post('/api/v1/auth/ldap/login', { providerId, username, password }));
export const redeemSsoCode = async (code: string) => accept(await post('/api/v1/auth/sso/exchange', { code }));
export const listProviders = async (): Promise<AuthProvider[]> => (await fetch('/api/v1/auth/providers')).json();

export async function logout() {
  const rt = ss!.getItem('xerp.refresh');
  if (rt) await fetch('/api/v1/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: rt }) }).catch(() => undefined);
  access = null;
  ss!.removeItem('xerp.refresh');
  set({ me: null });
}

/** Changes the interface language; saved to the user's profile when signed in. */
export async function setLocale(locale: string) {
  ls?.setItem('xerp.locale', locale);
  set({ prefs: { ...state.prefs, locale } });
  if (state.me) await request('PATCH', '/api/v1/locale/preferences', { locale }).catch(() => undefined);
}
