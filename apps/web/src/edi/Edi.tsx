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
const useGet = <T,>(key: string, path: string) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) }); };
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const DOCS = ['850', '810', '856'];

export function EdiPage() {
  const { t } = useI18n(); const qc = useQueryClient(); const [tab, setTab] = useState<'partners' | 'messages' | 'inbound'>('partners'); const [err, setErr] = useState<string | null>(null);
  const partners = useGet<Row[]>('edi-p', '/api/v1/edi/partners'); const messages = useGet<Row[]>('edi-m', '/api/v1/edi/messages'); const parties = useGet<Row[]>('edi-parties', '/api/v1/parties');
  const [f, setF] = useState<Record<string, string> | null>(null); const [content, setContent] = useState(''); const [result, setResult] = useState<unknown>(null); const [view, setView] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { const r = await fn(); await qc.invalidateQueries(); return r; } catch (e) { setErr((e as Error).message); return undefined; } };
  const save = async () => { if (!f) return; const ok = await run(() => request('PUT', '/api/v1/edi/partners', { partyId: f.partyId, role: f.role, isaId: f.isaId, ourId: f.ourId, usage: f.usage, docTypes: DOCS.filter((d) => f[`d${d}`] === '1') })); if (ok) setF(null); };
  return (
    <div className="page">
      <h1>{t(k('edi.title'))}</h1>
      <div className="tabs">{(['partners', 'messages', 'inbound'] as const).map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => { setTab(x); setErr(null); }}>{t(k(`edi.tab.${x}`))}</button>)}</div>
      {err && <div className="alert alert-error">{err}</div>}
      {tab === 'partners' && <>
        <div style={{ margin: '12px 0' }}><button className="btn btn-primary" onClick={() => setF({ partyId: '', role: 'customer', isaId: '', ourId: '', usage: 'T', d850: '1', d810: '1', d856: '1' })}>{t(k('edi.partner.new'))}</button></div>
        <DataTable rows={partners.data ?? []} rowKey={(r) => s(r.id)} exportName="edi-partners" columns={[{ id: 'n', header: t(k('edi.partner')), value: (r) => s(r.party_name) }, { id: 'r', header: t(k('edi.role')), value: (r) => s(r.role) }, { id: 'i', header: t(k('edi.isa')), value: (r) => `${s(r.isa_qualifier)}:${s(r.isa_id)}` }, { id: 'o', header: t(k('edi.ours')), value: (r) => `${s(r.our_qualifier)}:${s(r.our_id)}` }, { id: 'd', header: t(k('edi.docs')), value: (r) => (r.doc_types as string[]).join(', ') }, { id: 'u', header: t(k('edi.usage')), value: (r) => (r.usage === 'P' ? t(k('edi.production')) : t(k('edi.test'))) }]} />
      </>}
      {tab === 'messages' && <DataTable rows={messages.data ?? []} rowKey={(r) => s(r.id)} exportName="edi-messages" columns={[{ id: 'w', header: t(k('edi.when')), value: (r) => s(r.created_at).slice(0, 16).replace('T', ' ') }, { id: 'dir', header: '↔', value: (r) => (r.direction === 'in' ? '← in' : 'out →') }, { id: 'd', header: t(k('edi.doc')), value: (r) => `EDI ${s(r.doc_type)}` }, { id: 'p', header: t(k('edi.partner')), value: (r) => s(r.partner) }, { id: 'c', header: t(k('edi.control')), value: (r) => s(r.control_number), align: 'right' }, { id: 'r', header: t(k('edi.ref')), value: (r) => s(r.ref_number) },
        { id: 's', header: t(k('prj.status')), value: (r) => s(r.status), render: (r) => <span style={{ color: ['error', 'rejected'].includes(s(r.status)) ? '#b42318' : ['processed', 'acknowledged'].includes(s(r.status)) ? '#1b6e3c' : undefined }}>{s(r.status)}</span> },
        { id: 'a', header: '', value: () => '', render: (r) => <button className="btn-link" onClick={async () => { const m = await run(() => request<Row>('GET', `/api/v1/edi/messages/${s(r.id)}`)); if (m) setView(s((m as Row).payload).replace(/~/g, '~\n')); }}>{t(k('edi.view'))}</button> }]} />}
      {tab === 'inbound' && <div style={{ marginTop: 12 }}>
        <p className="muted">{t(k('edi.inbound.help'))}</p>
        <textarea className="input" style={{ width: '100%', minHeight: 180, fontFamily: 'monospace', fontSize: 12 }} value={content} onChange={(e) => setContent(e.target.value)} placeholder="ISA*00*…" />
        <div style={{ margin: '8px 0' }}><button className="btn btn-primary" disabled={!content.trim()} onClick={async () => setResult(await run(() => request('POST', '/api/v1/edi/inbound', { content })))}>{t(k('edi.receive'))}</button></div>
        {result !== null && result !== undefined && <pre className="panel" style={{ padding: 12, fontSize: 12, overflow: 'auto' }}>{JSON.stringify((result as Row).results, null, 2)}</pre>}
      </div>}
      {f && <Modal title={t(k('edi.partner.new'))} onClose={() => setF(null)}>
        <SelectField label={t(k('edi.role'))} value={f.role ?? ''} onChange={(v) => setF({ ...f, role: v, partyId: '' })} options={['customer', 'supplier'].map((x) => ({ value: x, label: x }))} />
        <SelectField label={t(k('edi.partner'))} value={f.partyId ?? ''} onChange={(v) => setF({ ...f, partyId: v })} options={[{ value: '', label: '—' }, ...(parties.data ?? []).filter((p) => (f.role === 'customer' ? p.is_customer : p.is_supplier)).map((p) => ({ value: s(p.id), label: `${s(p.code)} · ${s(p.legal_name)}` }))]} />
        <TextField label={t(k('edi.isa'))} value={f.isaId ?? ''} onChange={(v) => setF({ ...f, isaId: v })} hint="≤ 15" /><TextField label={t(k('edi.ours'))} value={f.ourId ?? ''} onChange={(v) => setF({ ...f, ourId: v })} hint="≤ 15" />
        <SelectField label={t(k('edi.usage'))} value={f.usage ?? 'T'} onChange={(v) => setF({ ...f, usage: v })} options={[{ value: 'T', label: t(k('edi.test')) }, { value: 'P', label: t(k('edi.production')) }]} />
        <div style={{ display: 'flex', gap: 14, margin: '8px 0' }}>{DOCS.filter((d) => f.role === 'customer' || d === '850').map((d) => <label key={d}><input type="checkbox" checked={f[`d${d}`] === '1'} onChange={(e) => setF({ ...f, [`d${d}`]: e.target.checked ? '1' : '0' })} /> EDI {d}</label>)}</div>
        <button className="btn btn-primary" onClick={() => void save()}>{t(k('grc.save'))}</button></Modal>}
      {view && <Modal title="X12" onClose={() => setView(null)} wide><pre style={{ fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{view}</pre></Modal>}
    </div>
  );
}
