import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { d10, Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { CheckField, SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const err = (e: unknown) => (e as Error).message;
const today = () => new Date().toISOString().slice(0, 10);
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };
interface Req { id: string; number: string; title: string; openings: number; status: string; applications: number; hires: number; position_title: string | null; department_name: string | null }
interface App { id: string; stage: string; rating: number | null; first_name: string; last_name: string; email: string | null; source: string | null; version: number; employee_id: string | null }
interface Tpl { id: string; name: string; tasks: { title: string; assigneeRole: string; dueDays: number }[] }
interface Summary { employee_id: string; name: string; total: number; done: number; overdue: number }
interface Task { id: string; title: string; assignee_role: string; due_date: string; status: string; overdue: boolean }
interface Cycle { id: string; name: string; start_date: string; end_date: string; status: string; reviews: number; completed: number }
interface Review { id: string; employee_name: string; reviewer_name: string | null; status: string; self_rating: number | null; manager_rating: number | null; goal_score: number | null; goals: { id: string; title: string; weight: number; progress: number }[] | null }
interface Course { id: string; code: string; name: string; hours: string; mandatory: boolean; validity_months: number | null }
interface Compliance { missing: { employee_id: string; employee_name: string; code: string; name: string; reason: string }[]; expiring: { employee_id: string; employee_name: string; code: string; expires_on: string }[] }
const STAGES = ['applied', 'screening', 'interview', 'offer', 'hired'];
const NEXT: Record<string, string> = { applied: 'screening', screening: 'interview', interview: 'offer' };

function useAct() {
  const qc = useQueryClient(); const [bad, setBad] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); } catch (e) { setBad(err(e)); } };
  return { bad, act, alert: bad ? <div className="alert alert-error">{bad}</div> : null };
}

function Applicants({ req, canManage, canHire, onClose }: { req: Req; canManage: boolean; canHire: boolean; onClose: () => void }) {
  const { t } = useI18n(); const apps = useGet<App[]>('tl-apps', `/api/v1/hcm/talent/requisitions/${req.id}/applications`); const tpls = useGet<Tpl[]>('tl-tpls', '/api/v1/hcm/talent/onboarding/templates');
  const { act, alert } = useAct(); const [f, setF] = useState({ firstName: '', lastName: '', email: '' }); const [hire, setHire] = useState<App | null>(null); const [h, setH] = useState({ hireDate: today(), baseAmount: '', payType: 'salary', payFrequency: 'biweekly', templateId: '' });
  const move = (a: App, stage: string) => act(() => request('POST', `/api/v1/hcm/talent/applications/${a.id}/move`, { stage, version: a.version }));
  return (
    <Modal title={`${req.number} · ${req.title}`} onClose={onClose} wide>
      {alert}
      <DataTable rows={apps.data ?? []} rowKey={(a) => a.id} exportName={req.number} columns={[
        { id: 'n', header: t('hcm.name'), value: (a) => `${a.first_name} ${a.last_name}` }, { id: 'e', header: 'Email', value: (a) => a.email ?? '' },
        { id: 's', header: t('hcm.status'), value: (a) => a.stage, render: (a) => <span className={`badge${a.stage === 'hired' ? ' badge-active' : ''}`}>{t(k(`tal.stage.${a.stage}`))}</span> },
        { id: 'a', header: '', value: () => '', render: (a) => canManage ? <span style={{ whiteSpace: 'nowrap' }}>
          {NEXT[a.stage] && <button className="btn btn-small" onClick={() => void move(a, NEXT[a.stage]!)}>→ {t(k(`tal.stage.${NEXT[a.stage]}`))}</button>} {a.stage === 'offer' && canHire && <button className="btn btn-small btn-primary" onClick={() => setHire(a)}>{t('tal.hire')}</button>}
          {STAGES.slice(0, 4).includes(a.stage) && <> <button className="btn-link" onClick={() => void move(a, 'rejected')}>{t('tal.reject')}</button></>}</span> : null },
      ]} />
      {canManage && req.status === 'open' && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 12, flexWrap: 'wrap' }}>
        <TextField label={t('tal.firstName')} value={f.firstName} onChange={(v) => setF({ ...f, firstName: v })} /><TextField label={t('tal.lastName')} value={f.lastName} onChange={(v) => setF({ ...f, lastName: v })} /><TextField label="Email" value={f.email} onChange={(v) => setF({ ...f, email: v })} />
        <button className="btn btn-primary" disabled={!f.firstName || !f.lastName} onClick={() => void act(() => request('POST', `/api/v1/hcm/talent/requisitions/${req.id}/applications`, { ...f, email: f.email || null }).then(() => setF({ firstName: '', lastName: '', email: '' })))}>{t('tal.addCandidate')}</button>
      </div>}
      {hire && <div className="panel" style={{ padding: 12, marginTop: 12 }}>
        <strong>{t('tal.hire')}: {hire.first_name} {hire.last_name}</strong>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <TextField label={t('tal.hireDate')} type="date" value={h.hireDate} onChange={(v) => setH({ ...h, hireDate: v })} />
          <SelectField label={t('tal.payType')} value={h.payType} onChange={(v) => setH({ ...h, payType: v })} options={[{ value: 'salary', label: t('tal.salary') }, { value: 'hourly', label: t('tal.hourly') }]} />
          <TextField label={t('tal.baseAmount')} value={h.baseAmount} onChange={(v) => setH({ ...h, baseAmount: v })} />
          <SelectField label={t('tal.template')} value={h.templateId} onChange={(v) => setH({ ...h, templateId: v })} options={[{ value: '', label: '—' }, ...(tpls.data ?? []).map((x) => ({ value: x.id, label: x.name }))]} />
          <button className="btn btn-primary" disabled={!h.baseAmount} onClick={() => void act(() => request('POST', `/api/v1/hcm/talent/applications/${hire.id}/hire`, { hireDate: h.hireDate, version: hire.version, templateId: h.templateId || null, contract: { payType: h.payType, baseAmount: h.baseAmount, payFrequency: h.payFrequency, startDate: h.hireDate, flsaExempt: h.payType === 'salary' } }).then(() => setHire(null)))}>{t('tal.confirmHire')}</button>
        </div>
      </div>}
    </Modal>
  );
}

