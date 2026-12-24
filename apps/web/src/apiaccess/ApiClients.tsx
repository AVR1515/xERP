import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const SUGGESTED = ['gl.chart.read', 'gl.journals.read', 'ar.documents.read', 'ap.documents.read', 'md.parties.read', 'inv.moves.read', 'sales.orders.read', 'sales.orders.manage'];

export function ApiClientsPage() {
  const { t } = useI18n(); const qc = useQueryClient(); const { companyId } = useSession(); const [err, setErr] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['api-clients', companyId], enabled: !!companyId, queryFn: () => request<Row[]>('GET', '/api/v1/integrations/api-clients') });
  const [f, setF] = useState<{ name: string; scopes: string; rate: string } | null>(null); const [secret, setSecret] = useState<Row | null>(null); const [usage, setUsage] = useState<{ row: Row; data: Row } | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { const r = await fn(); await qc.invalidateQueries({ queryKey: ['api-clients'] }); return r; } catch (e) { setErr((e as Error).message); return undefined; } };
  const create = async () => { if (!f) return; const r = await run(() => request<Row>('POST', '/api/v1/integrations/api-clients', { name: f.name, scopes: f.scopes.split(/[\s,]+/).filter(Boolean), rateLimitPerMin: Number(f.rate) || 600 })); if (r) { setF(null); setSecret(r as Row); } };
  return (
    <div className="page">
      <h1>{t(k('apic.title'))}</h1><p className="muted">{t(k('apic.help'))}</p>
      {err && <div className="alert alert-error">{err}</div>}
      <div style={{ margin: '12px 0' }}><button className="btn btn-primary" onClick={() => setF({ name: '', scopes: 'gl.chart.read', rate: '600' })}>{t(k('apic.new'))}</button></div>
      <DataTable rows={list.data ?? []} rowKey={(r) => s(r.id)} exportName="api-clients" columns={[{ id: 'n', header: t(k('apic.name')), value: (r) => s(r.name) }, { id: 'c', header: 'Client ID', value: (r) => s(r.clientId) }, { id: 'k', header: t(k('apic.secret')), value: (r) => s(r.secretHint) }, { id: 's', header: t(k('apic.scopes')), value: (r) => (r.scopes as string[]).join(', ') }, { id: 'r', header: t(k('apic.rate')), value: (r) => s(r.rateLimitPerMin), align: 'right' },
        { id: 'u', header: t(k('apic.lastUsed')), value: (r) => s(r.lastUsedAt).slice(0, 16).replace('T', ' ') }, { id: 'st', header: t(k('prj.status')), value: (r) => s(r.status), render: (r) => <span style={{ color: r.status === 'active' ? '#1b6e3c' : '#6b7280' }}>{s(r.status)}</span> },
        { id: 'a', header: '', value: () => '', render: (r) => <span style={{ display: 'flex', gap: 10 }}>
          <button className="btn-link" onClick={async () => { const d = await run(() => request<Row>('GET', `/api/v1/integrations/api-clients/${s(r.id)}/usage?days=30`)); if (d) setUsage({ row: r, data: d as Row }); }}>{t(k('apic.usage'))}</button>
          {r.status === 'active' && <button className="btn-link" onClick={async () => { if (window.confirm(t(k('apic.rotate.confirm')))) { const x = await run(() => request<Row>('POST', `/api/v1/integrations/api-clients/${s(r.id)}/rotate`)); if (x) setSecret(x as Row); } }}>{t(k('apic.rotate'))}</button>}
          {r.status === 'active' && <button className="btn-link" onClick={() => { if (window.confirm(t(k('apic.revoke.confirm')))) void run(() => request('POST', `/api/v1/integrations/api-clients/${s(r.id)}/revoke`)); }}>{t(k('apic.revoke'))}</button>}</span> }]} />
      {f && <Modal title={t(k('apic.new'))} onClose={() => setF(null)}>
        <TextField label={t(k('apic.name'))} value={f.name} onChange={(v) => setF({ ...f, name: v })} /><TextField label={t(k('apic.scopes'))} value={f.scopes} onChange={(v) => setF({ ...f, scopes: v })} hint={SUGGESTED.join(', ')} /><TextField label={t(k('apic.rate'))} value={f.rate} onChange={(v) => setF({ ...f, rate: v })} />
        <button className="btn btn-primary" onClick={() => void create()}>{t(k('apic.create'))}</button></Modal>}
      {secret && <Modal title={t(k('apic.secret.title'))} onClose={() => setSecret(null)}>
        <p className="alert alert-error">{t(k('apic.secret.once'))}</p><p><strong>Client ID</strong><br /><code>{s(secret.clientId)}</code></p><p><strong>{t(k('apic.secret'))}</strong><br /><code style={{ wordBreak: 'break-all' }}>{s(secret.clientSecret)}</code></p>
        <p className="muted">Authorization: Bearer {s(secret.clientSecret).slice(0, 7)}… · POST /api/v1/oauth/token</p></Modal>}
      {usage && <Modal title={`${s(usage.row.name)} · ${t(k('apic.usage'))}`} onClose={() => setUsage(null)}>
        <p>{t(k('apic.total'))}: <strong>{s(usage.data.totalRequests)}</strong> · {t(k('apic.limited'))}: <strong>{s(usage.data.totalRateLimited)}</strong></p>
        <DataTable rows={(usage.data.days as Row[]) ?? []} rowKey={(r) => s(r.day)} exportName="api-usage" columns={[{ id: 'd', header: t(k('apic.day')), value: (r) => s(r.day) }, { id: 'q', header: t(k('apic.requests')), value: (r) => s(r.requests), align: 'right' }, { id: 'l', header: t(k('apic.limited')), value: (r) => s(r.rate_limited), align: 'right' }]} /></Modal>}
    </div>
  );
}
