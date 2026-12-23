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
const today = () => new Date().toISOString().slice(0, 10);

interface Project { id: string; number: string; name: string; status: string; billing_type: string; customer: string | null; budget_hours: string; budget_cost: string; contract_value: string; start_date: string | null; end_date: string | null }
interface Summary { percentComplete: number; plannedHours: string; actualHours: string; pendingHours: string; budgetHours: string; budgetCost: string; actualCost: string; earned: string; variance: string; cpi: string | null; estimateAtCompletion: string | null; billed: string; unbilledTime: string; earnedRevenue: string | null; overBilled: boolean; margin: string }
interface Task { id: string; wbs: string; name: string; kind: string; status: string; progress: number; planned_hours: string; resource: string | null; due_date: string | null; billing_amount: string | null; billed_invoice_id: string | null; actual_hours: string; depth: number; rollupHours: string; rollupProgress: number }
interface Resource { id: string; code: string; name: string; cost_rate: string; bill_rate: string; active: boolean }
interface TimeRow { id: string; project: string; wbs: string; task: string; resource: string; work_date: string; hours: string; status: string; billable: boolean; reject_reason: string | null }
interface Party { id: string; legal_name: string; is_customer: boolean }

function Bar({ pct }: { pct: number }) { return <div style={{ background: '#e6e9ee', borderRadius: 3, height: 8, width: 90, display: 'inline-block', verticalAlign: 'middle' }}><div style={{ background: '#1f4e8c', width: `${pct}%`, height: 8, borderRadius: 3 }} /></div>; }

