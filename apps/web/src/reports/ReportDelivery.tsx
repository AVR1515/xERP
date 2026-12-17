import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, requestBlob, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { SelectField, TextField } from '../shell/forms';

interface InboxItem { id: string; title: string; format: string; filename: string; size_bytes: number; row_count: number; truncated: boolean; generated_at: string; read_at: string | null }
interface Sched { id: string; report_id: string; report_name?: string; name: string; frequency: 'daily' | 'weekly' | 'monthly'; weekday: number | null; month_day: number | null; hour_utc: number; format: string; recipients: string[]; to_inbox: boolean; enabled: boolean; next_run_at: string; last_run_at: string | null; last_status: string | null; last_error: string | null; version: number }
interface Saved { id: string; name: string }
const useGet = <T,>(key: string, path: string) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId], enabled: !!companyId, queryFn: () => request<T>('GET', path) }); };
const DAYS = ['0', '1', '2', '3', '4', '5', '6'] as const;
const FREQ = ['daily', 'weekly', 'monthly'] as const;
type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const dayKey = (d: number | string | null) => `rd.day.${d ?? 1}` as Msg;
const freqKey = (f: string) => `rd.freq.${f}` as Msg;
const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

function Inbox({ onError }: { onError: (m: string | null) => void }) {
  const { t } = useI18n(); const qc = useQueryClient(); const inbox = useGet<InboxItem[]>('rpt-inbox', '/api/v1/reports/inbox');
  const open = async (i: InboxItem) => {
    onError(null);
    try { const r = await requestBlob('GET', `/api/v1/reports/inbox/${i.id}/download`); if (!r.ok) throw new Error(String(r.status)); const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = i.filename; a.click(); URL.revokeObjectURL(a.href); void qc.invalidateQueries({ queryKey: ['rpt-inbox'] }); }
    catch (e) { onError((e as Error).message); }
  };
  return (
    <section className="panel" style={{ padding: 16 }}>
      {!inbox.data?.length && <p className="muted">{t('rd.inboxEmpty')}</p>}
      {!!inbox.data?.length && (
        <table className="data-table" style={{ width: "100%" }}><thead><tr><th>{t('rd.report')}</th><th>{t('rd.generated')}</th><th>{t('rd.format')}</th><th style={{ textAlign: 'right' }}>{t('rd.rows')}</th><th style={{ textAlign: 'right' }}>{t('rd.size')}</th><th /></tr></thead>
          <tbody>{inbox.data.map((i) => (
            <tr key={i.id} style={{ fontWeight: i.read_at ? 400 : 600 }}>
              <td><button className="btn-link" onClick={() => void open(i)}>{i.title}</button>{i.truncated && <span className="muted"> ({t('rd.truncated')})</span>}</td>
              <td>{i.generated_at.slice(0, 16).replace('T', ' ')}</td><td>{i.format.toUpperCase()}</td><td style={{ textAlign: 'right' }}>{i.row_count}</td><td style={{ textAlign: 'right' }}>{kb(i.size_bytes)}</td>
              <td><button className="btn" onClick={() => void request('DELETE', `/api/v1/reports/inbox/${i.id}`).then(() => qc.invalidateQueries({ queryKey: ['rpt-inbox'] }))}>{t('print.delete')}</button></td>
            </tr>))}</tbody></table>
      )}
    </section>
  );
}

const blank = { name: '', reportId: '', frequency: 'weekly', weekday: '1', monthDay: '1', hourUtc: '7', format: 'xlsx', recipients: '', toInbox: true };

