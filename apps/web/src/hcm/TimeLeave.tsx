import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { d10 } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

interface LType { id: string; status?: string; code: string; name: string; paid: boolean; accrues: boolean; max_balance: string | null; waiting_months: number; allow_negative: boolean; requires_approval: boolean; tiers: { from_months: number; hours_per_month: string }[] }
interface Bal { leave_type_id: string; code: string; name: string; balance: string; pending: string; available: string }
interface Req { id: string; employee_id: string; employee_name: string; leave_code: string; leave_name: string; start_date: string; end_date: string; hours: string; status: string; reason: string | null; decision_note: string | null; version: number }
interface Mine { linked: boolean; employeeId?: string; balances: Bal[]; requests: Req[] }
interface Clock { linked: boolean; employeeId?: string; open: { id: string; clock_in: string } | null }
interface Emp { id: string; first_name: string; last_name: string; status: string }
interface Day { date: string; scheduledMinutes: number; workedMinutes: number; leaveMinutes: number; holiday: boolean; lateMinutes: number; absent: boolean }
interface Sheet { employee: { name: string; exempt: boolean }; days: Day[]; weeks: { week: string; worked: number; regular: number; overtime: number }[]; totals: { scheduledMinutes: number; workedMinutes: number; leaveMinutes: number; overtimeMinutes: number; lateDays: number; absentDays: number } }
interface Shift { id: string; code: string; name: string; start_time: string; end_time: string; break_minutes: number }
interface Holiday { id: string; holiday_date: string; name: string }
type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };
const today = () => new Date().toISOString().slice(0, 10);
const hm = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
const err = (e: unknown) => (e as Error).message;

