import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };
function useAct() {
  const qc = useQueryClient(); const [bad, setBad] = useState<string | null>(null);
  return { bad, act: async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); return true; } catch (e) { setBad((e as Error).message); return false; } } };
}
const slaColor = (s: string) => (s === 'breached' || s === 'met_late' ? '#a1262b' : s === 'at_risk' ? '#b26a00' : s === 'met' ? '#2e7d32' : undefined);
const dt = (v: string | null) => (v ? new Date(v).toLocaleString() : '—');

interface Ticket { id: string; number: string; subject: string; status: string; priority: string; customer: string; in_warranty: boolean; responseSla: string; resolveSla: string; resolve_due_at: string; category: string | null }
interface Detail extends Ticket { description: string | null; resolution: string | null; response_due_at: string; first_response_at: string | null; comments: { seq: string; body: string; internal: boolean; author_name: string; created_at: string }[] }
interface Party { id: string; legal_name: string; is_customer: boolean }
interface Article { id: string; number: string; title: string; category: string | null; status: string; views: number; helpful: number; not_helpful: number }
interface Warranty { id: string; number: string; customer: string; sku: string; serial_no: string | null; ends_on: string; months: number; status: string; covered: boolean }
interface Summary { open: number; breached: number; atRisk: number; resolveCompliance: string | null; responseCompliance: string | null; avgResolutionHours: number | null; inWarranty: number; byPriority: Record<string, number> }

function TicketModal({ id, can, onClose }: { id: string; can: boolean; onClose: () => void }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const d = useGet<Detail>('svc-ticket', `/api/v1/svc/tickets/${id}`); const arts = useGet<Article[]>('svc-kb-sug', '/api/v1/svc/articles?status=published');
  const [body, setBody] = useState(''); const [internal, setInternal] = useState(false); const [res, setRes] = useState(''); const [art, setArt] = useState(''); const tk = d.data;
  const st = (status: string, extra: object = {}) => void act(() => request('POST', `/api/v1/svc/tickets/${id}/status`, { status, ...extra }));
  return (
    <Modal title={`${tk?.number ?? ''} · ${tk?.subject ?? ''}`} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      {tk && <><p className="muted">{tk.customer} · {t(k(`svc.pr.${tk.priority}`))} · {t(k(`svc.st.${tk.status}`))}{tk.in_warranty ? ` · ${t('svc.inWarranty')}` : ''}</p>
        <p>{t('svc.response')}: <strong style={{ color: slaColor(tk.responseSla) }}>{t(k(`svc.sla.${tk.responseSla}`))}</strong> ({dt(tk.response_due_at)}) · {t('svc.resolution')}: <strong style={{ color: slaColor(tk.resolveSla) }}>{t(k(`svc.sla.${tk.resolveSla}`))}</strong> ({dt(tk.resolve_due_at)})</p>
        {tk.description && <p>{tk.description}</p>}{tk.resolution && <p><strong>{t('svc.resolutionText')}:</strong> {tk.resolution}</p>}</>}
      <h3>{t('svc.conversation')}</h3>
      <ul>{(tk?.comments ?? []).map((c) => <li key={c.seq} style={{ background: c.internal ? '#fff8e5' : undefined, padding: 4 }}><strong>{c.author_name}</strong> <span className="muted">{dt(c.created_at)}{c.internal ? ` · ${t('svc.internal')}` : ''}</span><br />{c.body}</li>)}</ul>
      {can && tk && tk.status !== 'closed' && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}><TextField label={t('svc.reply')} value={body} onChange={setBody} /><label><input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> {t('svc.internal')}</label><button className="btn" disabled={!body} onClick={() => void act(async () => { await request('POST', `/api/v1/svc/tickets/${id}/comments`, { body, internal }); setBody(''); })}>{t('svc.send')}</button></div>}
      {can && tk && !['resolved', 'closed'].includes(tk.status) && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 12, flexWrap: 'wrap' }}>
        {tk.status === 'waiting_customer' ? <button className="btn" onClick={() => st('open')}>{t('svc.resume')}</button> : <button className="btn" onClick={() => st('waiting_customer')}>{t('svc.pause')}</button>}
        <TextField label={t('svc.resolutionText')} value={res} onChange={setRes} /><SelectField label={t('svc.article')} value={art} onChange={setArt} options={[{ value: '', label: '—' }, ...(arts.data ?? []).map((a) => ({ value: a.id, label: `${a.number} ${a.title}` }))]} />
        <button className="btn btn-primary" disabled={!res} onClick={() => st('resolved', { resolution: res, ...(art ? { articleId: art } : {}) })}>{t('svc.resolve')}</button></div>}
      {can && tk?.status === 'resolved' && <div style={{ marginTop: 12, display: 'flex', gap: 8 }}><button className="btn btn-primary" onClick={() => st('closed')}>{t('svc.close')}</button><button className="btn" onClick={() => st('open')}>{t('svc.reopen')}</button></div>}
    </Modal>
  );
}

