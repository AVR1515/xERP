import { useSyncExternalStore } from 'react';

interface Tokens { accessToken: string; refreshToken: string; expiresIn: number }
export interface Me { id: string; email: string; fullName: string; permissions: string[] }
export interface Company { id: string; code: string; name: string; base_currency: string; timezone: string; status: string; version: number }

interface State { me: Me | null; companyId: string | null; ready: boolean }

let access: string | null = null;
let accessExpiresAt = 0;
let state: State = { me: null, companyId: localStorage.getItem('xerp.company'), ready: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => { state = { ...state, ...patch }; listeners.forEach((l) => l()); };

export const useSession = () => useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => state);

function store(t: Tokens) {
  access = t.accessToken;
  accessExpiresAt = Date.now() + t.expiresIn * 1000;
  sessionStorage.setItem('xerp.refresh', t.refreshToken);
}

let refreshing: Promise<boolean> | null = null;
async function refresh(): Promise<boolean> {
  const rt = sessionStorage.getItem('xerp.refresh');
  if (!rt) return false;
  refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: rt }) })
    .then(async (r) => { if (!r.ok) return false; store(await r.json()); return true; })
    .catch(() => false)
    .finally(() => { refreshing = null; });
  return refreshing;
}

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

/** Authenticated JSON request. Adds the bearer token and the active company, refreshing the token when it is about to expire. */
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

export async function loadMe() {
  try {
    if (!access && !(await refresh())) return set({ ready: true });
    const me = await request<Me>('GET', '/api/v1/auth/me');
    set({ me, ready: true });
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
  if (id) localStorage.setItem('xerp.company', id); else localStorage.removeItem('xerp.company');
  set({ companyId: id });
}

export async function login(email: string, password: string) {
  const res = await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, json?.error?.message ?? 'Unable to sign in');
  store(json);
  await loadMe();
}

export async function logout() {
  const rt = sessionStorage.getItem('xerp.refresh');
  if (rt) await fetch('/api/v1/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: rt }) }).catch(() => undefined);
  access = null;
  sessionStorage.removeItem('xerp.refresh');
  set({ me: null });
}
