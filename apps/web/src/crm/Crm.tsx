import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const m0 = (v: string | number) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 });
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };
function useAct() {
  const qc = useQueryClient(); const [bad, setBad] = useState<string | null>(null);
  return { bad, act: async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); return true; } catch (e) { setBad((e as Error).message); return false; } } };
}

interface Stage { id: string; code: string; name: string; probability: string; kind: string }
interface Opp { probability?: string; id: string; number: string; name: string; status: string; amount: string; weighted: string; stage_id: string; stage: string; customer: string; expected_close: string | null; lost_reason: string | null }
interface OppDetail extends Opp { history: { seq: string; from_stage: string | null; to_stage: string; changed_at: string }[]; activities: Act[] }
interface Lead { id: string; number: string; name: string; company_name: string | null; email: string | null; source: string; status: string; score: number; grade: string; campaign_code: string | null }
interface Act { id: string; type: string; subject: string; due_date: string | null; done: boolean; overdue: boolean }
interface Camp { id: string; code: string; name: string; channel: string; status: string; budget: string; leads: number; opportunities: number; won: number; won_amount: string; roi: string | null; costPerLead: string | null }
interface Summary { pipeline: { count: number; amount: string; weighted: string; rows: { stageId: string; stage: string; count: number; amount: string; weighted: string }[] }; winRate: string | null; wonAmount: string; avgCycleDays: number | null; leads: Record<string, number>; overdueActivities: number }

function OppModal({ id, can, stages, onClose }: { id: string; can: boolean; stages: Stage[]; onClose: () => void }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const d = useGet<OppDetail>('crm-opp', `/api/v1/crm/opportunities/${id}`); const [reason, setReason] = useState(''); const [subject, setSubject] = useState(''); const [type, setType] = useState('call'); const [due, setDue] = useState('');
  const o = d.data;
  return (
    <Modal title={`${o?.number ?? ''} · ${o?.name ?? ''}`} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      {o && <p className="muted">{o.customer} · {m0(o.amount)} · {o.stage} ({Number(o.probability ?? 0)}%) · {t(k(`crm.os.${o.status}`))}{o.lost_reason ? ` — ${o.lost_reason}` : ''}</p>}
      {can && o?.status === 'open' && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'end', marginBottom: 12 }}>
        {stages.filter((s) => s.id !== o.stage_id).map((s) => <button key={s.id} className={s.kind === 'won' ? 'btn btn-primary' : 'btn'} disabled={s.kind === 'lost' && !reason} onClick={() => void act(() => request('POST', `/api/v1/crm/opportunities/${id}/stage`, { stageId: s.id, ...(s.kind === 'lost' ? { lostReason: reason } : {}) }))}>{s.name}</button>)}
        <TextField label={t('crm.lostReason')} value={reason} onChange={setReason} /></div>}
      <h3>{t('crm.history')}</h3><ol>{(o?.history ?? []).map((h) => <li key={h.seq}>{h.from_stage ? `${h.from_stage} → ` : ''}<strong>{h.to_stage}</strong> <span className="muted">{new Date(h.changed_at).toLocaleString()}</span></li>)}</ol>
      <h3>{t('crm.activities')}</h3><ul>{(o?.activities ?? []).map((a) => <li key={a.id}>{a.done ? '✓ ' : ''}{t(k(`crm.at.${a.type}`))}: {a.subject}{a.due_date ? ` · ${a.due_date}` : ''}{a.overdue ? ` · ${t('crm.overdue')}` : ''} {!a.done && can && <button className="btn-link" onClick={() => void act(() => request('POST', `/api/v1/crm/activities/${a.id}/complete`))}>{t('crm.complete')}</button>}</li>)}</ul>
      {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}><SelectField label={t('crm.type')} value={type} onChange={setType} options={['call', 'email', 'meeting', 'task', 'note'].map((x) => ({ value: x, label: t(k(`crm.at.${x}`)) }))} /><TextField label={t('crm.subject')} value={subject} onChange={setSubject} /><TextField label={t('crm.due')} value={due} onChange={setDue} /><button className="btn" disabled={!subject} onClick={() => void act(async () => { await request('POST', '/api/v1/crm/activities', { type, subject, opportunityId: id, ...(due ? { dueDate: due } : {}) }); setSubject(''); })}>{t('tms.add')}</button></div>}
    </Modal>
  );
}

