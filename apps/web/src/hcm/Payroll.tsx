import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { d10, Modal, money } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { CheckField, SelectField, TextField } from '../shell/forms';

interface Run { id: string; run_number: string; frequency: string; period_start: string; period_end: string; pay_date: string; status: string; employees: number; gross: string; net: string; version: number }
interface Line { id: string; employee_id: string; employee_name: string; region: string; state: string | null; regular_hours: string | null; overtime_hours: string | null; other_earnings: string; gross: string; net: string; employee_taxes: Record<string, string>; employer_taxes: Record<string, string>; warnings: string[] }
interface RunDetail extends Run { lines: Line[]; totals: { gross: string; net: string; employeeTaxes: string; employerTaxes: string } }
interface Emp { id: string; first_name: string; last_name: string; status: string }
interface Profile { filing_status: string; multiple_jobs: boolean; dependents_credit: string; other_income: string; deductions: string; extra_withholding: string; exempt: boolean; state_extra: string; pr_exemption: string; chauffeur: boolean; version: number }
interface Cfg { config: { taxYear: number; verified: boolean; note: string; fica: Record<string, string>; futa: Record<string, string>; stateWithholding: Record<string, string>; suta: Record<string, { rate: string; wageBase: string }>; pr: Record<string, unknown> }; version: number }
type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const err = (e: unknown) => (e as Error).message;
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };
const today = () => new Date().toISOString().slice(0, 10);
const sumTax = (t: Record<string, string>) => Object.values(t).reduce((a, v) => a + Number(v), 0);