function Schedules({ onError }: { onError: (m: string | null) => void }) {
  const { t } = useI18n(); const qc = useQueryClient();
  const list = useGet<Sched[]>('rpt-sched', '/api/v1/reports/schedules'); const saved = useGet<Saved[]>('rpt-saved', '/api/v1/reports/saved');
  const [f, setF] = useState(blank); const [editing, setEditing] = useState<Sched | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['rpt-sched'] }); void qc.invalidateQueries({ queryKey: ['rpt-inbox'] }); };
  const set = (p: Partial<typeof blank>) => setF({ ...f, ...p });
  const edit = (s: Sched) => { setEditing(s); setF({ name: s.name, reportId: s.report_id, frequency: s.frequency, weekday: String(s.weekday ?? 1), monthDay: String(s.month_day ?? 1), hourUtc: String(s.hour_utc), format: s.format, recipients: s.recipients.join(', '), toInbox: s.to_inbox }); };
  const payload = (enabled = true) => ({ name: f.name, reportId: f.reportId, frequency: f.frequency, ...(f.frequency === 'weekly' ? { weekday: Number(f.weekday) } : {}), ...(f.frequency === 'monthly' ? { monthDay: Number(f.monthDay) } : {}), hourUtc: Number(f.hourUtc), format: f.format, recipients: f.recipients.split(/[\s,;]+/).filter(Boolean), toInbox: f.toInbox, enabled });
  const save = async () => { onError(null); try { if (editing) await request('PUT', `/api/v1/reports/schedules/${editing.id}`, { ...payload(editing.enabled), version: editing.version }); else await request('POST', '/api/v1/reports/schedules', payload()); setEditing(null); setF(blank); refresh(); } catch (e) { onError((e as Error).message); } };
  const act = async (fn: () => Promise<unknown>) => { onError(null); setMsg(null); try { await fn(); refresh(); } catch (e) { onError((e as Error).message); } };
  const when = (s: Sched) => `${t(freqKey(s.frequency))}${s.frequency === 'weekly' ? ` · ${t(dayKey(s.weekday))}` : s.frequency === 'monthly' ? ` · ${s.month_day}` : ''} · ${String(s.hour_utc).padStart(2, '0')}:00 UTC`;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: "minmax(0,3fr) minmax(0,1fr)", gap: 16 }}>
      <section className="panel" style={{ padding: 16 }}>
        {msg && <div className="alert">{msg}</div>}
        {!list.data?.length && <p className="muted">{t('rd.schedEmpty')}</p>}
        {!!list.data?.length && (
          <table className="data-table" style={{ width: "100%" }}><thead><tr><th>{t('rd.name')}</th><th>{t('rd.when')}</th><th>{t('rd.deliver')}</th><th>{t('rd.next')}</th><th>{t('rd.last')}</th><th /></tr></thead>
            <tbody>{list.data.map((s) => (
              <tr key={s.id} style={{ opacity: s.enabled ? 1 : 0.55 }}>
                <td><button className="btn-link" onClick={() => edit(s)}>{s.name}</button><div className="muted" style={{ fontSize: 12 }}>{s.report_name} · {s.format.toUpperCase()}</div></td>
                <td>{when(s)}</td><td>{[s.to_inbox ? t('rd.inbox') : null, ...s.recipients].filter(Boolean).join(', ')}</td>
                <td>{s.enabled ? s.next_run_at.slice(0, 16).replace('T', ' ') : t('rd.paused')}</td>
                <td>{s.last_status ? <span style={{ color: s.last_status === 'ok' ? '#1d6b3a' : '#a1262b' }} title={s.last_error ?? ''}>{s.last_status}</span> : '—'}</td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn" onClick={() => void act(async () => { await request('POST', `/api/v1/reports/schedules/${s.id}/run`); setMsg(t('rd.sent')); })}>{t('rd.runNow')}</button>{' '}
                  <button className="btn" onClick={() => void act(() => request('PUT', `/api/v1/reports/schedules/${s.id}`, { name: s.name, reportId: s.report_id, frequency: s.frequency, ...(s.weekday !== null ? { weekday: s.weekday } : {}), ...(s.month_day !== null ? { monthDay: s.month_day } : {}), hourUtc: s.hour_utc, format: s.format, recipients: s.recipients, toInbox: s.to_inbox, enabled: !s.enabled, version: s.version }))}>{s.enabled ? t('rd.pause') : t('rd.resume')}</button>{' '}
                  <button className="btn" onClick={() => void act(() => request('DELETE', `/api/v1/reports/schedules/${s.id}`))}>{t('print.delete')}</button>
                </td>
              </tr>))}</tbody></table>
        )}
      </section>
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{editing ? t('rd.edit') : t('rd.new')}</h2></div>
        <TextField label={t('rd.name')} value={f.name} onChange={(v) => set({ name: v })} />
        <SelectField label={t('rd.report')} value={f.reportId} onChange={(v) => set({ reportId: v })} options={[{ value: '', label: '—' }, ...(saved.data ?? []).map((r) => ({ value: r.id, label: r.name }))]} />
        <SelectField label={t('rd.when')} value={f.frequency} onChange={(v) => set({ frequency: v })} options={FREQ.map((v) => ({ value: v, label: t(freqKey(v)) }))} />
        {f.frequency === 'weekly' && <SelectField label={t('rd.weekday')} value={f.weekday} onChange={(v) => set({ weekday: v })} options={DAYS.map((v) => ({ value: v, label: t(dayKey(v)) }))} />}
        {f.frequency === 'monthly' && <TextField label={t('rd.monthDay')} type="number" value={f.monthDay} onChange={(v) => set({ monthDay: v })} />}
        <TextField label={t('rd.hour')} type="number" value={f.hourUtc} onChange={(v) => set({ hourUtc: v })} />
        <SelectField label={t('rd.format')} value={f.format} onChange={(v) => set({ format: v })} options={['csv', 'xlsx', 'pdf'].map((v) => ({ value: v, label: v.toUpperCase() }))} />
        <TextField label={t('rd.recipients')} value={f.recipients} onChange={(v) => set({ recipients: v })} hint={t('rd.recipientsHint')} />
        <label style={{ display: 'block', margin: '8px 0' }}><input type="checkbox" checked={f.toInbox} onChange={(e) => set({ toInbox: e.target.checked })} /> {t('rd.toInbox')}</label>
        <button className="btn btn-primary" onClick={() => void save()} disabled={!f.name || !f.reportId}>{t('inv.save')}</button>
        {editing && <button className="btn" style={{ marginLeft: 8 }} onClick={() => { setEditing(null); setF(blank); }}>{t('rd.cancel')}</button>}
      </section>
    </div>
  );
}

export function ReportDelivery() {
  const { t } = useI18n(); const [tab, setTab] = useState<'inbox' | 'sched'>('inbox'); const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.finance')}</div><h1>{t('nav.reportDelivery')}</h1></div></div>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="tabs">{([['inbox', 'rd.tabInbox'], ['sched', 'rd.tabSched']] as const).map(([id, k]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(k)}</button>)}</div>
      {tab === 'inbox' ? <Inbox onError={setErr} /> : <Schedules onError={setErr} />}
    </>
  );
}