function Tickets({ can }: { can: boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const sum = useGet<Summary>('svc-sum', '/api/v1/svc/summary'); const list = useGet<Ticket[]>('svc-tickets', '/api/v1/svc/tickets'); const parties = useGet<Party[]>('svc-parties', '/api/v1/parties?kind=customer');
  const [f, setF] = useState({ subject: '', party: '', priority: 'normal' }); const [open, setOpen] = useState<string | null>(null); const s = sum.data;
  const cards = s ? [[t('svc.openTickets'), String(s.open)], [t('svc.breached'), String(s.breached)], [t('svc.atRisk'), String(s.atRisk)], [t('svc.respCompliance'), s.responseCompliance ? `${s.responseCompliance}%` : '—'], [t('svc.resolveCompliance'), s.resolveCompliance ? `${s.resolveCompliance}%` : '—'], [t('svc.avgHours'), s.avgResolutionHours === null ? '—' : `${s.avgResolutionHours} h`]] : [];
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>{cards.map(([l, v]) => <div key={l} className="panel" style={{ padding: '10px 16px', minWidth: 130 }}><div className="muted" style={{ fontSize: 12 }}>{l}</div><div style={{ fontSize: 22, fontWeight: 600 }}>{v}</div></div>)}</div>
      {can && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div className="panel-head"><h2>{t('svc.newTicket')}</h2></div><div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
        <TextField label={t('crm.subject')} value={f.subject} onChange={(v) => setF({ ...f, subject: v })} /><SelectField label={t('crm.customer')} value={f.party} onChange={(v) => setF({ ...f, party: v })} options={[{ value: '', label: '—' }, ...(parties.data ?? []).filter((p) => p.is_customer).map((p) => ({ value: p.id, label: p.legal_name }))]} />
        <SelectField label={t('svc.priority')} value={f.priority} onChange={(v) => setF({ ...f, priority: v })} options={['low', 'normal', 'high', 'urgent'].map((x) => ({ value: x, label: t(k(`svc.pr.${x}`)) }))} />
        <button className="btn btn-primary" disabled={!f.subject || !f.party} onClick={() => void act(async () => { const r = await request<{ id: string }>('POST', '/api/v1/svc/tickets', { subject: f.subject, partyId: f.party, priority: f.priority }); setF({ ...f, subject: '' }); setOpen(r.id); })}>{t('tms.create')}</button></div></section>}
      <DataTable rows={list.data ?? []} rowKey={(r) => r.id} exportName="tickets" columns={[{ id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> }, { id: 's', header: t('crm.subject'), value: (r) => r.subject }, { id: 'c', header: t('crm.customer'), value: (r) => r.customer }, { id: 'p', header: t('svc.priority'), value: (r) => r.priority, format: (r) => t(k(`svc.pr.${r.priority}`)) }, { id: 't', header: t('hcm.status'), value: (r) => r.status, format: (r) => t(k(`svc.st.${r.status}`)) },
        { id: 'w', header: t('svc.warranty'), value: (r) => (r.in_warranty ? 1 : 0), format: (r) => (r.in_warranty ? '✓' : '') }, { id: 'a', header: 'SLA', value: (r) => r.resolveSla, render: (r) => <span style={{ color: slaColor(r.resolveSla) }}>{t(k(`svc.sla.${r.resolveSla}`))}</span> }, { id: 'd', header: t('svc.due'), value: (r) => r.resolve_due_at, format: (r) => dt(r.resolve_due_at) }]} />
      {open && <TicketModal id={open} can={can} onClose={() => setOpen(null)} />}
    </>
  );
}