function NewRun({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useI18n(); const [f, setF] = useState({ frequency: 'biweekly', periodStart: today(), periodEnd: today(), payDate: today() }); const [bad, setBad] = useState<string | null>(null);
  return (
    <Modal title={t('pay.newRun')} onClose={onClose}>
      {bad && <div className="alert alert-error">{bad}</div>}
      <SelectField label={t('pay.frequency')} value={f.frequency} onChange={(v) => setF({ ...f, frequency: v })} options={['weekly', 'biweekly', 'semimonthly', 'monthly'].map((v) => ({ value: v, label: t(k(`pay.freq.${v}`)) }))} />
      <TextField label={t('pay.periodStart')} type="date" value={f.periodStart} onChange={(v) => setF({ ...f, periodStart: v })} /><TextField label={t('pay.periodEnd')} type="date" value={f.periodEnd} onChange={(v) => setF({ ...f, periodEnd: v })} /><TextField label={t('pay.payDate')} type="date" value={f.payDate} onChange={(v) => setF({ ...f, payDate: v })} />
      <button className="btn btn-primary" onClick={() => void request<{ id: string }>('POST', '/api/v1/hcm/payroll/runs', f).then((r) => onCreated(r.id)).catch((e) => setBad(err(e)))}>{t('pay.calculate')}</button>
    </Modal>
  );
}

function RunView({ id, canManage, canApprove, onClose }: { id: string; canManage: boolean; canApprove: boolean; onClose: () => void }) {
  const { t } = useI18n(); const qc = useQueryClient(); const q = useGet<RunDetail>('pay-run', `/api/v1/hcm/payroll/runs/${id}`); const [bad, setBad] = useState<string | null>(null); const [edit, setEdit] = useState<Line | null>(null); const [other, setOther] = useState('');
  const run = q.data; const draft = run?.status === 'draft';
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['pay-run'] }); void qc.invalidateQueries({ queryKey: ['pay-runs'] }); };
  const act = async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); refresh(); } catch (e) { setBad(err(e)); } };
  return (
    <Modal title={run ? `${run.run_number} · ${d10(run.period_start)} → ${d10(run.period_end)}` : '…'} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      {run && <>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
          {([['pay.gross', run.totals.gross], ['pay.employeeTaxes', run.totals.employeeTaxes], ['pay.net', run.totals.net], ['pay.employerTaxes', run.totals.employerTaxes]] as const).map(([key, v]) => <div key={key} className="panel" style={{ padding: 10, minWidth: 140 }}><div className="muted small">{t(key)}</div><div style={{ fontSize: 20, fontWeight: 600 }}>${money(v)}</div></div>)}
          <div className="panel" style={{ padding: 10 }}><div className="muted small">{t('hcm.status')}</div><span className="badge">{t(k(`pay.st.${run.status}`))}</span></div>
        </div>
        <DataTable rows={run.lines} rowKey={(l) => l.id} exportName={run.run_number} columns={[
          { id: 'n', header: t('hcm.name'), value: (l) => l.employee_name, render: (l) => <span>{l.employee_name} <span className="muted small">{l.region === 'PR' ? 'PR' : l.state ?? ''}</span>{l.warnings.length > 0 && <span title={l.warnings.join('\n')} style={{ color: '#9a6700' }}> ⚠ {l.warnings.length}</span>}</span> },
          { id: 'h', header: t('pay.hours'), value: (l) => (l.regular_hours === null ? '' : `${l.regular_hours} / ${l.overtime_hours ?? 0}`) },
          { id: 'g', header: t('pay.gross'), value: (l) => Number(l.gross), format: (l) => money(l.gross), align: 'right' },
          { id: 'f', header: t('pay.incomeTax'), value: (l) => Number(l.employee_taxes.fed ?? 0) + Number(l.employee_taxes.prIncome ?? 0), format: (l) => money(Number(l.employee_taxes.fed ?? 0) + Number(l.employee_taxes.prIncome ?? 0)), align: 'right' },
          { id: 's', header: t('pay.state'), value: (l) => Number(l.employee_taxes.state ?? 0), format: (l) => money(l.employee_taxes.state ?? 0), align: 'right' },
          { id: 'fica', header: 'FICA', value: (l) => Number(l.employee_taxes.ss ?? 0) + Number(l.employee_taxes.medicare ?? 0) + Number(l.employee_taxes.medicareAdd ?? 0), format: (l) => money(Number(l.employee_taxes.ss ?? 0) + Number(l.employee_taxes.medicare ?? 0) + Number(l.employee_taxes.medicareAdd ?? 0)), align: 'right' },
          { id: 'x', header: t('pay.otherTaxes'), value: (l) => Number(l.employee_taxes.sinot ?? 0), format: (l) => money(l.employee_taxes.sinot ?? 0), align: 'right', hidden: true },
          { id: 'tt', header: t('pay.employeeTaxes'), value: (l) => sumTax(l.employee_taxes), format: (l) => money(sumTax(l.employee_taxes)), align: 'right' },
          { id: 'net', header: t('pay.net'), value: (l) => Number(l.net), format: (l) => money(l.net), align: 'right' },
          { id: 'er', header: t('pay.employerTaxes'), value: (l) => sumTax(l.employer_taxes), format: (l) => money(sumTax(l.employer_taxes)), align: 'right', hidden: true },
          { id: 'a', header: '', value: () => '', render: (l) => draft && canManage ? <button className="btn-link" onClick={() => { setEdit(l); setOther(l.other_earnings); }}>{t('pay.adjust')}</button> : null },
        ]} />
        {edit && <div className="panel" style={{ padding: 12, marginTop: 12, display: 'flex', gap: 8, alignItems: 'end' }}>
          <strong style={{ alignSelf: 'center' }}>{edit.employee_name}</strong><TextField label={t('pay.otherEarnings')} value={other} onChange={setOther} />
          <button className="btn btn-primary" onClick={() => void act(() => request('PUT', `/api/v1/hcm/payroll/runs/${id}/lines/${edit.id}`, { otherEarnings: other }).then(() => setEdit(null)))}>{t('inv.save')}</button>
        </div>}
        {draft && <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          {canApprove && <button className="btn btn-primary" onClick={() => void act(() => request('POST', `/api/v1/hcm/payroll/runs/${id}/approve`, { version: run.version }))}>{t('pay.approve')}</button>}
          {canApprove && <button className="btn" onClick={() => void act(() => request('POST', `/api/v1/hcm/payroll/runs/${id}/void`))}>{t('pay.void')}</button>}
        </div>}
      </>}
    </Modal>
  );
}

function Runs({ canManage, canApprove }: { canManage: boolean; canApprove: boolean }) {
  const { t } = useI18n(); const qc = useQueryClient(); const runs = useGet<Run[]>('pay-runs', '/api/v1/hcm/payroll/runs'); const [open, setOpen] = useState<string | null>(null); const [creating, setCreating] = useState(false);
  return (
    <section className="panel" style={{ padding: 16 }}>
      <div className="panel-head"><h2>{t('pay.runs')}</h2>{canManage && <button className="btn btn-primary" onClick={() => setCreating(true)}>{t('pay.newRun')}</button>}</div>
      <DataTable rows={runs.data ?? []} rowKey={(r) => r.id} exportName="pay-runs" columns={[
        { id: 'n', header: t('pay.run'), value: (r) => r.run_number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.run_number}</button> },
        { id: 'p', header: t('pay.period'), value: (r) => r.period_start, format: (r) => `${d10(r.period_start)} → ${d10(r.period_end)}` }, { id: 'd', header: t('pay.payDate'), value: (r) => r.pay_date, format: (r) => d10(r.pay_date) },
        { id: 'f', header: t('pay.frequency'), value: (r) => r.frequency, format: (r) => t(k(`pay.freq.${r.frequency}`)) }, { id: 'e', header: t('pay.employees'), value: (r) => r.employees, align: 'right' },
        { id: 'g', header: t('pay.gross'), value: (r) => Number(r.gross), format: (r) => money(r.gross), align: 'right' }, { id: 'net', header: t('pay.net'), value: (r) => Number(r.net), format: (r) => money(r.net), align: 'right' },
        { id: 's', header: t('hcm.status'), value: (r) => r.status, render: (r) => <span className={`badge${r.status === 'approved' ? ' badge-active' : ''}`}>{t(k(`pay.st.${r.status}`))}</span> },
      ]} />
      {creating && <NewRun onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); void qc.invalidateQueries({ queryKey: ['pay-runs'] }); setOpen(id); }} />}
      {open && <RunView id={open} canManage={canManage} canApprove={canApprove} onClose={() => setOpen(null)} />}
    </section>
  );
}

