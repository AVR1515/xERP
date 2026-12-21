import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { d10, Modal, money } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

interface Emp { id: string; employee_number: string; first_name: string; last_name: string; work_email: string | null; status: string; hire_date: string; department_name: string | null; position_title: string | null; manager_name: string | null; ssn_masked: string | null; base_amount?: string; pay_type?: string; pay_frequency?: string; currency?: string }
interface Contract { id: string; pay_type: string; base_amount: string; currency: string; pay_frequency: string; employment_type: string; contract_type: string; start_date: string; end_date: string | null; status: string }
interface Hist { id: string; effective_date: string; event_type: string; changes: Record<string, unknown>; reason: string | null }
interface Detail extends Emp { middle_name: string | null; preferred_name: string | null; personal_email: string | null; phone: string | null; birth_date: string | null; city: string | null; state: string | null; version: number; termination_date: string | null; termination_type: string | null; history: Hist[]; contracts: Contract[] | null; currentContract: Contract | null; directReports: { id: string; first_name: string; last_name: string }[]; warnings?: string[]; department_id: string | null; position_id: string | null; manager_id: string | null }
interface Pos { id: string; code: string; title: string; department_id: string | null; department_name: string | null; grade: string | null; headcount: number; filled: number; min_salary: string | null; max_salary: string | null; status: string; version: number }
interface Dept { id: string; code: string; name: string }
interface Node { id: string; name: string; title: string | null; department: string | null; status: string; reports: Node[]; headcount: number }
type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };
const today = () => new Date().toISOString().slice(0, 10);
const errText = (e: unknown) => (e as Error).message;

function OrgTree({ n, onOpen, depth = 0 }: { n: Node; onOpen: (id: string) => void; depth?: number }) {
  const { t } = useI18n();
  return (
    <li style={{ listStyle: 'none', margin: '6px 0' }}>
      <button className="panel" style={{ padding: '6px 12px', textAlign: 'left', cursor: 'pointer', borderLeft: '3px solid var(--accent, #1f4e8c)' }} onClick={() => onOpen(n.id)}>
        <strong>{n.name}</strong>{n.status === 'on_leave' && <span className="badge" style={{ marginLeft: 6 }}>{t('hcm.status.on_leave')}</span>}
        <div className="muted" style={{ fontSize: 12 }}>{[n.title, n.department].filter(Boolean).join(' · ') || '—'}{n.reports.length ? ` · ${n.headcount - 1} ${t('hcm.below')}` : ''}</div>
      </button>
      {!!n.reports.length && depth < 12 && <ul style={{ margin: '0 0 0 22px', padding: 0, borderLeft: '1px solid #d4d8de', paddingLeft: 12 }}>{n.reports.map((c) => <OrgTree key={c.id} n={c} onOpen={onOpen} depth={depth + 1} />)}</ul>}
    </li>
  );
}