function Recruiting({ canManage, canHire }: { canManage: boolean; canHire: boolean }) {
  const { t } = useI18n(); const reqs = useGet<Req[]>('tl-reqs', '/api/v1/hcm/talent/requisitions'); const { act, alert } = useAct(); const [open, setOpen] = useState<Req | null>(null); const [f, setF] = useState({ title: '', openings: '1' });
  return (
    <section className="panel" style={{ padding: 16 }}>
      {alert}<div className="panel-head"><h2>{t('tal.requisitions')}</h2></div>
      <DataTable rows={reqs.data ?? []} rowKey={(r) => r.id} exportName="requisitions" columns={[
        { id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r)}>{r.number}</button> }, { id: 't', header: t('tal.title'), value: (r) => r.title },
        { id: 'o', header: t('tal.openings'), value: (r) => r.openings, align: 'right' }, { id: 'a', header: t('tal.applicants'), value: (r) => r.applications, align: 'right' }, { id: 'h', header: t('tal.hires'), value: (r) => r.hires, align: 'right' },
        { id: 's', header: t('hcm.status'), value: (r) => r.status, render: (r) => <span className={`badge${r.status === 'open' ? ' badge-active' : ''}`}>{t(k(`tal.req.${r.status}`))}</span> },
        { id: 'x', header: '', value: () => '', render: (r) => canManage ? <span>{r.status === 'draft' && <button className="btn btn-small" onClick={() => void act(() => request('POST', `/api/v1/hcm/talent/requisitions/${r.id}/status`, { status: 'open' }))}>{t('tal.open')}</button>}{(r.status === 'draft' || r.status === 'open') && <button className="btn-link" onClick={() => void act(() => request('POST', `/api/v1/hcm/talent/requisitions/${r.id}/status`, { status: 'closed' }))}>{t('tal.close')}</button>}</span> : null },
      ]} />
      {canManage && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 12 }}><TextField label={t('tal.title')} value={f.title} onChange={(v) => setF({ ...f, title: v })} /><TextField label={t('tal.openings')} value={f.openings} onChange={(v) => setF({ ...f, openings: v })} />
        <button className="btn btn-primary" disabled={!f.title} onClick={() => void act(() => request('POST', '/api/v1/hcm/talent/requisitions', { title: f.title, openings: Number(f.openings) || 1 }).then(() => setF({ title: '', openings: '1' })))}>{t('tal.newRequisition')}</button></div>}
      {open && <Applicants req={open} canManage={canManage} canHire={canHire} onClose={() => setOpen(null)} />}
    </section>
  );
}