function Profiles({ canManage }: { canManage: boolean }) {
  const { t } = useI18n(); const emps = useGet<Emp[]>('pay-emps', '/api/v1/hcm/employees'); const [id, setId] = useState(''); const prof = useGet<Profile>('pay-prof', `/api/v1/hcm/payroll/employees/${id}/profile`, !!id);
  const [f, setF] = useState<Partial<Record<string, string | boolean>>>({}); const [bad, setBad] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null); const qc = useQueryClient();
  const p = prof.data; const val = (key: string, fallback: string | boolean | undefined) => (f[key] ?? fallback) as never;
  const save = async () => {
    if (!p) return; setBad(null); setMsg(null);
    try { await request('PUT', `/api/v1/hcm/payroll/employees/${id}/profile`, { ...f, version: p.version }); setF({}); setMsg(t('pay.saved')); void qc.invalidateQueries({ queryKey: ['pay-prof'] }); } catch (e) { setBad(err(e)); }
  };
  return (
    <section className="panel" style={{ padding: 16, maxWidth: 640 }}>
      <div className="panel-head"><h2>{t('pay.taxProfile')}</h2></div>
      <SelectField label={t('hcm.name')} value={id} onChange={(v) => { setId(v); setF({}); }} options={[{ value: '', label: '—' }, ...(emps.data ?? []).filter((e) => e.status !== 'terminated').map((e) => ({ value: e.id, label: `${e.first_name} ${e.last_name}` }))]} />
      {bad && <div className="alert alert-error">{bad}</div>}{msg && <div className="alert">{msg}</div>}
      {p && <>
        <SelectField label={t('pay.filing')} value={val('filingStatus', p.filing_status)} onChange={(v) => setF({ ...f, filingStatus: v })} options={['single', 'married_joint', 'head_of_household'].map((v) => ({ value: v, label: t(k(`pay.fs.${v}`)) }))} />
        <CheckField label={t('pay.multipleJobs')} checked={val('multipleJobs', p.multiple_jobs)} onChange={(v) => setF({ ...f, multipleJobs: v })} />
        <TextField label={t('pay.dependentsCredit')} value={val('dependentsCredit', p.dependents_credit)} onChange={(v) => setF({ ...f, dependentsCredit: v })} />
        <TextField label={t('pay.otherIncome')} value={val('otherIncome', p.other_income)} onChange={(v) => setF({ ...f, otherIncome: v })} />
        <TextField label={t('pay.deductions')} value={val('deductions', p.deductions)} onChange={(v) => setF({ ...f, deductions: v })} />
        <TextField label={t('pay.extra')} value={val('extraWithholding', p.extra_withholding)} onChange={(v) => setF({ ...f, extraWithholding: v })} />
        <TextField label={t('pay.stateExtra')} value={val('stateExtra', p.state_extra)} onChange={(v) => setF({ ...f, stateExtra: v })} />
        <TextField label={t('pay.prExemption')} value={val('prExemption', p.pr_exemption)} onChange={(v) => setF({ ...f, prExemption: v })} />
        <CheckField label={t('pay.chauffeur')} checked={val('chauffeur', p.chauffeur)} onChange={(v) => setF({ ...f, chauffeur: v })} />
        <CheckField label={t('pay.exempt')} checked={val('exempt', p.exempt)} onChange={(v) => setF({ ...f, exempt: v })} />
        {canManage && <button className="btn btn-primary" onClick={() => void save()}>{t('inv.save')}</button>}
      </>}
    </section>
  );
}

