#!/usr/bin/env node
// Vendor-side licence tooling. Run on the vendor's machine only: the private key must never ship with the product.
//   node scripts/license-tool.mjs keygen <dir>
//   node scripts/license-tool.mjs sign <private.pem> --customer "ACME" --modules gl,ap,ar --users 50 --companies 3 --expires 2027-12-31 [--grace 30] [--id LIC-001]
//   node scripts/license-tool.mjs inspect <license> <public.pem>
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (n, d) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : d; };
const b64u = (b) => Buffer.from(b).toString('base64url');

if (cmd === 'keygen') {
  const dir = rest[0] ?? '.';
  mkdirSync(dir, { recursive: true });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(join(dir, 'license-private.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(join(dir, 'license-public.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
  console.log(`Wrote ${dir}/license-private.pem (keep secret) and ${dir}/license-public.pem (ship with the product: LICENSE_PUBLIC_KEY_FILE).`);
} else if (cmd === 'sign') {
  const key = createPrivateKey(readFileSync(rest[0], 'utf8'));
  const today = new Date().toISOString().slice(0, 10);
  const payload = {
    v: 1, id: flag('id', `LIC-${randomUUID().slice(0, 8).toUpperCase()}`), customer: flag('customer'),
    modules: (flag('modules', '') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    maxUsers: Number(flag('users', '10')), maxCompanies: Number(flag('companies', '1')),
    issuedAt: today, expiresAt: flag('expires'), graceDays: Number(flag('grace', '30')),
  };
  if (!payload.customer || !/^\d{4}-\d{2}-\d{2}$/.test(payload.expiresAt ?? '')) { console.error('--customer and --expires YYYY-MM-DD are required'); process.exit(1); }
  const body = b64u(JSON.stringify(payload));
  console.log(`${body}.${b64u(sign(null, Buffer.from(body), key))}`);
} else if (cmd === 'inspect') {
  const [body, sig] = readFileSync(rest[0], 'utf8').trim().split('.');
  const ok = verify(null, Buffer.from(body), createPublicKey(readFileSync(rest[1], 'utf8')), Buffer.from(sig, 'base64url'));
  console.log(ok ? 'signature OK' : 'signature INVALID');
  console.log(JSON.stringify(JSON.parse(Buffer.from(body, 'base64url').toString()), null, 2));
} else {
  console.error('usage: license-tool.mjs keygen <dir> | sign <private.pem> --customer … --expires … | inspect <file> <public.pem>');
  process.exit(1);
}