function Onboarding({ canManage }: { canManage: boolean }) {
  const { t } = useI18n(); const sum = useGet<Summary[]>('tl-sum', '/api/v1/hcm/talent/onboarding/summary'); const tpls = useGet<Tpl[]>('tl-tpls', '/api/v1/hcm/talent/onboarding/templates'); const [emp, setEmp] = useState<string | null>(null);
  const tasks = useGet<Task[]>('tl-tasks', `/api/v1/hcm/talent/onboarding/employees/${emp}/tasks`, !!emp); const { act, alert } = useAct();
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 16 }}>
      <section className="panel" style={{ padding: 16 }}>{alert}<div className="panel-head"><h2>{t('tal.inProgress')}</h2></div>
        <DataTable rows={sum.data ?? []} rowKey={(r) => r.employee_id} exportName="onboarding" columns={[
          { id: 'n', header: t('hcm.name'), value: (r) => r.name, render: (r) => <button className="btn-link" onClick={() => setEmp(r.employee_id)}>{r.name}</button> },
          { id: 'p', header: t('tal.progress'), value: (r) => r.done / r.total, format: (r) => `${r.done}/${r.total}` }, { id: 'o', header: t('tal.overdue'), value: (r) => r.overdue, render: (r) => r.overdue ? <span style={{ color: '#a1262b' }}>{r.overdue}</span> : '—', align: 'right' },
        ]} />
        {emp && <table className="data-table" style={{ width: '100%', marginTop: 12 }}><tbody>{(tasks.data ?? []).map((x) => <tr key={x.id} style={{ opacity: x.status === 'pending' ? 1 : 0.55 }}><td>{x.title}</td><td>{t(k(`tal.role.${x.assignee_role}`))}</td><td style={{ color: x.overdue ? '#a1262b' : undefined }}>{d10(x.due_date)}</td>
          <td>{x.status === 'pending' && canManage ? <button className="btn btn-small" onClick={() => void act(() => request('POST', `/api/v1/hcm/talent/onboarding/tasks/${x.id}/complete`, {}))}>{t('tal.done')}</button> : <span className="badge">{x.status}</span>}</td></tr>)}</tbody></table>}
      </section>
      <section className="panel" style={{ padding: 16 }}><div className="panel-head"><h2>{t('tal.templates')}</h2></div>
        {(tpls.data ?? []).map((x) => <div key={x.id} style={{ marginBottom: 12 }}><strong>{x.name}</strong><ul style={{ margin: '4px 0 0 18px' }}>{x.tasks.map((y, i) => <li key={i}>{y.title} <span className="muted small">· {t(k(`tal.role.${y.assigneeRole}`))} · +{y.dueDays}d</span></li>)}</ul></div>)}
      </section>
    </div>
  );
}