function Config({ canManage }: { canManage: boolean }) {
  const { t } = useI18n(); const qc = useQueryClient(); const year = new Date().getFullYear(); const c = useGet<Cfg>('pay-cfg', `/api/v1/hcm/payroll/config?year=${year}`);
  const [st, setSt] = useState({ state: '', wh: '', suta: '', base: '' }); const [bad, setBad] = useState<string | null>(null);
  const cfg = c.data?.config;
  const patch = async (body: Record<string, unknown>) => { setBad(null); try { await request('PUT', `/api/v1/hcm/payroll/config?year=${year}`, { ...body, version: c.data?.version }); void qc.invalidateQueries({ queryKey: ['pay-cfg'] }); } catch (e) { setBad(err(e)); } };
  if (!cfg) return null;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 16 }}>
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('pay.taxConfig')} {cfg.taxYear}</h2><span className={`badge${cfg.verified ? ' badge-active' : ''}`}>{cfg.verified ? t('pay.verified') : t('pay.unverified')}</span></div>
        <p className="muted small">{t('pay.configNote')}</p>
        <table className="data-table" style={{ width: '100%' }}><tbody>
          <tr><td>{t('pay.ss')}</td><td>{(Number(cfg.fica.ssRate) * 100).toFixed(2)}% · ${money(cfg.fica.ssWageBase ?? 0)}</td></tr><tr><td>Medicare</td><td>{(Number(cfg.fica.medicareRate) * 100).toFixed(2)}% (+{(Number(cfg.fica.addMedicareRate) * 100).toFixed(1)}% &gt; ${money(cfg.fica.addMedicareThreshold ?? 0)})</td></tr>
          <tr><td>FUTA</td><td>{(Number(cfg.futa.rate) * 100).toFixed(2)}% · ${money(cfg.futa.wageBase ?? 0)}</td></tr>
        </tbody></table>
        {canManage && <button className="btn" style={{ marginTop: 12 }} onClick={() => void patch({ verified: !cfg.verified })}>{cfg.verified ? t('pay.markUnverified') : t('pay.markVerified')}</button>}
        {bad && <div className="alert alert-error">{bad}</div>}
      </section>
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('pay.states')}</h2></div>
        <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('pay.state')}</th><th>{t('pay.stateRate')}</th><th>SUTA</th></tr></thead>
          <tbody>{[...new Set([...Object.keys(cfg.stateWithholding), ...Object.keys(cfg.suta)])].sort().map((s) => <tr key={s}><td>{s}</td><td>{cfg.stateWithholding[s] !== undefined ? `${(Number(cfg.stateWithholding[s]) * 100).toFixed(2)}%` : '—'}</td><td>{cfg.suta[s] ? `${(Number(cfg.suta[s]!.rate) * 100).toFixed(2)}% · $${money(cfg.suta[s]!.wageBase)}` : '—'}</td></tr>)}</tbody></table>
        {canManage && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginTop: 12 }}>
          <TextField label={t('pay.state')} value={st.state} onChange={(v) => setSt({ ...st, state: v.toUpperCase().slice(0, 2) })} /><TextField label={t('pay.stateRateFrac')} value={st.wh} onChange={(v) => setSt({ ...st, wh: v })} /><TextField label={t('pay.sutaRate')} value={st.suta} onChange={(v) => setSt({ ...st, suta: v })} /><TextField label={t('pay.sutaBase')} value={st.base} onChange={(v) => setSt({ ...st, base: v })} />
          <button className="btn btn-primary" disabled={st.state.length !== 2} onClick={() => void patch({ ...(st.wh ? { stateWithholding: { ...cfg.stateWithholding, [st.state]: st.wh } } : {}), ...(st.suta && st.base ? { suta: { ...cfg.suta, [st.state]: { rate: st.suta, wageBase: st.base } } } : {}) })}>{t('inv.save')}</button>
        </div>}
      </section>
    </div>
  );
}