function EmployeeForm({ depts, positions, emps, canComp, onClose, onSaved }: { depts: Dept[]; positions: Pos[]; emps: Emp[]; canComp: boolean; onClose: () => void; onSaved: (id: string) => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ firstName: '', lastName: '', workEmail: '', ssn: '', hireDate: today(), departmentId: '', positionId: '', managerId: '', payType: 'salary', baseAmount: '', payFrequency: 'biweekly' });
  const [err, setErr] = useState<string | null>(null); const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const save = async () => {
    setErr(null);
    try {
      const body = { firstName: f.firstName, lastName: f.lastName, hireDate: f.hireDate, ...(f.workEmail ? { workEmail: f.workEmail } : {}), ...(f.ssn ? { ssn: f.ssn } : {}), ...(f.departmentId ? { departmentId: f.departmentId } : {}), ...(f.positionId ? { positionId: f.positionId } : {}), ...(f.managerId ? { managerId: f.managerId } : {}),
        ...(canComp && f.baseAmount ? { contract: { payType: f.payType, baseAmount: f.baseAmount, payFrequency: f.payFrequency, startDate: f.hireDate, flsaExempt: false } } : {}) };
      const r = await request<{ id: string }>('POST', '/api/v1/hcm/employees', body); onSaved(r.id);
    } catch (e) { setErr(errText(e)); }
  };
  const opt = (rows: { id: string; label: string }[]) => [{ value: '', label: '—' }, ...rows.map((r) => ({ value: r.id, label: r.label }))];
  return (
    <Modal title={t('hcm.newEmployee')} onClose={onClose}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
        <TextField label={t('hcm.firstName')} value={f.firstName} onChange={(v) => set({ firstName: v })} autoFocus /><TextField label={t('hcm.lastName')} value={f.lastName} onChange={(v) => set({ lastName: v })} />
        <TextField label={t('hcm.workEmail')} value={f.workEmail} onChange={(v) => set({ workEmail: v })} /><TextField label="SSN" value={f.ssn} onChange={(v) => set({ ssn: v })} hint="NNN-NN-NNNN" />
        <TextField label={t('hcm.hireDate')} type="date" value={f.hireDate} onChange={(v) => set({ hireDate: v })} />
        <SelectField label={t('hcm.department')} value={f.departmentId} onChange={(v) => set({ departmentId: v })} options={opt(depts.map((d) => ({ id: d.id, label: d.name })))} />
        <SelectField label={t('hcm.position')} value={f.positionId} onChange={(v) => set({ positionId: v })} options={opt(positions.filter((p) => p.status === 'active').map((p) => ({ id: p.id, label: p.title })))} />
        <SelectField label={t('hcm.manager')} value={f.managerId} onChange={(v) => set({ managerId: v })} options={opt(emps.filter((e) => e.status !== 'terminated').map((e) => ({ id: e.id, label: `${e.first_name} ${e.last_name}` })))} />
        {canComp && <>
          <SelectField label={t('hcm.payType')} value={f.payType} onChange={(v) => set({ payType: v })} options={[{ value: 'salary', label: t('hcm.pay.salary') }, { value: 'hourly', label: t('hcm.pay.hourly') }]} />
          <TextField label={t('hcm.baseAmount')} value={f.baseAmount} onChange={(v) => set({ baseAmount: v })} hint={f.payType === 'salary' ? t('hcm.annual') : t('hcm.perHour')} />
          <SelectField label={t('hcm.payFrequency')} value={f.payFrequency} onChange={(v) => set({ payFrequency: v })} options={['weekly', 'biweekly', 'semimonthly', 'monthly'].map((v) => ({ value: v, label: t(k(`hcm.freq.${v}`)) }))} />
        </>}
      </div>
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn btn-primary" disabled={!f.firstName || !f.lastName} onClick={() => void save()}>{t('inv.save')}</button><button className="btn" onClick={onClose}>{t('hcm.cancel')}</button></div>
    </Modal>
  );
}

