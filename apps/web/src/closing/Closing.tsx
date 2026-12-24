import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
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

interface BookSt { id: string; code: string; name: string; kind: string; currency: string; is_primary: boolean; unsynced: number }
interface Cmp { primary: string; book: string; differences: number; inSync: boolean; rows: { code: string; name: string; type: string; primary: string; book: string; difference: string }[]; impact: { assets: string; liabilities: string; equity: string; netIncome: string } }
interface Year { id: string; code: string; periods: { id: string; name: string; status: string; is_adjustment: boolean }[] }
interface Close { period: { id: string; name: string; status: string; start: string; end: string }; initialized: boolean; ready: boolean; blockers: string[]; tasks: { id: string; seq: number; title: string; auto: boolean; done: boolean; detail: string | null; note: string | null }[] }

export function ClosingPage() {
  const { t } = useI18n(); const { me } = useSession(); const has = (c: string) => !!me?.permissions.includes(c); const { bad, act } = useAct();
  const [tab, setTab] = useState<'books' | 'close'>('close'); const [asOf, setAsOf] = useState(today()); const [bookId, setBookId] = useState(''); const [diffOnly, setDiffOnly] = useState('true'); const [periodId, setPeriodId] = useState(''); const [msg, setMsg] = useState<string | null>(null);
  const books = useGet<BookSt[]>('cl-books', `/api/v1/gl/books-status?through=${asOf}`, tab === 'books'); const parallel = (books.data ?? []).filter((b) => !b.is_primary); const bid = bookId || parallel[0]?.id || '';
  const cmp = useGet<Cmp>('cl-cmp', `/api/v1/gl/reports/book-comparison?bookId=${bid}&asOf=${asOf}&onlyDifferences=${diffOnly}`, tab === 'books' && !!bid && /^\d{4}-\d{2}-\d{2}$/.test(asOf));
  const years = useGet<Year[]>('cl-years', '/api/v1/gl/fiscal-years', tab === 'close'); const all = (years.data ?? []).flatMap((y) => y.periods.map((p) => ({ ...p, label: `${y.code} · ${p.name} (${p.status})` }))); const pid = periodId || all.find((p) => p.status === 'open')?.id || '';
  const chk = useGet<Close>('cl-close', `/api/v1/gl/close/${pid}`, tab === 'close' && !!pid);
  const c = chk.data;
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.finance')}</div><h1>{t('nav.closing')}</h1></div></div>
      <div className="tabs">{(['close', 'books'] as const).map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => setTab(x)}>{t(k(`cl.tab.${x}`))}</button>)}</div>
      {bad && <div className="alert alert-error">{bad}</div>}{msg && <div className="alert">{msg}</div>}
      {tab === 'close' && <div style={{ marginTop: 16 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginBottom: 12 }}><SelectField label={t('cl.period')} value={pid} onChange={setPeriodId} options={all.map((p) => ({ value: p.id, label: p.label }))} />
          {c && !c.initialized && has('gl.close.manage') && <button className="btn" onClick={() => void act(() => request('POST', `/api/v1/gl/close/${pid}/init`))}>{t('cl.createChecklist')}</button>}
          {c?.initialized && c.period.status === 'open' && has('gl.periods.manage') && <button className="btn btn-primary" disabled={!c.ready} onClick={() => void act(() => request('POST', `/api/v1/gl/close/${pid}/close`))}>{t('cl.closePeriod')}</button>}</div>
        {c && !c.initialized && <p className="muted">{t('cl.noChecklist')}</p>}
        {c?.initialized && <>
          <p className="muted">{c.ready ? t('cl.ready') : `${c.blockers.length} ${t('cl.blockers')}`} · {c.period.start} → {c.period.end} · {c.period.status}</p>
          <DataTable rows={c.tasks} rowKey={(x) => x.id} exportName="close-checklist" columns={[{ id: 's', header: '#', value: (x) => String(x.seq) }, { id: 't', header: t('cl.task'), value: (x) => x.title }, { id: 'k', header: t('cl.type'), value: (x) => (x.auto ? t('cl.auto') : t('cl.manual')) },
            { id: 'd', header: t('cl.status'), value: (x) => (x.done ? t('cl.done') : t('cl.open')), render: (x) => <span style={{ color: x.done ? '#1b6e3c' : '#a1262b' }}>{x.done ? '✓ ' : '○ '}{x.done ? t('cl.done') : t('cl.open')}</span> }, { id: 'n', header: t('cl.detail'), value: (x) => x.detail ?? '' },
            { id: 'a', header: '', value: () => '', render: (x) => !x.auto && c.period.status === 'open' && has('gl.close.manage') ? <button className="btn-link" onClick={() => void act(() => request('POST', `/api/v1/gl/close/${pid}/tasks/${x.id}/${x.done ? 'reopen' : 'complete'}`, {}))}>{x.done ? t('cl.reopen') : t('cl.signOff')}</button> : null }]} /></>}</div>}
      {tab === 'books' && <div style={{ marginTop: 16 }}>
        <DataTable rows={books.data ?? []} rowKey={(x) => x.id} exportName="books" columns={[{ id: 'c', header: t('cl.book'), value: (x) => `${x.code} · ${x.name}` }, { id: 'k', header: t('cl.kind'), value: (x) => x.kind }, { id: 'p', header: t('cl.role'), value: (x) => (x.is_primary ? t('cl.primary') : t('cl.parallel')) }, { id: 'u', header: t('cl.unsynced'), value: (x) => String(x.unsynced), align: 'right' },
          { id: 'a', header: '', value: () => '', render: (x) => !x.is_primary && has('gl.books.sync') ? <button className="btn-link" onClick={() => void act(async () => { const r = await request<{ copied: number; failed: unknown[] }>('POST', `/api/v1/gl/books/${x.id}/sync`, { through: asOf }); setMsg(`${t('cl.synced')}: ${r.copied} · ${t('cl.failed')}: ${r.failed.length}`); })}>{t('cl.sync')}</button> : null }]} />
        <h3 style={{ marginTop: 24 }}>{t('cl.comparison')}</h3>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginBottom: 12 }}>{parallel.length > 0 && <SelectField label={t('cl.book')} value={bid} onChange={setBookId} options={parallel.map((b) => ({ value: b.id, label: b.code }))} />}<TextField label={t('con.asOf')} value={asOf} onChange={setAsOf} /><SelectField label={t('cl.show')} value={diffOnly} onChange={setDiffOnly} options={[{ value: 'true', label: t('cl.onlyDiff') }, { value: 'false', label: t('cl.allAccounts') }]} /></div>
        {cmp.data && <><p className="muted">{cmp.data.inSync ? t('cl.inSync') : `${cmp.data.differences} ${t('cl.differences')}`} · {t('cl.netIncomeImpact')}: {cmp.data.impact.netIncome} · {t('cl.assetsImpact')}: {cmp.data.impact.assets}</p>
          <DataTable rows={cmp.data.rows} rowKey={(x) => x.code} exportName="book-comparison" columns={[{ id: 'c', header: t('con.code'), value: (x) => x.code }, { id: 'n', header: t('con.name'), value: (x) => x.name }, { id: 'p', header: cmp.data.primary, value: (x) => x.primary, align: 'right' }, { id: 'b', header: cmp.data.book, value: (x) => x.book, align: 'right' }, { id: 'd', header: t('con.mismatch'), value: (x) => x.difference, align: 'right', render: (x) => <strong style={{ color: x.difference === '0.00' ? undefined : '#a1262b' }}>{x.difference}</strong> }]} /></>}</div>}
    </div>
  );
}