function Pipeline({ canManage }: { canManage: boolean }) {
  const { t } = useI18n(); const s = useGet<Summary>('crm-sum', '/api/v1/crm/summary'); const opps = useGet<Opp[]>('crm-opps', '/api/v1/crm/opportunities'); const stages = useGet<Stage[]>('crm-stages', '/api/v1/crm/stages'); const [open, setOpen] = useState<string | null>(null);
  const cards = s.data ? [[t('crm.openAmount'), m0(s.data.pipeline.amount)], [t('crm.weighted'), m0(s.data.pipeline.weighted)], [t('crm.winRate'), s.data.winRate ? `${s.data.winRate}%` : '—'], [t('crm.won'), m0(s.data.wonAmount)], [t('crm.cycle'), s.data.avgCycleDays === null ? '—' : `${s.data.avgCycleDays} d`], [t('crm.overdueAct'), String(s.data.overdueActivities)]] : [];
  const openStages = (stages.data ?? []).filter((x) => x.kind === 'open');
  return (
    <>
      <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>{cards.map(([l, v]) => <div key={l} className="panel" style={{ padding: '10px 16px', minWidth: 130 }}><div className="muted" style={{ fontSize: 12 }}>{l}</div><div style={{ fontSize: 22, fontWeight: 600 }}>{v}</div></div>)}</div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.max(openStages.length, 1)}, minmax(0, 1fr))`, gap: 12, marginBottom: 20 }}>
        {openStages.map((st) => { const col = (opps.data ?? []).filter((o) => o.status === 'open' && o.stage_id === st.id); const sum = s.data?.pipeline.rows.find((r) => r.stageId === st.id);
          return <div key={st.id} className="panel" style={{ padding: 10 }}><div style={{ fontWeight: 600 }}>{st.name} <span className="muted" style={{ fontWeight: 400 }}>{Number(st.probability)}%</span></div><div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>{col.length} · {m0(sum?.amount ?? 0)} · {t('crm.weighted')} {m0(sum?.weighted ?? 0)}</div>
            {col.map((o) => <button key={o.id} className="btn" style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 6 }} onClick={() => setOpen(o.id)}><strong>{o.name}</strong><br /><span className="muted">{o.customer} · {m0(o.amount)}</span></button>)}</div>; })}
      </div>
      <DataTable rows={opps.data ?? []} rowKey={(o) => o.id} exportName="opportunities" columns={[{ id: 'n', header: '#', value: (o) => o.number, render: (o) => <button className="btn-link" onClick={() => setOpen(o.id)}>{o.number}</button> }, { id: 'a', header: t('crm.opportunity'), value: (o) => o.name }, { id: 'c', header: t('crm.customer'), value: (o) => o.customer }, { id: 's', header: t('crm.stage'), value: (o) => o.stage }, { id: 'm', header: t('crm.amount'), value: (o) => Number(o.amount), format: (o) => m0(o.amount), align: 'right' }, { id: 'w', header: t('crm.weighted'), value: (o) => Number(o.weighted), format: (o) => m0(o.weighted), align: 'right' }, { id: 'x', header: t('crm.close'), value: (o) => o.expected_close ?? '' }, { id: 't', header: t('hcm.status'), value: (o) => o.status, format: (o) => t(k(`crm.os.${o.status}`)) }]} />
      {open && <OppModal id={open} can={canManage} stages={stages.data ?? []} onClose={() => setOpen(null)} />}
    </>
  );
}

function Leads({ can }: { can: { manage: boolean; convert: boolean } }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const leads = useGet<Lead[]>('crm-leads', '/api/v1/crm/leads'); const camps = useGet<Camp[]>('crm-camps', '/api/v1/crm/campaigns');
  const [f, setF] = useState({ name: '', company: '', email: '', phone: '', source: 'web', campaign: '' }); const [conv, setConv] = useState<Lead | null>(null); const [c, setC] = useState({ name: '', amount: '' });
  const status = (l: Lead, s: string) => void act(() => request('POST', `/api/v1/crm/leads/${l.id}/status`, s === 'disqualified' ? { status: s, reason: 'Not a fit' } : { status: s }));
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      {can.manage && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div className="panel-head"><h2>{t('crm.newLead')}</h2></div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <TextField label={t('tms.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} /><TextField label={t('crm.companyName')} value={f.company} onChange={(v) => setF({ ...f, company: v })} /><TextField label="Email" value={f.email} onChange={(v) => setF({ ...f, email: v })} /><TextField label={t('crm.phone')} value={f.phone} onChange={(v) => setF({ ...f, phone: v })} />
          <SelectField label={t('crm.source')} value={f.source} onChange={(v) => setF({ ...f, source: v })} options={['web', 'referral', 'event', 'campaign', 'cold', 'other'].map((x) => ({ value: x, label: t(k(`crm.src.${x}`)) }))} />
          <SelectField label={t('crm.campaign')} value={f.campaign} onChange={(v) => setF({ ...f, campaign: v })} options={[{ value: '', label: '—' }, ...(camps.data ?? []).map((x) => ({ value: x.id, label: x.code }))]} />
          <button className="btn btn-primary" disabled={!f.name} onClick={() => void act(async () => { await request('POST', '/api/v1/crm/leads', { name: f.name, companyName: f.company || null, email: f.email || null, phone: f.phone || null, source: f.source, campaignId: f.campaign || null }); setF({ ...f, name: '', company: '', email: '', phone: '' }); })}>{t('tms.add')}</button></div></section>}
      <DataTable rows={leads.data ?? []} rowKey={(l) => l.id} exportName="leads" columns={[{ id: 'n', header: '#', value: (l) => l.number }, { id: 'a', header: t('tms.name'), value: (l) => l.name, format: (l) => (l.company_name ? `${l.name} · ${l.company_name}` : l.name) }, { id: 'e', header: 'Email', value: (l) => l.email ?? '' }, { id: 's', header: t('crm.source'), value: (l) => l.source, format: (l) => t(k(`crm.src.${l.source}`)) }, { id: 'c', header: t('crm.campaign'), value: (l) => l.campaign_code ?? '' }, { id: 'g', header: t('crm.score'), value: (l) => l.score, format: (l) => `${l.score} (${l.grade})`, align: 'right' }, { id: 't', header: t('hcm.status'), value: (l) => l.status, format: (l) => t(k(`crm.ls.${l.status}`)) },
        { id: 'x', header: '', value: () => '', render: (l) => !can.manage ? null : <span style={{ display: 'inline-flex', gap: 6 }}>{['new', 'working'].includes(l.status) && <><button className="btn-link" onClick={() => status(l, 'working')}>{t('crm.ls.working')}</button><button className="btn-link" onClick={() => status(l, 'qualified')}>{t('crm.ls.qualified')}</button><button className="btn-link" onClick={() => status(l, 'disqualified')}>{t('crm.ls.disqualified')}</button></>}{l.status === 'qualified' && can.convert && <button className="btn-link" onClick={() => { setConv(l); setC({ name: l.company_name ?? l.name, amount: '' }); }}>{t('crm.convert')}</button>}</span> }]} />
      {conv && <Modal title={`${t('crm.convert')} ${conv.number}`} onClose={() => setConv(null)}>
        <TextField label={t('crm.opportunity')} value={c.name} onChange={(v) => setC({ ...c, name: v })} /><TextField label={t('crm.amount')} value={c.amount} onChange={(v) => setC({ ...c, amount: v })} />
        <button className="btn btn-primary" disabled={!c.name || !c.amount} onClick={() => void act(async () => { await request('POST', `/api/v1/crm/leads/${conv.id}/convert`, { opportunityName: c.name, amount: c.amount }); setConv(null); })}>{t('crm.convert')}</button></Modal>}
    </>
  );
}

function Campaigns({ can }: { can: boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const r = useGet<Camp[]>('crm-camps', '/api/v1/crm/campaigns'); const [f, setF] = useState({ code: '', name: '', channel: 'email', budget: '' });
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <DataTable rows={r.data ?? []} rowKey={(x) => x.id} exportName="campaigns" columns={[{ id: 'c', header: t('tms.code'), value: (x) => x.code }, { id: 'n', header: t('tms.name'), value: (x) => x.name }, { id: 'h', header: t('crm.channel'), value: (x) => x.channel }, { id: 'b', header: t('crm.budget'), value: (x) => Number(x.budget), format: (x) => m0(x.budget), align: 'right' }, { id: 'l', header: t('crm.leads'), value: (x) => x.leads, align: 'right' }, { id: 'o', header: t('crm.opportunities'), value: (x) => x.opportunities, align: 'right' }, { id: 'w', header: t('crm.won'), value: (x) => Number(x.won_amount), format: (x) => m0(x.won_amount), align: 'right' }, { id: 'p', header: t('crm.cpl'), value: (x) => Number(x.costPerLead ?? 0), format: (x) => (x.costPerLead ? m0(x.costPerLead) : '—'), align: 'right' }, { id: 'r', header: 'ROI', value: (x) => Number(x.roi ?? 0), format: (x) => (x.roi ? `${x.roi}%` : '—'), align: 'right' }]} />
      {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8, flexWrap: 'wrap' }}><TextField label={t('tms.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} /><TextField label={t('tms.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} /><SelectField label={t('crm.channel')} value={f.channel} onChange={(v) => setF({ ...f, channel: v })} options={['email', 'web', 'event', 'social', 'print', 'referral', 'other'].map((x) => ({ value: x, label: x }))} /><TextField label={t('crm.budget')} value={f.budget} onChange={(v) => setF({ ...f, budget: v })} />
        <button className="btn btn-primary" disabled={!f.code || !f.name} onClick={() => void act(async () => { await request('POST', '/api/v1/crm/campaigns', { code: f.code, name: f.name, channel: f.channel, budget: f.budget || '0', status: 'active' }); setF({ ...f, code: '', name: '', budget: '' }); })}>{t('tms.add')}</button></div>}
    </>
  );
}

function Tasks() {
  const { t } = useI18n(); const { act } = useAct(); const r = useGet<(Act & { lead_id: string | null })[]>('crm-acts', '/api/v1/crm/activities?open=true');
  return <DataTable rows={r.data ?? []} rowKey={(x) => x.id} exportName="activities" columns={[{ id: 't', header: t('crm.type'), value: (x) => x.type, format: (x) => t(k(`crm.at.${x.type}`)) }, { id: 's', header: t('crm.subject'), value: (x) => x.subject }, { id: 'd', header: t('crm.due'), value: (x) => x.due_date ?? '', format: (x) => `${x.due_date ?? ''}${x.overdue ? ` · ${t('crm.overdue')}` : ''}` }, { id: 'x', header: '', value: () => '', render: (x) => <button className="btn-link" onClick={() => void act(() => request('POST', `/api/v1/crm/activities/${x.id}/complete`))}>{t('crm.complete')}</button> }]} />;
}

export function Crm() {
  const { t } = useI18n(); const { me } = useSession(); const has = (p: string) => !!me?.permissions.includes(p); const [tab, setTab] = useState<'pipe' | 'leads' | 'camps' | 'tasks'>('pipe');
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.crm')}</h1></div></div>
      <div className="tabs">{([['pipe', 'crm.pipeline'], ['leads', 'crm.leads'], ['camps', 'crm.campaigns'], ['tasks', 'crm.activities']] as const).map(([id, l]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(l)}</button>)}</div>
      {tab === 'pipe' && <Pipeline canManage={has('crm.pipeline.manage')} />}{tab === 'leads' && <Leads can={{ manage: has('crm.leads.manage'), convert: has('crm.leads.convert') }} />}{tab === 'camps' && <Campaigns can={has('crm.campaigns.manage')} />}{tab === 'tasks' && <Tasks />}
    </div>
  );
}