function Reports() {
  const { t } = useI18n(); const year = new Date().getFullYear(); const [quarter, setQuarter] = useState(String(Math.ceil((new Date().getMonth() + 1) / 3)));
  const us = useGet<Record<string, string>>('pay-941', `/api/v1/hcm/payroll/reports/941?year=${year}&quarter=${quarter}`); const pr = useGet<Record<string, string>>('pay-941pr', `/api/v1/hcm/payroll/reports/941?year=${year}&quarter=${quarter}&region=PR`);
  const annual = useGet<Record<string, string>[]>('pay-annual', `/api/v1/hcm/payroll/reports/annual?year=${year}`); const prq = useGet<{ employees: Record<string, string>[]; employer: Record<string, string> }>('pay-prq', `/api/v1/hcm/payroll/reports/pr-quarterly?year=${year}&quarter=${quarter}`);
  const card = (f: Record<string, string> | undefined) => f && <section className="panel" style={{ padding: 16 }}><div className="panel-head"><h2>Form {f.form} · {f.year} Q{f.quarter}</h2></div>
    <table className="data-table" style={{ width: '100%' }}><tbody>{([['pay.rep.employees', f.employees], ['pay.rep.wages', money(f.wages ?? 0)], ['pay.rep.incomeTax', money(f.incomeTaxWithheld ?? 0)], ['pay.rep.ss', money(f.socialSecurityTax ?? 0)], ['pay.rep.medicare', money(f.medicareTax ?? 0)], ['pay.rep.total', money(f.totalTaxes ?? 0)]] as const).map(([key, v]) => <tr key={key}><td>{t(key)}</td><td style={{ textAlign: 'right' }}>{v}</td></tr>)}</tbody></table></section>;
  return (
    <>
      <div style={{ width: 160 }}><SelectField label={t('pay.quarter')} value={quarter} onChange={setQuarter} options={['1', '2', '3', '4'].map((q) => ({ value: q, label: `Q${q}` }))} /></div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 16, margin: '12px 0' }}>{card(us.data)}{card(pr.data)}</div>
      <section className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <div className="panel-head"><h2>{t('pay.annual')} {year}</h2></div>
        <DataTable rows={annual.data ?? []} rowKey={(r) => r.employeeId ?? ''} exportName={`w2-${year}`} columns={[
          { id: 'n', header: t('hcm.name'), value: (r) => r.name ?? '' }, { id: 'f', header: t('pay.form'), value: (r) => r.form ?? '' }, { id: 'ssn', header: 'SSN', value: (r) => r.ssn ?? '' },
          { id: 'w', header: t('pay.rep.wages'), value: (r) => Number(r.wages), format: (r) => money(r.wages ?? 0), align: 'right' }, { id: 'i', header: t('pay.rep.incomeTax'), value: (r) => Number(r.incomeTaxWithheld), format: (r) => money(r.incomeTaxWithheld ?? 0), align: 'right' },
          { id: 'ss', header: t('pay.rep.ss'), value: (r) => Number(r.socialSecurityTax), format: (r) => money(r.socialSecurityTax ?? 0), align: 'right' }, { id: 'm', header: t('pay.rep.medicare'), value: (r) => Number(r.medicareTax), format: (r) => money(r.medicareTax ?? 0), align: 'right' },
        ]} />
      </section>
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('pay.prQuarterly')} Q{quarter}</h2></div>
        <DataTable rows={prq.data?.employees ?? []} rowKey={(r) => r.employeeNumber ?? ''} exportName="planilla-trimestral" columns={[
          { id: 'n', header: t('hcm.name'), value: (r) => r.name ?? '' }, { id: 'w', header: t('pay.rep.wages'), value: (r) => Number(r.wages), format: (r) => money(r.wages ?? 0), align: 'right' },
          { id: 'h', header: 'Hacienda', value: (r) => Number(r.hacienda), format: (r) => money(r.hacienda ?? 0), align: 'right' }, { id: 's', header: 'SINOT', value: (r) => Number(r.sinotEmployee), format: (r) => money(r.sinotEmployee ?? 0), align: 'right' },
        ]} />
        {prq.data && <p className="muted small">{t('pay.prEmployer')}: SINOT ${money(prq.data.employer.sinot ?? 0)} · Choferil ${money(prq.data.employer.choferil ?? 0)} · Fondo ${money(prq.data.employer.fondo ?? 0)} · {t('pay.unemployment')} ${money(prq.data.employer.unemployment ?? 0)}</p>}
      </section>
    </>
  );
}

export function Payroll() {
  const { t } = useI18n(); const { me } = useSession(); const has = (p: string) => !!me?.permissions.includes(p);
  const tabs = [['runs', 'pay.tab.runs'], ['profiles', 'pay.tab.profiles'], ['config', 'pay.tab.config'], ['reports', 'pay.tab.reports']] as const; const [tab, setTab] = useState<string>('runs');
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.people')}</div><h1>{t('nav.payroll')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, key]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(key)}</button>)}</div>
      {tab === 'runs' && <Runs canManage={has('hcm.payroll.manage')} canApprove={has('hcm.payroll.approve')} />}
      {tab === 'profiles' && <Profiles canManage={has('hcm.payroll.manage')} />}
      {tab === 'config' && <Config canManage={has('hcm.payroll.manage')} />}
      {tab === 'reports' && <Reports />}
    </>
  );
}