function MyTime({ canRequest, canClock }: { canRequest: boolean; canClock: boolean }) {
  const { t } = useI18n(); const qc = useQueryClient();
  const mine = useGet<Mine>('tl-me', '/api/v1/hcm/leave/me', canRequest); const clock = useGet<Clock>('tl-clock', '/api/v1/hcm/attendance/me', canClock); const types = useGet<LType[]>('tl-types', '/api/v1/hcm/leave/types');
  const [f, setF] = useState({ leaveTypeId: '', startDate: today(), endDate: today(), hours: '', reason: '' }); const [msg, setMsg] = useState<string | null>(null); const [bad, setBad] = useState<string | null>(null);
  const refresh = () => { for (const key of ['tl-me', 'tl-clock', 'tl-reqs']) void qc.invalidateQueries({ queryKey: [key] }); };
  const act = async (fn: () => Promise<unknown>, ok?: string) => { setBad(null); setMsg(null); try { await fn(); if (ok) setMsg(ok); refresh(); } catch (e) { setBad(err(e)); } };
  if (mine.data && !mine.data.linked && clock.data && !clock.data.linked) return <section className="panel" style={{ padding: 16 }}><p className="muted">{t('tl.notLinked')}</p></section>;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr)', gap: 16 }}>
      <div>
        {bad && <div className="alert alert-error">{bad}</div>}{msg && <div className="alert">{msg}</div>}
        {canClock && <section className="panel" style={{ padding: 16, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{ flex: 1 }}><div className="muted small">{t('tl.clock')}</div><strong>{clock.data?.open ? `${t('tl.since')} ${new Date(clock.data.open.clock_in).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : t('tl.out')}</strong></div>
          {clock.data?.open ? <button className="btn btn-primary" onClick={() => void act(() => request('POST', '/api/v1/hcm/attendance/clock-out', {}))}>{t('tl.clockOut')}</button> : <button className="btn btn-primary" onClick={() => void act(() => request('POST', '/api/v1/hcm/attendance/clock-in', {}))}>{t('tl.clockIn')}</button>}
        </section>}
        <section className="panel" style={{ padding: 16, marginBottom: 16 }}>
          <div className="panel-head"><h2>{t('tl.balances')}</h2></div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            {(mine.data?.balances ?? []).filter((b) => types.data?.find((x) => x.id === b.leave_type_id)?.accrues).map((b) => <div key={b.leave_type_id} className="panel" style={{ padding: 12, minWidth: 150 }}><div className="muted small">{b.name}</div><div style={{ fontSize: 24, fontWeight: 600 }}>{Number(b.available).toFixed(2)} h</div><div className="muted small">{(Number(b.available) / 8).toFixed(1)} {t('tl.days')}{Number(b.pending) ? ` · ${b.pending} h ${t('tl.pending')}` : ''}</div></div>)}
          </div>
        </section>
        <section className="panel" style={{ padding: 16 }}>
          <div className="panel-head"><h2>{t('tl.myRequests')}</h2></div>
          <DataTable rows={mine.data?.requests ?? []} rowKey={(r) => r.id} exportName="leave" columns={[
            { id: 't', header: t('tl.type'), value: (r) => r.leave_name }, { id: 'f', header: t('hcm.from'), value: (r) => r.start_date, format: (r) => d10(r.start_date) }, { id: 'e', header: t('hcm.to'), value: (r) => r.end_date, format: (r) => d10(r.end_date) },
            { id: 'h', header: t('tl.hours'), value: (r) => Number(r.hours), align: 'right' }, { id: 's', header: t('hcm.status'), value: (r) => r.status, render: (r) => <span className={`badge${r.status === 'approved' ? ' badge-active' : ''}`}>{t(k(`tl.st.${r.status}`))}</span> },
            { id: 'a', header: '', value: () => '', render: (r) => (r.status === 'pending' || r.status === 'approved') && r.end_date >= today() ? <button className="btn-link" onClick={() => void act(() => request('POST', `/api/v1/hcm/leave/requests/${r.id}/cancel`))}>{t('hcm.cancel')}</button> : null },
          ]} />
        </section>
      </div>
      {canRequest && <section className="panel" style={{ padding: 16, alignSelf: 'start' }}>
        <div className="panel-head"><h2>{t('tl.request')}</h2></div>
        <SelectField label={t('tl.type')} value={f.leaveTypeId} onChange={(v) => setF({ ...f, leaveTypeId: v })} options={[{ value: '', label: '—' }, ...(types.data ?? []).filter((x) => x.status !== 'inactive').map((x) => ({ value: x.id, label: x.name }))]} />
        <TextField label={t('hcm.from')} type="date" value={f.startDate} onChange={(v) => setF({ ...f, startDate: v, endDate: v > f.endDate ? v : f.endDate })} /><TextField label={t('hcm.to')} type="date" value={f.endDate} onChange={(v) => setF({ ...f, endDate: v })} />
        <TextField label={t('tl.hoursOpt')} value={f.hours} onChange={(v) => setF({ ...f, hours: v })} hint={t('tl.hoursHint')} /><TextField label={t('hcm.reason')} value={f.reason} onChange={(v) => setF({ ...f, reason: v })} />
        <button className="btn btn-primary" disabled={!f.leaveTypeId} onClick={() => void act(() => request('POST', '/api/v1/hcm/leave/requests', { leaveTypeId: f.leaveTypeId, startDate: f.startDate, endDate: f.endDate, ...(f.hours ? { hours: f.hours } : {}), ...(f.reason ? { reason: f.reason } : {}) }), t('tl.requested'))}>{t('tl.send')}</button>
      </section>}
    </div>
  );
}

function Requests({ canApprove }: { canApprove: boolean }) {
  const { t } = useI18n(); const qc = useQueryClient(); const [status, setStatus] = useState('pending'); const [bad, setBad] = useState<string | null>(null);
  const reqs = useGet<Req[]>('tl-reqs', `/api/v1/hcm/leave/requests${status ? `?status=${status}` : ''}`);
  const decide = async (r: Req, approve: boolean) => { setBad(null); try { await request('POST', `/api/v1/hcm/leave/requests/${r.id}/decision`, { approve, version: r.version }); void qc.invalidateQueries({ queryKey: ['tl-reqs'] }); } catch (e) { setBad(err(e)); } };
  return (
    <section className="panel" style={{ padding: 16 }}>
      {bad && <div className="alert alert-error">{bad}</div>}
      <SelectField label={t('hcm.status')} value={status} onChange={setStatus} options={[{ value: 'pending', label: t('tl.st.pending') }, { value: 'approved', label: t('tl.st.approved') }, { value: 'rejected', label: t('tl.st.rejected') }, { value: 'cancelled', label: t('tl.st.cancelled') }, { value: '', label: t('hcm.all') }]} />
      <DataTable rows={reqs.data ?? []} rowKey={(r) => r.id} exportName="leave-requests" columns={[
        { id: 'n', header: t('hcm.name'), value: (r) => r.employee_name }, { id: 't', header: t('tl.type'), value: (r) => r.leave_name }, { id: 'f', header: t('hcm.from'), value: (r) => r.start_date, format: (r) => d10(r.start_date) }, { id: 'e', header: t('hcm.to'), value: (r) => r.end_date, format: (r) => d10(r.end_date) },
        { id: 'h', header: t('tl.hours'), value: (r) => Number(r.hours), align: 'right' }, { id: 'r', header: t('hcm.reason'), value: (r) => r.reason ?? r.decision_note ?? '' },
        { id: 'a', header: '', value: () => '', render: (r) => canApprove && r.status === 'pending' ? <span style={{ whiteSpace: 'nowrap' }}><button className="btn btn-small" onClick={() => void decide(r, true)}>{t('tl.approve')}</button> <button className="btn btn-small" onClick={() => void decide(r, false)}>{t('tl.reject')}</button></span> : <span className="badge">{t(k(`tl.st.${r.status}`))}</span> },
      ]} />
    </section>
  );
}

function Timesheets({ canAll, canManage }: { canAll: boolean; canManage: boolean }) {
  const { t } = useI18n(); const qc = useQueryClient(); const mine = useGet<Clock>('tl-clock', '/api/v1/hcm/attendance/me', true); const emps = useGet<Emp[]>('hcm-emps-all', '/api/v1/hcm/employees', canAll);
  const d = new Date(); const dow = (d.getUTCDay() + 6) % 7; const mon = new Date(d.getTime() - dow * 86_400_000).toISOString().slice(0, 10);
  const [emp, setEmp] = useState(''); const [from, setFrom] = useState(mon); const [to, setTo] = useState(today()); const [manual, setManual] = useState({ date: today(), start: '09:00', end: '17:00', brk: '30' }); const [bad, setBad] = useState<string | null>(null);
  const id = emp || mine.data?.employeeId || '';
  const sheet = useGet<Sheet>('tl-sheet', `/api/v1/hcm/attendance/timesheet?employeeId=${id}&from=${from}&to=${to}`, !!id);
  const add = async () => { setBad(null); try { await request('POST', '/api/v1/hcm/attendance/entries', { employeeId: id, clockIn: new Date(`${manual.date}T${manual.start}:00`).toISOString(), clockOut: new Date(`${manual.date}T${manual.end}:00`).toISOString(), breakMinutes: Number(manual.brk) || 0, note: 'Manual' }); void qc.invalidateQueries({ queryKey: ['tl-sheet'] }); } catch (e) { setBad(err(e)); } };
  const s = sheet.data;
  return (
    <section className="panel" style={{ padding: 16 }}>
      {bad && <div className="alert alert-error">{bad}</div>}
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        {canAll && <SelectField label={t('hcm.name')} value={id} onChange={setEmp} options={[{ value: '', label: '—' }, ...(emps.data ?? []).filter((e) => e.status !== 'terminated').map((e) => ({ value: e.id, label: `${e.first_name} ${e.last_name}` }))]} />}
        <TextField label={t('hcm.from')} type="date" value={from} onChange={setFrom} /><TextField label={t('hcm.to')} type="date" value={to} onChange={setTo} />
      </div>
      {s && <>
        <div style={{ display: 'flex', gap: 12, margin: '12px 0', flexWrap: 'wrap' }}>
          {([['tl.scheduled', hm(s.totals.scheduledMinutes)], ['tl.worked', hm(s.totals.workedMinutes)], ['tl.leave', hm(s.totals.leaveMinutes)], ['tl.overtime', s.employee.exempt ? t('tl.exempt') : hm(s.totals.overtimeMinutes)], ['tl.late', String(s.totals.lateDays)], ['tl.absent', String(s.totals.absentDays)]] as const).map(([key, v]) => <div key={key} className="panel" style={{ padding: 10, minWidth: 110 }}><div className="muted small">{t(key)}</div><div style={{ fontSize: 20, fontWeight: 600 }}>{v}</div></div>)}
        </div>
        <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('tl.date')}</th><th style={{ textAlign: 'right' }}>{t('tl.scheduled')}</th><th style={{ textAlign: 'right' }}>{t('tl.worked')}</th><th style={{ textAlign: 'right' }}>{t('tl.leave')}</th><th>{t('hcm.status')}</th></tr></thead>
          <tbody>{s.days.map((x) => <tr key={x.date} style={{ opacity: x.scheduledMinutes || x.workedMinutes ? 1 : 0.5 }}><td>{x.date}</td><td style={{ textAlign: 'right' }}>{x.scheduledMinutes ? hm(x.scheduledMinutes) : '—'}</td><td style={{ textAlign: 'right' }}>{x.workedMinutes ? hm(x.workedMinutes) : '—'}</td><td style={{ textAlign: 'right' }}>{x.leaveMinutes ? hm(x.leaveMinutes) : '—'}</td>
            <td>{x.holiday ? t('tl.holiday') : x.absent ? <span style={{ color: '#a1262b' }}>{t('tl.absent')}</span> : x.lateMinutes ? `${t('tl.late')} ${x.lateMinutes} min` : ''}</td></tr>)}</tbody></table>
        {!!s.weeks.some((w) => w.overtime) && <p className="muted small">{s.weeks.filter((w) => w.overtime).map((w) => `${t('tl.week')} ${w.week}: ${hm(w.overtime)} ${t('tl.overtime')}`).join(' · ')}</p>}
      </>}
      {canManage && id && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 12, flexWrap: 'wrap' }}>
        <TextField label={t('tl.date')} type="date" value={manual.date} onChange={(v) => setManual({ ...manual, date: v })} /><TextField label={t('tl.in')} type="time" value={manual.start} onChange={(v) => setManual({ ...manual, start: v })} /><TextField label={t('tl.outTime')} type="time" value={manual.end} onChange={(v) => setManual({ ...manual, end: v })} /><TextField label={t('tl.break')} value={manual.brk} onChange={(v) => setManual({ ...manual, brk: v })} />
        <button className="btn" onClick={() => void add()}>{t('tl.addEntry')}</button>
      </div>}
    </section>
  );
}

function Setup() {
  const { t } = useI18n(); const qc = useQueryClient(); const types = useGet<LType[]>('tl-types', '/api/v1/hcm/leave/types'); const shifts = useGet<Shift[]>('tl-shifts', '/api/v1/hcm/attendance/shifts'); const hol = useGet<Holiday[]>('tl-hol', `/api/v1/hcm/leave/holidays?year=${new Date().getFullYear()}`);
  const [month, setMonth] = useState(() => { const d = new Date(); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); }); const [msg, setMsg] = useState<string | null>(null); const [bad, setBad] = useState<string | null>(null); const [open, setOpen] = useState(false);
  const [sh, setSh] = useState({ code: '', name: '', startTime: '09:00', endTime: '17:30', breakMinutes: '30' });
  const act = async (fn: () => Promise<unknown>, after?: (r: unknown) => string) => { setBad(null); setMsg(null); try { const r = await fn(); if (after) setMsg(after(r)); for (const key of ['tl-types', 'tl-shifts', 'tl-hol']) void qc.invalidateQueries({ queryKey: [key] }); } catch (e) { setBad(err(e)); } };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 16 }}>
      <div style={{ gridColumn: '1 / -1' }}>{bad && <div className="alert alert-error">{bad}</div>}{msg && <div className="alert">{msg}</div>}</div>
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('tl.leaveTypes')}</h2><button className="btn btn-small" onClick={() => void act(() => request('POST', '/api/v1/hcm/leave/types/seed'), (r) => `${(r as { created: number }).created} ${t('tl.created')}`)}>{t('tl.seed')}</button></div>
        <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('hcm.code')}</th><th>{t('hcm.name')}</th><th>{t('tl.accrual')}</th><th style={{ textAlign: 'right' }}>{t('tl.cap')}</th></tr></thead>
          <tbody>{(types.data ?? []).map((x) => <tr key={x.id}><td>{x.code}</td><td>{x.name}{!x.paid && <span className="muted"> ({t('tl.unpaid')})</span>}</td><td>{x.accrues ? x.tiers.map((r) => `${r.from_months}m: ${Number(r.hours_per_month)}h`).join(' · ') : '—'}</td><td style={{ textAlign: 'right' }}>{x.max_balance ? Number(x.max_balance) : '—'}</td></tr>)}</tbody></table>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 12 }}>
          <TextField label={t('tl.month')} type="month" value={month} onChange={setMonth} />
          <button className="btn btn-primary" onClick={() => void act(() => request('POST', '/api/v1/hcm/leave/accrue', { month }), (r) => `${month}: ${(r as { entries: number }).entries} ${t('tl.entries')}, ${(r as { hours: string }).hours} h`)}>{t('tl.accrue')}</button>
        </div>
      </section>
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('tl.shifts')}</h2><button className="btn btn-small" onClick={() => setOpen(!open)}>{t('tl.newShift')}</button></div>
        <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('hcm.code')}</th><th>{t('hcm.name')}</th><th>{t('tl.schedule')}</th></tr></thead>
          <tbody>{(shifts.data ?? []).map((x) => <tr key={x.id}><td>{x.code}</td><td>{x.name}</td><td>{x.start_time}–{x.end_time} ({x.break_minutes} min)</td></tr>)}</tbody></table>
        {open && <div style={{ marginTop: 8 }}><TextField label={t('hcm.code')} value={sh.code} onChange={(v) => setSh({ ...sh, code: v })} /><TextField label={t('hcm.name')} value={sh.name} onChange={(v) => setSh({ ...sh, name: v })} /><TextField label={t('tl.in')} type="time" value={sh.startTime} onChange={(v) => setSh({ ...sh, startTime: v })} /><TextField label={t('tl.outTime')} type="time" value={sh.endTime} onChange={(v) => setSh({ ...sh, endTime: v })} /><TextField label={t('tl.break')} value={sh.breakMinutes} onChange={(v) => setSh({ ...sh, breakMinutes: v })} />
          <button className="btn btn-primary" disabled={!sh.code || !sh.name} onClick={() => void act(() => request('POST', '/api/v1/hcm/attendance/shifts', { code: sh.code, name: sh.name, startTime: sh.startTime, endTime: sh.endTime, breakMinutes: Number(sh.breakMinutes) || 0 }).then(() => setOpen(false)))}>{t('inv.save')}</button></div>}
      </section>
      <section className="panel" style={{ padding: 16, gridColumn: '1 / -1' }}>
        <div className="panel-head"><h2>{t('tl.holidays')} {new Date().getFullYear()}</h2>
          <span style={{ display: 'flex', gap: 8 }}>{(['US', 'PR'] as const).map((rg) => <button key={rg} className="btn btn-small" onClick={() => void act(() => request('POST', '/api/v1/hcm/leave/holidays/seed', { year: new Date().getFullYear(), region: rg }), (r) => `${(r as { added: number }).added} ${t('tl.added')}`)}>{t('tl.load')} {rg}</button>)}</span></div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{(hol.data ?? []).map((h) => <span key={h.id} className="badge">{h.holiday_date.slice(5)} · {h.name}</span>)}{!hol.data?.length && <span className="muted">{t('tl.noHolidays')}</span>}</div>
      </section>
    </div>
  );
}

export function TimeLeave() {
  const { t } = useI18n(); const { me } = useSession();
  const has = (p: string) => !!me?.permissions.includes(p) || !!me?.permissions.includes('*');
  const tabs = [
    ...(has('hcm.leave.request') || has('hcm.attendance.clock') ? [['mine', 'tl.tab.mine'] as const] : []), ...(has('hcm.leave.read') ? [['reqs', 'tl.tab.reqs'] as const] : []),
    ...(has('hcm.attendance.clock') ? [['sheets', 'tl.tab.sheets'] as const] : []), ...(has('hcm.leave.manage') || has('hcm.attendance.manage') ? [['setup', 'tl.tab.setup'] as const] : []),
  ];
  const [tab, setTab] = useState<string>(tabs[0]?.[0] ?? 'mine'); const cur = tabs.some(([id]) => id === tab) ? tab : tabs[0]?.[0];
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.people')}</div><h1>{t('nav.timeLeave')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, key]) => <button key={id} className={`tab${cur === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(key)}</button>)}</div>
      {cur === 'mine' && <MyTime canRequest={has('hcm.leave.request')} canClock={has('hcm.attendance.clock')} />}
      {cur === 'reqs' && <Requests canApprove={has('hcm.leave.approve')} />}
      {cur === 'sheets' && <Timesheets canAll={has('hcm.attendance.read') && has('hcm.employees.read')} canManage={has('hcm.attendance.manage')} />}
      {cur === 'setup' && <Setup />}
    </>
  );
}