function Performance({ canManage }: { canManage: boolean }) {
  const { t } = useI18n(); const cycles = useGet<Cycle[]>('tl-cycles', '/api/v1/hcm/talent/performance/cycles'); const [sel, setSel] = useState(''); const cur = sel || cycles.data?.[0]?.id || '';
  const reviews = useGet<Review[]>('tl-reviews', `/api/v1/hcm/talent/performance/cycles/${cur}/reviews`, !!cur); const { act, alert } = useAct(); const [f, setF] = useState({ name: '', startDate: today(), endDate: today() }); const [r, setR] = useState<{ id: string; kind: 'self' | 'manager'; rating: string; comments: string } | null>(null);
  const stars = (n: number | null) => (n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '—');
  return (
    <section className="panel" style={{ padding: 16 }}>{alert}
      <div className="panel-head"><h2>{t('tal.cycles')}</h2></div>
      <SelectField label={t('tal.cycle')} value={cur} onChange={setSel} options={(cycles.data ?? []).map((c) => ({ value: c.id, label: `${c.name} · ${t(k(`tal.cyc.${c.status}`))} (${c.completed}/${c.reviews})` }))} />
      {canManage && cycles.data?.find((c) => c.id === cur)?.status === 'draft' && <button className="btn btn-primary" onClick={() => void act(() => request('POST', `/api/v1/hcm/talent/performance/cycles/${cur}/open`))}>{t('tal.openCycle')}</button>}
      {canManage && cycles.data?.find((c) => c.id === cur)?.status === 'open' && <button className="btn" onClick={() => void act(() => request('POST', `/api/v1/hcm/talent/performance/cycles/${cur}/close`))}>{t('tal.closeCycle')}</button>}
      <DataTable rows={reviews.data ?? []} rowKey={(x) => x.id} exportName="reviews" columns={[
        { id: 'e', header: t('hcm.name'), value: (x) => x.employee_name }, { id: 'm', header: t('tal.reviewer'), value: (x) => x.reviewer_name ?? '' },
        { id: 'sr', header: t('tal.selfRating'), value: (x) => x.self_rating ?? 0, render: (x) => stars(x.self_rating) }, { id: 'mr', header: t('tal.managerRating'), value: (x) => x.manager_rating ?? 0, render: (x) => stars(x.manager_rating) },
        { id: 'g', header: t('tal.goals'), value: (x) => x.goal_score ?? -1, render: (x) => (x.goal_score === null ? '—' : `${x.goal_score}%`) },
        { id: 's', header: t('hcm.status'), value: (x) => x.status, render: (x) => <span className="badge">{t(k(`tal.rev.${x.status}`))}</span> },
        { id: 'a', header: '', value: () => '', render: (x) => x.status === 'pending' ? <button className="btn btn-small" onClick={() => setR({ id: x.id, kind: 'self', rating: '3', comments: '' })}>{t('tal.selfAssess')}</button> : x.status === 'self_done' ? <button className="btn btn-small" onClick={() => setR({ id: x.id, kind: 'manager', rating: '3', comments: '' })}>{t('tal.managerReview')}</button> : null },
      ]} />
      {r && <Modal title={t(r.kind === 'self' ? 'tal.selfAssess' : 'tal.managerReview')} onClose={() => setR(null)}>
        <SelectField label={t('tal.rating')} value={r.rating} onChange={(v) => setR({ ...r, rating: v })} options={['1', '2', '3', '4', '5'].map((v) => ({ value: v, label: `${v} ${'★'.repeat(Number(v))}` }))} /><TextField label={t('tal.comments')} value={r.comments} onChange={(v) => setR({ ...r, comments: v })} />
        <button className="btn btn-primary" onClick={() => void act(() => request('POST', `/api/v1/hcm/talent/performance/reviews/${r.id}/${r.kind}`, { rating: Number(r.rating), comments: r.comments || null }).then(() => setR(null)))}>{t('inv.save')}</button>
      </Modal>}
      {canManage && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 12, flexWrap: 'wrap' }}><TextField label={t('hcm.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} /><TextField label={t('hcm.from')} type="date" value={f.startDate} onChange={(v) => setF({ ...f, startDate: v })} /><TextField label={t('hcm.to')} type="date" value={f.endDate} onChange={(v) => setF({ ...f, endDate: v })} />
        <button className="btn" disabled={!f.name} onClick={() => void act(() => request('POST', '/api/v1/hcm/talent/performance/cycles', f))}>{t('tal.newCycle')}</button></div>}
    </section>
  );
}