function ProjectModal({ id, can, canBill, onClose }: { id: string; can: boolean; canBill: boolean; onClose: () => void }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const sum = useGet<Summary>('prj-sum', `/api/v1/prj/projects/${id}/summary`); const proj = useGet<Project>('prj-proj', `/api/v1/prj/projects/${id}`);
  const tasks = useGet<Task[]>('prj-tasks', `/api/v1/prj/projects/${id}/tasks`); const [f, setF] = useState({ name: '', hours: '', parent: '', milestone: false, amount: '' }); const s = sum.data; const p = proj.data;
  const closed = !p || ['completed', 'cancelled'].includes(p.status);
  const card = (l: string, v: string, warn = false) => <div key={l} className="panel" style={{ padding: '8px 14px', minWidth: 120 }}><div className="muted" style={{ fontSize: 12 }}>{l}</div><div style={{ fontSize: 18, fontWeight: 600, color: warn ? '#a1262b' : undefined }}>{v}</div></div>;
  return (
    <Modal title={`${p?.number ?? ''} · ${p?.name ?? ''}`} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      {p && <p className="muted">{p.customer ?? '—'} · {t(k(`prj.bt.${p.billing_type}`))} · {t(k(`prj.st.${p.status}`))}</p>}
      {s && <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        {card(t('prj.complete'), `${s.percentComplete}%`)}{card(t('prj.hours'), `${s.actualHours} / ${s.budgetHours}`, Number(s.actualHours) > Number(s.budgetHours) && Number(s.budgetHours) > 0)}{card(t('prj.cost'), `${s.actualCost} / ${s.budgetCost}`, Number(s.actualCost) > Number(s.budgetCost) && Number(s.budgetCost) > 0)}
        {card('CPI', s.cpi ?? '—', !!s.cpi && Number(s.cpi) < 1)}{card('EAC', s.estimateAtCompletion ?? '—')}{card(t('prj.billed'), s.billed, s.overBilled)}{card(t('prj.unbilled'), s.unbilledTime)}{card(t('prj.margin'), s.margin, Number(s.margin) < 0)}</div>}
      {can && p && p.status !== 'completed' && p.status !== 'cancelled' && <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        {(p.status === 'planning' || p.status === 'on_hold') && <button className="btn btn-primary" onClick={() => void act(() => request('PUT', `/api/v1/prj/projects/${id}`, { status: 'active' }))}>{t('prj.activate')}</button>}
        {p.status === 'active' && <button className="btn" onClick={() => void act(() => request('PUT', `/api/v1/prj/projects/${id}`, { status: 'on_hold' }))}>{t('prj.hold')}</button>}
        <button className="btn" onClick={() => void act(() => request('PUT', `/api/v1/prj/projects/${id}`, { status: 'completed' }))}>{t('prj.complete.do')}</button>
        {canBill && p.billing_type === 'time_materials' && <button className="btn btn-primary" onClick={() => void act(() => request('POST', `/api/v1/prj/projects/${id}/bill-time`, { docDate: today() }))}>{t('prj.billTime')}</button>}</div>}
      <h3>{t('prj.wbs')}</h3>
      <table className="table"><thead><tr><th>WBS</th><th>{t('prj.task')}</th><th>{t('prj.resource')}</th><th>{t('prj.plan')}</th><th>{t('prj.actual')}</th><th>%</th><th>{t('prj.status')}</th><th /></tr></thead><tbody>
        {(tasks.data ?? []).map((x) => <tr key={x.id}><td>{x.wbs}</td><td style={{ paddingLeft: 8 + x.depth * 18, fontWeight: x.depth === 0 ? 600 : 400 }}>{x.kind === 'milestone' ? '◆ ' : ''}{x.name}{x.billing_amount ? ` (${x.billing_amount})` : ''}</td><td>{x.resource ?? ''}</td><td>{x.rollupHours}</td><td>{x.actual_hours}</td><td><Bar pct={x.rollupProgress} /> {x.rollupProgress}</td><td>{t(k(`prj.ts.${x.status}`))}</td>
          <td>{can && !closed && !tasks.data?.some((y) => y.wbs.startsWith(`${x.wbs}.`)) && x.status !== 'done' && <button className="btn-link" onClick={() => void act(() => request('PUT', `/api/v1/prj/tasks/${x.id}`, { status: 'done' }))}>{t('prj.markDone')}</button>}
            {canBill && x.kind === 'milestone' && x.status === 'done' && !x.billed_invoice_id && p?.billing_type === 'fixed' && <button className="btn-link" onClick={() => void act(() => request('POST', `/api/v1/prj/tasks/${x.id}/bill-milestone`, { docDate: today() }))}>{t('prj.billMilestone')}</button>}</td></tr>)}</tbody></table>
      {can && !closed && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginTop: 12 }}>
        <TextField label={t('prj.task')} value={f.name} onChange={(v) => setF({ ...f, name: v })} />
        <SelectField label={t('prj.parent')} value={f.parent} onChange={(v) => setF({ ...f, parent: v })} options={[{ value: '', label: '—' }, ...(tasks.data ?? []).filter((x) => x.kind === 'task').map((x) => ({ value: x.id, label: `${x.wbs} ${x.name}` }))]} />
        <label><input type="checkbox" checked={f.milestone} onChange={(e) => setF({ ...f, milestone: e.target.checked })} /> {t('prj.milestone')}</label>
        {f.milestone ? <TextField label={t('prj.amount')} value={f.amount} onChange={(v) => setF({ ...f, amount: v })} /> : <TextField label={t('prj.plan')} value={f.hours} onChange={(v) => setF({ ...f, hours: v })} />}
        <button className="btn btn-primary" disabled={!f.name} onClick={() => void act(async () => { await request('POST', `/api/v1/prj/projects/${id}/tasks`, { name: f.name, ...(f.parent ? { parentId: f.parent } : {}), ...(f.milestone ? { kind: 'milestone', ...(f.amount ? { billingAmount: f.amount } : {}) } : f.hours ? { plannedHours: f.hours } : {}) }); setF({ name: '', hours: '', parent: '', milestone: false, amount: '' }); })}>{t('prj.addTask')}</button></div>}
    </Modal>
  );
}