function EmployeeDetail({ id, onClose, depts, positions, emps, canComp, canManage, canReveal, onChanged }: { id: string; onClose: () => void; depts: Dept[]; positions: Pos[]; emps: Emp[]; canComp: boolean; canManage: boolean; canReveal: boolean; onChanged: () => void }) {
  const { t } = useI18n(); const qc = useQueryClient();
  const q = useGet<Detail>('hcm-emp', `/api/v1/hcm/employees/${id}`);
  const [action, setAction] = useState<'move' | 'pay' | 'term' | null>(null); const [err, setErr] = useState<string | null>(null); const [ssn, setSsn] = useState<string | null>(null);
  const [f, setF] = useState({ date: today(), departmentId: '', positionId: '', managerId: '', status: '', reason: '', payType: 'salary', baseAmount: '', payFrequency: 'biweekly', termType: 'voluntary', reassign: '' });
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const e = q.data;
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); setAction(null); void qc.invalidateQueries({ queryKey: ['hcm-emp'] }); onChanged(); } catch (x) { setErr(errText(x)); } };
  if (!e) return <Modal title="…" onClose={onClose} wide><p className="muted">…</p></Modal>;
  const base = `/api/v1/hcm/employees/${id}`;
  const opt = (rows: { id: string; label: string }[]) => [{ value: '', label: t('hcm.noChange') }, ...rows.map((r) => ({ value: r.id, label: r.label }))];
  const move = () => run(() => request('POST', `${base}/changes`, { effectiveDate: f.date, version: e.version, ...(f.departmentId ? { departmentId: f.departmentId } : {}), ...(f.positionId ? { positionId: f.positionId } : {}), ...(f.managerId ? { managerId: f.managerId === 'none' ? null : f.managerId } : {}), ...(f.status ? { status: f.status } : {}), ...(f.reason ? { reason: f.reason } : {}) }));
  const pay = () => run(() => request('POST', `${base}/contracts`, { payType: f.payType, baseAmount: f.baseAmount, payFrequency: f.payFrequency, startDate: f.date, flsaExempt: false }));
  const term = () => run(() => request('POST', `${base}/terminate`, { terminationDate: f.date, terminationType: f.termType, ...(f.reason ? { reason: f.reason } : {}), ...(e.directReports.length ? { reassignReportsTo: f.reassign || null } : {}) }));
  const evText = (h: Hist) => Object.entries(h.changes).filter(([, v]) => v && typeof v === 'object' && 'to' in (v as object)).map(([key, v]) => `${t(k(`hcm.f.${key}`))}: ${String((v as { from: unknown }).from ?? '—')} → ${String((v as { to: unknown }).to ?? '—')}`).join(' · ')
    || (h.changes.baseAmount ? `${money(String(h.changes.baseAmount))} ${String(h.changes.payType ?? '')}${h.changes.baseAmountBefore ? ` (${t('hcm.was')} ${money(String(h.changes.baseAmountBefore))})` : ''}` : '') || String(h.changes.terminationType ?? '');
  return (
    <Modal title={`${e.first_name} ${e.last_name} · ${e.employee_number}`} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      {e.warnings?.map((w) => <div key={w} className="alert">{w}</div>)}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 12, marginBottom: 12 }}>
        <div><div className="muted small">{t('hcm.status')}</div><span className={`badge${e.status === 'active' ? ' badge-active' : ''}`}>{t(k(`hcm.status.${e.status}`))}</span></div>
        <div><div className="muted small">{t('hcm.department')}</div>{e.department_name ?? '—'}</div><div><div className="muted small">{t('hcm.position')}</div>{e.position_title ?? '—'}</div>
        <div><div className="muted small">{t('hcm.manager')}</div>{e.manager_name ?? '—'}</div><div><div className="muted small">{t('hcm.hireDate')}</div>{d10(e.hire_date)}{e.termination_date ? ` → ${d10(e.termination_date)}` : ''}</div>
        <div><div className="muted small">SSN</div>{ssn ?? e.ssn_masked ?? '—'} {canReveal && e.ssn_masked && !ssn && <button className="btn-link" onClick={() => void request<{ ssn: string }>('POST', `${base}/reveal-ssn`).then((r) => setSsn(r.ssn)).catch((x) => setErr(errText(x)))}>{t('hcm.reveal')}</button>}</div>
        <div><div className="muted small">{t('hcm.workEmail')}</div>{e.work_email ?? '—'}</div><div><div className="muted small">{t('hcm.phone')}</div>{e.phone ?? '—'}</div>
        {canComp && <div><div className="muted small">{t('hcm.compensation')}</div>{e.currentContract ? `${money(e.currentContract.base_amount)} ${e.currentContract.currency} / ${t(k(`hcm.pay.${e.currentContract.pay_type}`))} · ${t(k(`hcm.freq.${e.currentContract.pay_frequency}`))}` : '—'}</div>}
      </div>
      {canManage && e.status !== 'terminated' && <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <button className="btn" onClick={() => setAction('move')}>{t('hcm.move')}</button>{canComp && <button className="btn" onClick={() => setAction('pay')}>{t('hcm.changePay')}</button>}<button className="btn" onClick={() => setAction('term')}>{t('hcm.terminate')}</button>
      </div>}
      {action && (
        <section className="panel" style={{ padding: 12, marginBottom: 12 }}>
          <TextField label={t('hcm.effective')} type="date" value={f.date} onChange={(v) => set({ date: v })} />
          {action === 'move' && <>
            <SelectField label={t('hcm.department')} value={f.departmentId} onChange={(v) => set({ departmentId: v })} options={opt(depts.map((d) => ({ id: d.id, label: d.name })))} />
            <SelectField label={t('hcm.position')} value={f.positionId} onChange={(v) => set({ positionId: v })} options={opt(positions.filter((p) => p.status === 'active').map((p) => ({ id: p.id, label: p.title })))} />
            <SelectField label={t('hcm.manager')} value={f.managerId} onChange={(v) => set({ managerId: v })} options={[...opt(emps.filter((x) => x.status !== 'terminated' && x.id !== id).map((x) => ({ id: x.id, label: `${x.first_name} ${x.last_name}` }))), { value: 'none', label: t('hcm.noManager') }]} />
            <SelectField label={t('hcm.status')} value={f.status} onChange={(v) => set({ status: v })} options={[{ value: '', label: t('hcm.noChange') }, { value: 'on_leave', label: t('hcm.status.on_leave') }, { value: 'active', label: t('hcm.status.active') }]} />
          </>}
          {action === 'pay' && <>
            <SelectField label={t('hcm.payType')} value={f.payType} onChange={(v) => set({ payType: v })} options={[{ value: 'salary', label: t('hcm.pay.salary') }, { value: 'hourly', label: t('hcm.pay.hourly') }]} />
            <TextField label={t('hcm.baseAmount')} value={f.baseAmount} onChange={(v) => set({ baseAmount: v })} />
            <SelectField label={t('hcm.payFrequency')} value={f.payFrequency} onChange={(v) => set({ payFrequency: v })} options={['weekly', 'biweekly', 'semimonthly', 'monthly'].map((v) => ({ value: v, label: t(k(`hcm.freq.${v}`)) }))} />
          </>}
          {action === 'term' && <>
            <SelectField label={t('hcm.termType')} value={f.termType} onChange={(v) => set({ termType: v })} options={['voluntary', 'involuntary', 'retirement', 'end_of_contract', 'death'].map((v) => ({ value: v, label: t(k(`hcm.term.${v}`)) }))} />
            {!!e.directReports.length && <SelectField label={t('hcm.reassign', )} value={f.reassign} onChange={(v) => set({ reassign: v })} options={[{ value: '', label: t('hcm.noManager') }, ...emps.filter((x) => x.status !== 'terminated' && x.id !== id).map((x) => ({ value: x.id, label: `${x.first_name} ${x.last_name}` }))]} />}
          </>}
          {action !== 'pay' && <TextField label={t('hcm.reason')} value={f.reason} onChange={(v) => set({ reason: v })} />}
          <div className="row form-actions"><button className="btn btn-primary" onClick={() => void (action === 'move' ? move() : action === 'pay' ? pay() : term())}>{t('inv.save')}</button><button className="btn" onClick={() => setAction(null)}>{t('hcm.cancel')}</button></div>
        </section>
      )}
      <h3>{t('hcm.history')}</h3>
      <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('hcm.effective')}</th><th>{t('hcm.event')}</th><th>{t('hcm.detail')}</th><th>{t('hcm.reason')}</th></tr></thead>
        <tbody>{e.history.map((h) => <tr key={h.id}><td>{d10(h.effective_date)}</td><td>{t(k(`hcm.ev.${h.event_type}`))}</td><td>{evText(h)}</td><td>{h.reason ?? ''}</td></tr>)}</tbody></table>
      {canComp && !!e.contracts?.length && <><h3>{t('hcm.contracts')}</h3>
        <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('hcm.from')}</th><th>{t('hcm.to')}</th><th>{t('hcm.payType')}</th><th style={{ textAlign: 'right' }}>{t('hcm.baseAmount')}</th><th>{t('hcm.status')}</th></tr></thead>
          <tbody>{e.contracts.map((c) => <tr key={c.id}><td>{d10(c.start_date)}</td><td>{d10(c.end_date)}</td><td>{t(k(`hcm.pay.${c.pay_type}`))} · {t(k(`hcm.freq.${c.pay_frequency}`))}</td><td style={{ textAlign: 'right' }}>{money(c.base_amount)} {c.currency}</td><td>{c.status}</td></tr>)}</tbody></table></>}
    </Modal>
  );
}