function Training({ canManage }: { canManage: boolean }) {
  const { t } = useI18n(); const courses = useGet<Course[]>('tl-courses', '/api/v1/hcm/talent/training/courses'); const comp = useGet<Compliance>('tl-comp', '/api/v1/hcm/talent/training/compliance?days=60'); const { act, alert } = useAct();
  const [f, setF] = useState({ code: '', name: '', hours: '', mandatory: false, validityMonths: '' });
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 16 }}>
      <section className="panel" style={{ padding: 16 }}>{alert}<div className="panel-head"><h2>{t('tal.courses')}</h2></div>
        <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('hcm.code')}</th><th>{t('hcm.name')}</th><th>{t('tal.mandatory')}</th><th>{t('tal.validity')}</th></tr></thead>
          <tbody>{(courses.data ?? []).map((c) => <tr key={c.id}><td>{c.code}</td><td>{c.name}</td><td>{c.mandatory ? '✓' : ''}</td><td>{c.validity_months ? `${c.validity_months} ${t('tal.months')}` : '—'}</td></tr>)}</tbody></table>
        {canManage && <div style={{ marginTop: 12 }}><TextField label={t('hcm.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} /><TextField label={t('hcm.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} /><TextField label={t('tal.validityMonths')} value={f.validityMonths} onChange={(v) => setF({ ...f, validityMonths: v })} /><CheckField label={t('tal.mandatory')} checked={f.mandatory} onChange={(v) => setF({ ...f, mandatory: v })} />
          <button className="btn btn-primary" disabled={!f.code || !f.name} onClick={() => void act(() => request('POST', '/api/v1/hcm/talent/training/courses', { code: f.code, name: f.name, mandatory: f.mandatory, validityMonths: f.validityMonths ? Number(f.validityMonths) : null }).then(() => setF({ code: '', name: '', hours: '', mandatory: false, validityMonths: '' })))}>{t('inv.save')}</button></div>}
      </section>
      <section className="panel" style={{ padding: 16 }}><div className="panel-head"><h2>{t('tal.compliance')}</h2></div>
        <DataTable rows={comp.data?.missing ?? []} rowKey={(m) => m.employee_id + m.code} exportName="compliance" empty={t('tal.allCompliant')} columns={[{ id: 'n', header: t('hcm.name'), value: (m) => m.employee_name }, { id: 'c', header: t('tal.course'), value: (m) => m.name }, { id: 'r', header: t('hcm.status'), value: (m) => m.reason, render: (m) => <span className="badge" style={{ color: '#a1262b' }}>{t(k(`tal.reason.${m.reason}`))}</span> }]} />
        {!!comp.data?.expiring.length && <><h3 style={{ marginTop: 12 }}>{t('tal.expiring')}</h3><table className="data-table" style={{ width: '100%' }}><tbody>{comp.data.expiring.map((x) => <tr key={x.employee_id + x.code}><td>{x.employee_name}</td><td>{x.code}</td><td>{d10(x.expires_on)}</td></tr>)}</tbody></table></>}
      </section>
    </div>
  );
}

export function Talent() {
  const { t } = useI18n(); const { me } = useSession(); const has = (p: string) => !!me?.permissions.includes(p);
  const tabs = [...(has('hcm.recruiting.read') ? [['rec', 'tal.tab.recruiting'] as const] : []), ...(has('hcm.onboarding.read') ? [['onb', 'tal.tab.onboarding'] as const] : []), ...(has('hcm.performance.self') ? [['perf', 'tal.tab.performance'] as const] : []), ...(has('hcm.training.read') ? [['trn', 'tal.tab.training'] as const] : [])];
  const [tab, setTab] = useState(''); const cur = tabs.some(([id]) => id === tab) ? tab : tabs[0]?.[0];
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.people')}</div><h1>{t('nav.talent')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, key]) => <button key={id} className={`tab${cur === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(key)}</button>)}</div>
      {cur === 'rec' && <Recruiting canManage={has('hcm.recruiting.manage')} canHire={has('hcm.recruiting.hire')} />}
      {cur === 'onb' && <Onboarding canManage={has('hcm.onboarding.manage')} />}
      {cur === 'perf' && <Performance canManage={has('hcm.performance.manage')} />}
      {cur === 'trn' && <Training canManage={has('hcm.training.manage')} />}
    </>
  );
}