function Projects({ can, canBill }: { can: boolean; canBill: boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const list = useGet<Project[]>('prj-list', '/api/v1/prj/projects'); const parties = useGet<Party[]>('prj-parties', '/api/v1/parties', can);
  const accts = useGet<{ id: string; code: string; name: string; type: string }[]>('prj-accts', '/api/v1/gl/accounts', can);
  const [f, setF] = useState({ name: '', customer: '', type: 'time_materials', hours: '', cost: '', contract: '', rev: '' }); const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      {can && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div className="panel-head"><h2>{t('prj.new')}</h2></div><div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
        <TextField label={t('prj.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} />
        <SelectField label={t('crm.customer')} value={f.customer} onChange={(v) => setF({ ...f, customer: v })} options={[{ value: '', label: '—' }, ...(parties.data ?? []).filter((p) => p.is_customer).map((p) => ({ value: p.id, label: p.legal_name }))]} />
        <SelectField label={t('prj.billing')} value={f.type} onChange={(v) => setF({ ...f, type: v })} options={['time_materials', 'fixed', 'non_billable'].map((x) => ({ value: x, label: t(k(`prj.bt.${x}`)) }))} />
        <TextField label={t('prj.budgetHours')} value={f.hours} onChange={(v) => setF({ ...f, hours: v })} /><TextField label={t('prj.budgetCost')} value={f.cost} onChange={(v) => setF({ ...f, cost: v })} />
        {f.type === 'fixed' && <TextField label={t('prj.contract')} value={f.contract} onChange={(v) => setF({ ...f, contract: v })} />}
        <SelectField label={t('prj.revenueAccount')} value={f.rev} onChange={(v) => setF({ ...f, rev: v })} options={[{ value: '', label: '—' }, ...(accts.data ?? []).filter((a) => a.type === 'revenue').map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))]} />
        <button className="btn btn-primary" disabled={!f.name} onClick={() => void act(async () => { const r = await request<{ id: string }>('POST', '/api/v1/prj/projects', { name: f.name, billingType: f.type, ...(f.customer ? { customerId: f.customer } : {}), ...(f.hours ? { budgetHours: f.hours } : {}), ...(f.cost ? { budgetCost: f.cost } : {}), ...(f.contract ? { contractValue: f.contract } : {}), ...(f.rev ? { revenueAccountId: f.rev } : {}) }); setOpen(r.id); setF({ name: '', customer: '', type: 'time_materials', hours: '', cost: '', contract: '', rev: '' }); })}>{t('prj.create')}</button></div></section>}
      <DataTable rows={list.data ?? []} rowKey={(r) => r.id} exportName="projects" columns={[{ id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> }, { id: 'nm', header: t('prj.name'), value: (r) => r.name }, { id: 'c', header: t('crm.customer'), value: (r) => r.customer ?? '' }, { id: 'b', header: t('prj.billing'), value: (r) => t(k(`prj.bt.${r.billing_type}`)) }, { id: 's', header: t('prj.status'), value: (r) => t(k(`prj.st.${r.status}`)) }, { id: 'bh', header: t('prj.budgetHours'), value: (r) => r.budget_hours, align: 'right' }, { id: 'bc', header: t('prj.budgetCost'), value: (r) => r.budget_cost, align: 'right' }]} />
      {open && <ProjectModal id={open} can={can} canBill={canBill} onClose={() => setOpen(null)} />}
    </>
  );
}