function Positions({ canManage, depts }: { canManage: boolean; depts: Dept[] }) {
  const { t } = useI18n(); const qc = useQueryClient(); const pos = useGet<Pos[]>('hcm-pos', '/api/v1/hcm/positions');
  const [f, setF] = useState({ code: '', title: '', departmentId: '', headcount: '1', minSalary: '', maxSalary: '' }); const [err, setErr] = useState<string | null>(null);
  const create = async () => { setErr(null); try { await request('POST', '/api/v1/hcm/positions', { code: f.code, title: f.title, headcount: Number(f.headcount) || 1, ...(f.departmentId ? { departmentId: f.departmentId } : {}), ...(f.minSalary ? { minSalary: f.minSalary } : {}), ...(f.maxSalary ? { maxSalary: f.maxSalary } : {}) }); setF({ code: '', title: '', departmentId: '', headcount: '1', minSalary: '', maxSalary: '' }); void qc.invalidateQueries({ queryKey: ['hcm-pos'] }); } catch (e) { setErr(errText(e)); } };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: canManage ? 'minmax(0,3fr) minmax(0,1fr)' : '1fr', gap: 16 }}>
      <section className="panel" style={{ padding: 16 }}>
        <DataTable rows={pos.data ?? []} rowKey={(p) => p.id} exportName="positions" columns={[
          { id: 'code', header: t('hcm.code'), value: (p) => p.code }, { id: 'title', header: t('hcm.position'), value: (p) => p.title }, { id: 'dept', header: t('hcm.department'), value: (p) => p.department_name ?? '' },
          { id: 'fill', header: t('hcm.filled'), value: (p) => p.filled, format: (p) => `${p.filled} / ${p.headcount}`, align: 'right' },
          { id: 'band', header: t('hcm.band'), value: (p) => p.min_salary ?? '', format: (p) => (p.min_salary || p.max_salary ? `${p.min_salary ? money(p.min_salary) : '…'} – ${p.max_salary ? money(p.max_salary) : '…'}` : '—') },
        ]} />
      </section>
      {canManage && <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('hcm.newPosition')}</h2></div>
        <TextField label={t('hcm.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} /><TextField label={t('hcm.position')} value={f.title} onChange={(v) => setF({ ...f, title: v })} />
        <SelectField label={t('hcm.department')} value={f.departmentId} onChange={(v) => setF({ ...f, departmentId: v })} options={[{ value: '', label: '—' }, ...depts.map((d) => ({ value: d.id, label: d.name }))]} />
        <TextField label={t('hcm.headcount')} type="number" value={f.headcount} onChange={(v) => setF({ ...f, headcount: v })} /><TextField label={t('hcm.minSalary')} value={f.minSalary} onChange={(v) => setF({ ...f, minSalary: v })} /><TextField label={t('hcm.maxSalary')} value={f.maxSalary} onChange={(v) => setF({ ...f, maxSalary: v })} />
        {err && <p className="field-error" role="alert">{err}</p>}
        <button className="btn btn-primary" disabled={!f.code || !f.title} onClick={() => void create()}>{t('inv.save')}</button>
      </section>}
    </div>
  );
}