function Kb({ can }: { can: boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const [q, setQ] = useState(''); const list = useGet<Article[]>('svc-kb', `/api/v1/svc/articles${q ? `?q=${encodeURIComponent(q)}` : ''}`); const [f, setF] = useState({ title: '', body: '', category: '' });
  const [view, setView] = useState<{ title: string; body: string; id: string } | null>(null);
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <TextField label={t('svc.search')} value={q} onChange={setQ} />
      <DataTable rows={list.data ?? []} rowKey={(a) => a.id} exportName="articles" columns={[{ id: 'n', header: '#', value: (a) => a.number }, { id: 't', header: t('svc.title'), value: (a) => a.title, render: (a) => <button className="btn-link" onClick={() => void act(async () => { const r = await request<{ title: string; body: string; id: string }>('GET', `/api/v1/svc/articles/${a.id}`); setView(r); })}>{a.title}</button> }, { id: 'c', header: t('svc.category'), value: (a) => a.category ?? '' }, { id: 's', header: t('hcm.status'), value: (a) => a.status, format: (a) => t(k(`svc.as.${a.status}`)) }, { id: 'v', header: t('svc.views'), value: (a) => a.views, align: 'right' }, { id: 'h', header: t('svc.helpful'), value: (a) => a.helpful, format: (a) => `${a.helpful} / ${a.not_helpful}`, align: 'right' },
        { id: 'x', header: '', value: () => '', render: (a) => can && a.status === 'draft' ? <button className="btn-link" onClick={() => void act(() => request('PUT', `/api/v1/svc/articles/${a.id}`, { status: 'published' }))}>{t('svc.publish')}</button> : null }]} />
      {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8, flexWrap: 'wrap' }}><TextField label={t('svc.title')} value={f.title} onChange={(v) => setF({ ...f, title: v })} /><TextField label={t('svc.content')} value={f.body} onChange={(v) => setF({ ...f, body: v })} /><TextField label={t('svc.category')} value={f.category} onChange={(v) => setF({ ...f, category: v })} /><button className="btn btn-primary" disabled={!f.title || !f.body} onClick={() => void act(async () => { await request('POST', '/api/v1/svc/articles', { title: f.title, body: f.body, category: f.category || null, publish: true }); setF({ title: '', body: '', category: '' }); })}>{t('svc.publish')}</button></div>}
      {view && <Modal title={view.title} onClose={() => setView(null)}><p style={{ whiteSpace: 'pre-wrap' }}>{view.body}</p>{can && <div style={{ display: 'flex', gap: 8 }}><button className="btn" onClick={() => void act(() => request('POST', `/api/v1/svc/articles/${view.id}/rate`, { helpful: true }))}>👍 {t('svc.helpfulYes')}</button><button className="btn" onClick={() => void act(() => request('POST', `/api/v1/svc/articles/${view.id}/rate`, { helpful: false }))}>👎 {t('svc.helpfulNo')}</button></div>}</Modal>}
    </>
  );
}

