import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const when = (v: unknown) => s(v).slice(0, 16).replace('T', ' ');
const color = (st: string) => (['delivered', 'active'].includes(st) ? '#1b6e3c' : ['failed', 'inactive'].includes(st) ? '#b42318' : '#b54708');
const TYPES = ['s3', 'smtp', 'shopify', 'woocommerce'];

export function IntegrationsPage() {
  const { t } = useI18n(); const qc = useQueryClient(); const { companyId } = useSession(); const [tab, setTab] = useState<'webhooks' | 'deliveries' | 'connections'>('webhooks'); const [err, setErr] = useState<string | null>(null); const [info, setInfo] = useState<string | null>(null);
  const get = (key: string, path: string, on: boolean) => useQuery({ queryKey: [key, companyId], enabled: !!companyId && on, queryFn: () => request<Row[]>('GET', path) });
  const hooks = get('int-h', '/api/v1/integrations/webhooks', tab === 'webhooks'); const dels = get('int-d', '/api/v1/integrations/webhooks/deliveries?limit=100', tab === 'deliveries'); const conns = get('int-c', '/api/v1/integrations/connections', tab === 'connections'); const catalog = get('int-e', '/api/v1/integrations/webhooks/events', tab === 'webhooks');
  const [hf, setHf] = useState<Record<string, string> | null>(null); const [cf, setCf] = useState<Record<string, string> | null>(null); const [secret, setSecret] = useState<{ label: string; value: string; note?: string } | null>(null);
  const run = async <T,>(fn: () => Promise<T>) => { setErr(null); setInfo(null); try { const r = await fn(); await qc.invalidateQueries(); return r; } catch (e) { setErr((e as Error).message); return undefined; } };
  const saveHook = async () => { if (!hf) return; const r = await run(() => request<Row>('POST', '/api/v1/integrations/webhooks', { name: hf.name, url: hf.url, events: hf.events!.split(/[\s,]+/).filter(Boolean) })); if (r) { setHf(null); setSecret({ label: t(k('int.signing')), value: s(r.secret), note: s(r.notice) }); } };
  const saveConn = async () => { if (!cf) return; const t0 = cf.type!; const config: Row = t0 === 's3' ? { endpoint: cf.endpoint, region: cf.region, bucket: cf.bucket, accessKeyId: cf.accessKeyId, ...(cf.prefix ? { prefix: cf.prefix } : {}) } : t0 === 'smtp' ? { host: cf.host, port: Number(cf.port), from: cf.from, ...(cf.user ? { user: cf.user } : {}) } : { defaultCustomerId: cf.defaultCustomerId };
    const r = await run(() => request<Row>('POST', '/api/v1/integrations/connections', { type: t0, name: cf.name, config, ...(cf.secret ? { secret: cf.secret } : {}) })); if (r) { setCf(null); if (r.sharedSecret) setSecret({ label: t(k('int.shared')), value: s(r.sharedSecret), note: `${s(r.notice)} URL: ${s(r.inboundPath)}` }); } };
  return (
    <div className="page">
      <h1>{t(k('int.title'))}</h1>
      <div className="tabs">{(['webhooks', 'deliveries', 'connections'] as const).map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => { setTab(x); setErr(null); setInfo(null); }}>{t(k(`int.tab.${x}`))}</button>)}</div>
      {err && <div className="alert alert-error">{err}</div>}{info && <div className="alert">{info}</div>}
      {tab === 'webhooks' && <>
        <p className="muted">{t(k('int.hooks.help'))}</p><div style={{ margin: '12px 0' }}><button className="btn btn-primary" onClick={() => setHf({ name: '', url: 'https://', events: '*' })}>{t(k('int.hook.new'))}</button></div>
        <DataTable rows={hooks.data ?? []} rowKey={(r) => s(r.id)} exportName="webhooks" columns={[{ id: 'n', header: t(k('apic.name')), value: (r) => s(r.name) }, { id: 'u', header: 'URL', value: (r) => s(r.url) }, { id: 'e', header: t(k('int.events')), value: (r) => (r.events as string[]).join(', ') }, { id: 'p', header: t(k('int.pending')), value: (r) => s(r.pending), align: 'right' }, { id: 'f', header: t(k('int.failed')), value: (r) => s(r.failed), align: 'right' },
          { id: 's', header: t(k('prj.status')), value: (r) => (r.active ? 'active' : 'inactive'), render: (r) => <span style={{ color: color(r.active ? 'active' : 'inactive') }} title={s(r.disabledReason)}>{r.active ? 'active' : 'inactive'}</span> },
          { id: 'a', header: '', value: () => '', render: (r) => <span style={{ display: 'flex', gap: 10 }}>
            <button className="btn-link" onClick={async () => { const x = await run(() => request<Row>('POST', `/api/v1/integrations/webhooks/${s(r.id)}/test`)); if (x) setInfo(x.ok ? `✓ HTTP ${s(x.status)}` : `✗ ${s(x.error)}`); }}>{t(k('int.test'))}</button>
            <button className="btn-link" onClick={async () => { const x = await run(() => request<Row>('POST', `/api/v1/integrations/webhooks/${s(r.id)}/rotate-secret`)); if (x) setSecret({ label: t(k('int.signing')), value: s(x.secret), note: s(x.notice) }); }}>{t(k('apic.rotate'))}</button>
            <button className="btn-link" onClick={() => void run(() => request('PUT', `/api/v1/integrations/webhooks/${s(r.id)}`, { active: !r.active }))}>{r.active ? t(k('int.disable')) : t(k('int.enable'))}</button>
            <button className="btn-link" onClick={() => { if (window.confirm(t(k('int.delete.confirm')))) void run(() => request('DELETE', `/api/v1/integrations/webhooks/${s(r.id)}`)); }}>{t(k('int.delete'))}</button></span> }]} />
        {(catalog.data ?? []).length > 0 && <p className="muted" style={{ marginTop: 12 }}>{t(k('int.catalog'))}: {(catalog.data ?? []).map((e) => s(e.type)).join(' · ')}</p>}
      </>}
      {tab === 'deliveries' && <DataTable rows={dels.data ?? []} rowKey={(r) => s(r.id)} exportName="webhook-deliveries" columns={[{ id: 'w', header: t(k('edi.when')), value: (r) => when(r.created_at) }, { id: 'h', header: 'Webhook', value: (r) => s(r.endpoint) }, { id: 'e', header: t(k('int.event')), value: (r) => s(r.event_type) }, { id: 's', header: t(k('prj.status')), value: (r) => s(r.status), render: (r) => <span style={{ color: color(s(r.status)) }}>{s(r.status)}</span> }, { id: 'at', header: t(k('int.attempts')), value: (r) => s(r.attempts), align: 'right' }, { id: 'c', header: 'HTTP', value: (r) => s(r.last_status ?? r.last_error) },
        { id: 'a', header: '', value: () => '', render: (r) => (r.status !== 'delivered' ? <button className="btn-link" onClick={() => void run(() => request('POST', `/api/v1/integrations/webhooks/deliveries/${s(r.id)}/redeliver`))}>{t(k('int.redeliver'))}</button> : null) }]} />}
      {tab === 'connections' && <>
        <p className="muted">{t(k('int.conn.help'))}</p><div style={{ margin: '12px 0' }}><button className="btn btn-primary" onClick={() => setCf({ type: 's3', name: '', region: 'us-east-1', port: '587' })}>{t(k('int.conn.new'))}</button></div>
        <DataTable rows={conns.data ?? []} rowKey={(r) => s(r.id)} exportName="connections" columns={[{ id: 'n', header: t(k('apic.name')), value: (r) => s(r.name) }, { id: 't', header: t(k('grc.type')), value: (r) => s(r.type) }, { id: 'st', header: t(k('prj.status')), value: (r) => s(r.status), render: (r) => <span style={{ color: color(s(r.status)) }}>{s(r.status)}</span> },
          { id: 'l', header: t(k('int.lastTest')), value: (r) => s(r.lastTestMessage), render: (r) => (r.lastTestAt ? <span style={{ color: r.lastTestOk ? '#1b6e3c' : '#b42318' }}>{r.lastTestOk ? '✓' : '✗'} {s(r.lastTestMessage)}</span> : <span className="muted">—</span>) },
          { id: 'a', header: '', value: () => '', render: (r) => <span style={{ display: 'flex', gap: 10 }}><button className="btn-link" onClick={async () => { const x = await run(() => request<Row>('POST', `/api/v1/integrations/connections/${s(r.id)}/test`)); if (x) setInfo(`${x.ok ? '✓' : '✗'} ${s(x.message)}`); }}>{t(k('int.test'))}</button><button className="btn-link" onClick={() => { if (window.confirm(t(k('int.delete.confirm')))) void run(() => request('DELETE', `/api/v1/integrations/connections/${s(r.id)}`)); }}>{t(k('int.delete'))}</button></span> }]} />
      </>}
      {hf && <Modal title={t(k('int.hook.new'))} onClose={() => setHf(null)}><TextField label={t(k('apic.name'))} value={hf.name ?? ''} onChange={(v) => setHf({ ...hf, name: v })} /><TextField label="URL (https)" value={hf.url ?? ''} onChange={(v) => setHf({ ...hf, url: v })} /><TextField label={t(k('int.events'))} value={hf.events ?? ''} onChange={(v) => setHf({ ...hf, events: v })} hint="party.*, ar_document.post, *" /><button className="btn btn-primary" onClick={() => void saveHook()}>{t(k('apic.create'))}</button></Modal>}
      {cf && <Modal title={t(k('int.conn.new'))} onClose={() => setCf(null)}>
        <SelectField label={t(k('grc.type'))} value={cf.type ?? ''} onChange={(v) => setCf({ ...cf, type: v })} options={TYPES.map((x) => ({ value: x, label: x }))} /><TextField label={t(k('apic.name'))} value={cf.name ?? ''} onChange={(v) => setCf({ ...cf, name: v })} />
        {cf.type === 's3' && <>{['endpoint', 'region', 'bucket', 'accessKeyId', 'prefix'].map((f) => <TextField key={f} label={f} value={cf[f] ?? ''} onChange={(v) => setCf({ ...cf, [f]: v })} />)}<TextField label={t(k('apic.secret'))} type="password" value={cf.secret ?? ''} onChange={(v) => setCf({ ...cf, secret: v })} /></>}
        {cf.type === 'smtp' && <>{['host', 'port', 'from', 'user'].map((f) => <TextField key={f} label={f} value={cf[f] ?? ''} onChange={(v) => setCf({ ...cf, [f]: v })} />)}<TextField label={t(k('apic.secret'))} type="password" value={cf.secret ?? ''} onChange={(v) => setCf({ ...cf, secret: v })} /></>}
        {(cf.type === 'shopify' || cf.type === 'woocommerce') && <TextField label="defaultCustomerId" value={cf.defaultCustomerId ?? ''} onChange={(v) => setCf({ ...cf, defaultCustomerId: v })} hint={t(k('int.defaultCustomer'))} />}
        <button className="btn btn-primary" onClick={() => void saveConn()}>{t(k('apic.create'))}</button></Modal>}
      {secret && <Modal title={secret.label} onClose={() => setSecret(null)}><p className="alert alert-error">{t(k('apic.secret.once'))}</p><p><code style={{ wordBreak: 'break-all' }}>{secret.value}</code></p>{secret.note && <p className="muted">{secret.note}</p>}</Modal>}
    </div>
  );
}
