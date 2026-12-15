#!/usr/bin/env node
// Seeds demo organisations through the public API. Usage:
//   API=http://localhost:3000 EMAIL=admin@demo.local PASSWORD='...' node scripts/seed-demo.mjs
const API = process.env.API ?? 'http://localhost:3000';
const EMAIL = process.env.EMAIL ?? 'admin@demo.local';
const PASSWORD = process.env.PASSWORD ?? 'Demo-Admin-Pass-1';

async function call(method, path, body, token, company) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(company ? { 'X-Company-Id': company } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

const { accessToken: t } = await call('POST', '/auth/login', { email: EMAIL, password: PASSWORD });
const existing = await call('GET', '/org/companies', null, t);
if (existing.length) { console.log('Companies already exist; nothing to seed.'); process.exit(0); }

const a = await call('POST', '/org/companies', { code: 'CARIBE', name: 'Caribe Distribution, Inc.', timezone: 'America/Puerto_Rico' }, t);
const b = await call('POST', '/org/companies', { code: 'UNIV', name: 'Universidad Metropolitana', timezone: 'America/Puerto_Rico', fiscalYearStartMonth: 7 }, t);
const c = await call('POST', '/org/companies', { code: 'ATLAS', name: 'Atlas Insurance Group', timezone: 'America/New_York' }, t);

const le = await call('POST', '/org/legal-entities', { legalName: 'Caribe Distribution, Inc.', taxId: '66-0123456', state: 'PR' }, t, a.id);
await call('POST', '/org/legal-entities', { legalName: 'Caribe Logistics LLC', taxId: '66-0765432', state: 'PR' }, t, a.id);
for (const [code, name, addr] of [['SJU', 'San Juan Headquarters', 'Ave. Ponce de León 1200, San Juan, PR'], ['PNC', 'Ponce Warehouse', 'Carr. 14 Km 3.2, Ponce, PR'], ['MIA', 'Miami Cross-dock', '8800 NW 25th St, Doral, FL']]) {
  await call('POST', '/org/branches', { code, name, address: addr, legalEntityId: le.id }, t, a.id);
}
const fin = await call('POST', '/org/departments', { code: 'FIN', name: 'Finance' }, t, a.id);
await call('POST', '/org/departments', { code: 'AP', name: 'Accounts Payable', parentId: fin.id }, t, a.id);
await call('POST', '/org/departments', { code: 'AR', name: 'Accounts Receivable', parentId: fin.id }, t, a.id);
await call('POST', '/org/departments', { code: 'OPS', name: 'Operations' }, t, a.id);
await call('POST', '/org/departments', { code: 'HR', name: 'Human Resources' }, t, a.id);
await call('POST', '/org/legal-entities', { legalName: 'Universidad Metropolitana', taxId: '66-0999888', state: 'PR' }, t, b.id);
await call('POST', '/org/legal-entities', { legalName: 'Atlas Insurance Group, Inc.', state: 'NY' }, t, c.id);

const co = await call('GET', '/org/company', null, t, a.id);
await call('PATCH', '/org/company', { name: 'Caribe Distribution, Inc.', baseCurrency: 'USD', version: co.version }, t, a.id);
const role = await call('POST', '/iam/roles', { code: 'org_manager', name: 'Organization manager' }, t);
await call('PUT', `/iam/roles/${role.id}/permissions`, { permissions: ['org.companies.read', 'org.structure.read', 'org.structure.manage'] }, t);
const maria = await call('POST', '/iam/users', { email: 'maria.rivera@caribe.example', fullName: 'María Rivera', password: 'Welcome-To-xERP-1' }, t);
await call('PUT', `/iam/users/${maria.id}/roles`, { assignments: [{ roleId: role.id, companyId: a.id }] }, t);
await fetch(`${API}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'maria.rivera@caribe.example', password: 'wrong' }) });
console.log('Demo data created.');