function Timesheets({ canLog, canApprove }: { canLog: boolean; canApprove: boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const list = useGet<TimeRow[]>('prj-time', '/api/v1/prj/time'); const res = useGet<Resource[]>('prj-res', '/api/v1/prj/resources', true); const projs = useGet<Project[]>('prj-list', '/api/v1/prj/projects');
  const [f, setF] = useState({ project: '', task: '', resource: '', date: today(), hours: '' }); const tasks = useGet<Task[]>('prj-ttasks', `/api/v1/prj/projects/${f.project}/tasks`, !!f.project);
  const [sel, setSel] = useState<string[]>([]); const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const run = (path: string, extra: object = {}) => void act(async () => { await request('POST', `/api/v1/prj/time/${path}`, { ids: sel, ...extra }); setSel([]); });
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      {canLog && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div className="panel-head"><h2>{t('prj.logTime')}</h2></div><div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
        <SelectField label={t('prj.project')} value={f.project} onChange={(v) => setF({ ...f, project: v, task: '' })} options={[{ value: '', label: '—' }, ...(projs.data ?? []).filter((p) => p.status === 'active').map((p) => ({ value: p.id, label: `${p.number} ${p.name}` }))]} />
        <SelectField label={t('prj.task')} value={f.task} onChange={(v) => setF({ ...f, task: v })} options={[{ value: '', label: '—' }, ...(tasks.data ?? []).filter((x) => x.kind === 'task' && !tasks.data?.some((y) => y.wbs.startsWith(`${x.wbs}.`))).map((x) => ({ value: x.id, label: `${x.wbs} ${x.name}` }))]} />
        <SelectField label={t('prj.resource')} value={f.resource} onChange={(v) => setF({ ...f, resource: v })} options={[{ value: '', label: '—' }, ...(res.data ?? []).filter((r) => r.active).map((r) => ({ value: r.id, label: `${r.code} ${r.name}` }))]} />
        <TextField label={t('prj.date')} value={f.date} onChange={(v) => setF({ ...f, date: v })} /><TextField label={t('prj.hours')} value={f.hours} onChange={(v) => setF({ ...f, hours: v })} />
        <button className="btn btn-primary" disabled={!f.project || !f.task || !f.resource || !f.hours} onClick={() => void act(async () => { await request('POST', '/api/v1/prj/time', { projectId: f.project, taskId: f.task, resourceId: f.resource, workDate: f.date, hours: f.hours }); setF({ ...f, hours: '' }); })}>{t('prj.add')}</button></div></section>}
      <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>{canLog && <button className="btn" disabled={!sel.length} onClick={() => run('submit')}>{t('prj.submit')}</button>}{canApprove && <><button className="btn btn-primary" disabled={!sel.length} onClick={() => run('approve')}>{t('prj.approve')}</button><button className="btn" disabled={!sel.length} onClick={() => run('reject', { reason: 'Rejected' })}>{t('prj.reject')}</button></>}</div>
      <DataTable rows={list.data ?? []} rowKey={(r) => r.id} exportName="timesheets" columns={[{ id: 'sel', header: '', value: () => '', render: (r) => <input type="checkbox" checked={sel.includes(r.id)} onChange={() => toggle(r.id)} /> }, { id: 'd', header: t('prj.date'), value: (r) => r.work_date }, { id: 'p', header: t('prj.project'), value: (r) => r.project }, { id: 't', header: t('prj.task'), value: (r) => `${r.wbs} ${r.task}` }, { id: 'r', header: t('prj.resource'), value: (r) => r.resource }, { id: 'h', header: t('prj.hours'), value: (r) => r.hours, align: 'right' }, { id: 's', header: t('prj.status'), value: (r) => t(k(`prj.ts.${r.status}`)) }]} />
    </>
  );
}

function Resources({ can }: { can: boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const list = useGet<Resource[]>('prj-res', '/api/v1/prj/resources'); const [f, setF] = useState({ code: '', name: '', cost: '', bill: '' });
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      {can && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
        <TextField label={t('prj.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} /><TextField label={t('prj.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} /><TextField label={t('prj.costRate')} value={f.cost} onChange={(v) => setF({ ...f, cost: v })} /><TextField label={t('prj.billRate')} value={f.bill} onChange={(v) => setF({ ...f, bill: v })} />
        <button className="btn btn-primary" disabled={!f.code || !f.name} onClick={() => void act(async () => { await request('POST', '/api/v1/prj/resources', { code: f.code, name: f.name, ...(f.cost ? { costRate: f.cost } : {}), ...(f.bill ? { billRate: f.bill } : {}) }); setF({ code: '', name: '', cost: '', bill: '' }); })}>{t('prj.add')}</button></div></section>}
      <DataTable rows={list.data ?? []} rowKey={(r) => r.id} exportName="resources" columns={[{ id: 'c', header: t('prj.code'), value: (r) => r.code }, { id: 'n', header: t('prj.name'), value: (r) => r.name }, { id: 'cr', header: t('prj.costRate'), value: (r) => r.cost_rate, align: 'right' }, { id: 'br', header: t('prj.billRate'), value: (r) => r.bill_rate, align: 'right' }]} />
    </>
  );
}

export function ProjectsPage() {
  const { t } = useI18n(); const { me } = useSession(); const has = (c: string) => !!me?.permissions.includes(c); const [tab, setTab] = useState<'projects' | 'time' | 'resources'>('projects');
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.projects')}</h1></div></div>
      <div className="tabs">{(['projects', 'time', 'resources'] as const).map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => setTab(x)}>{t(k(`prj.tab.${x}`))}</button>)}</div>
      {tab === 'projects' && <Projects can={has('prj.projects.manage')} canBill={has('prj.billing.manage')} />}
      {tab === 'time' && <Timesheets canLog={has('prj.time.log')} canApprove={has('prj.time.approve')} />}
      {tab === 'resources' && <Resources can={has('prj.resources.manage')} />}
    </div>
  );
}