function Warranties({ can }: { can: boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const list = useGet<Warranty[]>('svc-war', '/api/v1/svc/warranties'); const parties = useGet<Party[]>('svc-parties', '/api/v1/parties?kind=customer'); const prods = useGet<{ id: string; sku: string; type: string }[]>('svc-prods', '/api/v1/catalog/products');
  const [f, setF] = useState({ party: '', product: '', serial: '', months: '12' });
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <DataTable rows={list.data ?? []} rowKey={(w) => w.id} exportName="warranties" columns={[{ id: 'n', header: '#', value: (w) => w.number }, { id: 'c', header: t('crm.customer'), value: (w) => w.customer }, { id: 'p', header: 'SKU', value: (w) => w.sku }, { id: 's', header: t('svc.serial'), value: (w) => w.serial_no ?? '' }, { id: 'm', header: t('svc.months'), value: (w) => w.months, align: 'right' }, { id: 'e', header: t('svc.endsOn'), value: (w) => w.ends_on }, { id: 't', header: t('hcm.status'), value: (w) => (w.status === 'void' ? 'void' : w.covered ? 'covered' : 'expired'), format: (w) => t(k(`svc.ws.${w.status === 'void' ? 'void' : w.covered ? 'covered' : 'expired'}`)) }]} />
      {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8, flexWrap: 'wrap' }}><SelectField label={t('crm.customer')} value={f.party} onChange={(v) => setF({ ...f, party: v })} options={[{ value: '', label: '—' }, ...(parties.data ?? []).filter((p) => p.is_customer).map((p) => ({ value: p.id, label: p.legal_name }))]} /><SelectField label={t('mfg.product')} value={f.product} onChange={(v) => setF({ ...f, product: v })} options={[{ value: '', label: '—' }, ...(prods.data ?? []).filter((p) => p.type === 'goods').map((p) => ({ value: p.id, label: p.sku }))]} /><TextField label={t('svc.serial')} value={f.serial} onChange={(v) => setF({ ...f, serial: v })} /><TextField label={t('svc.months')} value={f.months} onChange={(v) => setF({ ...f, months: v })} />
        <button className="btn btn-primary" disabled={!f.party || !f.product} onClick={() => void act(async () => { await request('POST', '/api/v1/svc/warranties', { partyId: f.party, productId: f.product, serialNo: f.serial || null, startsOn: new Date().toISOString().slice(0, 10), months: Number(f.months) }); setF({ ...f, serial: '' }); })}>{t('tms.add')}</button></div>}
    </>
  );
}

function Sla() {
  const { t } = useI18n(); const r = useGet<{ id: string; name: string; is_default: boolean; targets: { priority: string; responseMinutes: number; resolveMinutes: number }[] }[]>('svc-sla', '/api/v1/svc/sla-policies');
  const h = (m: number) => (m >= 1440 ? `${Math.round((m / 1440) * 10) / 10} d` : m >= 60 ? `${Math.round((m / 60) * 10) / 10} h` : `${m} min`);
  return <>{(r.data ?? []).map((p) => <section key={p.id} className="panel" style={{ padding: 16, marginBottom: 12 }}><div className="panel-head"><h2>{p.name}{p.is_default ? ` · ${t('svc.default')}` : ''}</h2></div>
    <DataTable rows={['urgent', 'high', 'normal', 'low'].map((x) => p.targets.find((y) => y.priority === x)!).filter(Boolean)} rowKey={(x) => x.priority} exportName="sla" columns={[{ id: 'p', header: t('svc.priority'), value: (x) => x.priority, format: (x) => t(k(`svc.pr.${x.priority}`)) }, { id: 'r', header: t('svc.response'), value: (x) => x.responseMinutes, format: (x) => h(x.responseMinutes), align: 'right' }, { id: 's', header: t('svc.resolution'), value: (x) => x.resolveMinutes, format: (x) => h(x.resolveMinutes), align: 'right' }]} /></section>)}</>;
}

export function Service() {
  const { t } = useI18n(); const { me } = useSession(); const has = (p: string) => !!me?.permissions.includes(p); const [tab, setTab] = useState<'tickets' | 'kb' | 'warranty' | 'sla'>('tickets');
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.service')}</h1></div></div>
      <div className="tabs">{([['tickets', 'svc.tickets'], ['kb', 'svc.kb'], ['warranty', 'svc.warranties'], ['sla', 'svc.slas']] as const).map(([id, l]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(l)}</button>)}</div>
      {tab === 'tickets' && <Tickets can={has('svc.tickets.manage')} />}{tab === 'kb' && <Kb can={has('svc.kb.manage')} />}{tab === 'warranty' && <Warranties can={has('svc.warranty.manage')} />}{tab === 'sla' && <Sla />}
    </div>
  );
}