export function Hcm() {
  const { t } = useI18n(); const qc = useQueryClient(); const { me } = useSession();
  const has = (p: string) => !!me?.permissions.includes(p) || !!me?.permissions.includes('*');
  const canManage = has('hcm.employees.manage'); const canComp = has('hcm.compensation.read'); const canReveal = has('hcm.employees.reveal');
  const [tab, setTab] = useState<'emps' | 'chart' | 'pos'>('emps'); const [status, setStatus] = useState('active'); const [open, setOpen] = useState<string | null>(null); const [creating, setCreating] = useState(false);
  const emps = useGet<Emp[]>('hcm-emps', `/api/v1/hcm/employees${status ? `?status=${status}` : ''}`); const all = useGet<Emp[]>('hcm-emps-all', '/api/v1/hcm/employees');
  const chart = useGet<{ roots: Node[]; total: number }>('hcm-chart', '/api/v1/hcm/org-chart', tab === 'chart');
  const positions = useGet<Pos[]>('hcm-pos', '/api/v1/hcm/positions'); const depts = useGet<Dept[]>('hcm-depts', '/api/v1/org/departments');
  const refresh = () => { for (const key of ['hcm-emps', 'hcm-emps-all', 'hcm-chart', 'hcm-pos']) void qc.invalidateQueries({ queryKey: [key] }); };
  const cols = [
    { id: 'num', header: '#', value: (e: Emp) => e.employee_number }, { id: 'name', header: t('hcm.name'), value: (e: Emp) => `${e.last_name}, ${e.first_name}`, render: (e: Emp) => <button className="btn-link" onClick={() => setOpen(e.id)}>{e.last_name}, {e.first_name}</button> },
    { id: 'dept', header: t('hcm.department'), value: (e: Emp) => e.department_name ?? '' }, { id: 'pos', header: t('hcm.position'), value: (e: Emp) => e.position_title ?? '' }, { id: 'mgr', header: t('hcm.manager'), value: (e: Emp) => e.manager_name ?? '' },
    { id: 'hire', header: t('hcm.hireDate'), value: (e: Emp) => e.hire_date, format: (e: Emp) => d10(e.hire_date) },
    ...(canComp ? [{ id: 'pay', header: t('hcm.compensation'), value: (e: Emp) => Number(e.base_amount ?? 0), format: (e: Emp) => (e.base_amount ? `${money(e.base_amount)} / ${t(k(`hcm.pay.${e.pay_type}`))}` : '—'), align: 'right' as const }] : []),
    { id: 'st', header: t('hcm.status'), value: (e: Emp) => e.status, render: (e: Emp) => <span className={`badge${e.status === 'active' ? ' badge-active' : ''}`}>{t(k(`hcm.status.${e.status}`))}</span> },
  ];
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.people')}</div><h1>{t('nav.hcm')}</h1></div>{canManage && tab === 'emps' && <button className="btn btn-primary" onClick={() => setCreating(true)}>{t('hcm.newEmployee')}</button>}</div>
      <div className="tabs">{([['emps', 'hcm.tab.emps'], ['chart', 'hcm.tab.chart'], ['pos', 'hcm.tab.pos']] as const).map(([id, key]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(key)}</button>)}</div>
      {tab === 'emps' && <section className="panel" style={{ padding: 16 }}>
        <SelectField label={t('hcm.status')} value={status} onChange={setStatus} options={[{ value: 'active', label: t('hcm.status.active') }, { value: 'on_leave', label: t('hcm.status.on_leave') }, { value: 'terminated', label: t('hcm.status.terminated') }, { value: '', label: t('hcm.all') }]} />
        <DataTable rows={emps.data ?? []} columns={cols} rowKey={(e) => e.id} exportName="employees" />
      </section>}
      {tab === 'chart' && <section className="panel" style={{ padding: 16 }}>
        {!chart.data?.roots.length ? <p className="muted">{t('hcm.noOrg')}</p> : <ul style={{ margin: 0, padding: 0 }}>{chart.data.roots.map((n) => <OrgTree key={n.id} n={n} onOpen={setOpen} />)}</ul>}
      </section>}
      {tab === 'pos' && <Positions canManage={canManage} depts={depts.data ?? []} />}
      {creating && <EmployeeForm depts={depts.data ?? []} positions={positions.data ?? []} emps={all.data ?? []} canComp={has('hcm.compensation.manage')} onClose={() => setCreating(false)} onSaved={(id) => { setCreating(false); refresh(); setOpen(id); }} />}
      {open && <EmployeeDetail id={open} onClose={() => setOpen(null)} depts={depts.data ?? []} positions={positions.data ?? []} emps={all.data ?? []} canComp={canComp} canManage={canManage} canReveal={canReveal} onChanged={refresh} />}
    </>
  );
}
