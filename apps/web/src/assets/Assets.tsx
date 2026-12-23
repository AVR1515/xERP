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

interface Asset { id: string; number: string; name: string; status: string; class: string; in_service_date: string | null; bookCost: string; accumulated: string; nbv: string; location: string | null }
interface Detail extends Asset { acquisition_date: string; cost: string; books: { id: string; book: string; is_primary: boolean; method: string; life_months: number; cost: string; salvage_value: string; accumulated: string; nbv: string; schedule: { period: string; amount: string; nbv: string }[] }[]; transactions: { seq: string; type: string; tx_date: string; amount: string | null }[] }
interface Klass { id: string; code: string; name: string; method: string; life_months: number; salvage_pct: string }
interface Account { id: string; code: string; name: string; type: string }
interface Summary { assets: number; cost: string; accumulated: string; nbv: string; byClass: { class: string; assets: number; cost: string; accumulated: string; nbv: string }[] }
interface Book { id: string; code: string; name: string; is_primary: boolean }

function AssetModal({ id, can, onClose }: { id: string; can: { manage: boolean; revalue: boolean; dispose: boolean }; onClose: () => void }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const d = useGet<Detail>('fa-one', `/api/v1/fa/assets/${id}`); const accts = useGet<Account[]>('fa-accts', '/api/v1/gl/accounts'); const a = d.data;
  const [date, setDate] = useState(today()); const [val, setVal] = useState(''); const [acc, setAcc] = useState('');
  const post = (p: string, b: object) => void act(() => request('POST', `/api/v1/fa/assets/${id}/${p}`, b));
  const opts = [{ value: '', label: '—' }, ...(accts.data ?? []).map((x) => ({ value: x.id, label: `${x.code} ${x.name}` }))];
  return (
    <Modal title={`${a?.number ?? ''} · ${a?.name ?? ''}`} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      {a && <>
        <p className="muted">{a.class} · {t(k(`fa.st.${a.status}`))} · {t('fa.acquired')} {a.acquisition_date} · {t('fa.cost')} {a.cost}{a.location ? ` · ${a.location}` : ''}</p>
        {a.books.map((b) => <section key={b.id} className="panel" style={{ padding: 12, marginBottom: 12 }}><strong>{b.book}{b.is_primary ? ' (GL)' : ''}</strong> · {t(k(`fa.m.${b.method}`))} · {b.life_months} {t('fa.months')} · {t('fa.cost')} {b.cost} · {t('fa.salvage')} {b.salvage_value} · {t('fa.accum')} {b.accumulated} · <strong>NBV {b.nbv}</strong>
          {b.schedule.length > 0 && <details><summary>{t('fa.schedule')} ({b.schedule.length})</summary><table className="table"><thead><tr><th>{t('ctr.period')}</th><th style={{ textAlign: 'right' }}>{t('fa.depr')}</th><th style={{ textAlign: 'right' }}>NBV</th></tr></thead><tbody>{b.schedule.slice(0, 60).map((s) => <tr key={s.period}><td>{s.period.slice(0, 7)}</td><td style={{ textAlign: 'right' }}>{s.amount}</td><td style={{ textAlign: 'right' }}>{s.nbv}</td></tr>)}</tbody></table></details>}</section>)}
        {a.status === 'draft' && can.manage && <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}><TextField label={t('fa.inServiceDate')} value={date} onChange={setDate} /><button className="btn btn-primary" onClick={() => post('in-service', { inServiceDate: date })}>{t('fa.placeInService')}</button></div>}
        {a.status === 'in_service' && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <TextField label={t('prj.date')} value={date} onChange={setDate} /><TextField label={`${t('fa.newCost')} / ${t('fa.proceeds')} / ${t('fa.location')}`} value={val} onChange={setVal} />
          <SelectField label={t('fa.account')} value={acc} onChange={setAcc} options={opts} />
          {can.manage && <button className="btn" disabled={!val} onClick={() => post('transfer', { date, location: val })}>{t('fa.transfer')}</button>}
          {can.revalue && <button className="btn" disabled={!val || !acc} onClick={() => post('revalue', { date, newCost: val, surplusAccountId: acc })}>{t('fa.revalue')}</button>}
          {can.dispose && <button className="btn" onClick={() => post('dispose', { date, ...(val ? { proceeds: val } : {}), ...(acc ? { proceedsAccountId: acc } : {}) })}>{t('fa.dispose')}</button>}</div>}
        <h3>{t('ctr.history')}</h3><ul>{a.transactions.map((x) => <li key={x.seq}>{x.tx_date} — {t(k(`fa.tx.${x.type}`))}{x.amount ? ` (${x.amount})` : ''}</li>)}</ul></>}
    </Modal>
  );
}

export function AssetsPage() {
  const { t } = useI18n(); const { me } = useSession(); const has = (c: string) => !!me?.permissions.includes(c); const manage = has('fa.assets.manage');
  const { bad, act } = useAct(); const sum = useGet<Summary>('fa-sum', '/api/v1/fa/summary'); const list = useGet<Asset[]>('fa-list', '/api/v1/fa/assets'); const classes = useGet<Klass[]>('fa-classes', '/api/v1/fa/classes'); const accts = useGet<Account[]>('fa-accts', '/api/v1/gl/accounts', has('fa.setup.manage'));
  const books = useGet<Book[]>('fa-books', '/api/v1/fa/books'); const runs = useGet<{ id: string; period: string; entries: number; posted: string }[]>('fa-runs', '/api/v1/fa/depreciation/runs');
  const [tab, setTab] = useState<'register' | 'depr' | 'setup'>('register'); const [open, setOpen] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null);
  const [f, setF] = useState({ name: '', cls: '', date: today(), cost: '' }); const [period, setPeriod] = useState(today().slice(0, 7)); const [c, setC] = useState({ code: '', name: '', life: '60', a: '', ac: '', e: '', g: '' }); const [bk, setBk] = useState({ code: '', name: '' });
  const s = sum.data; const cards = s ? [[t('fa.assetsCount'), String(s.assets)], [t('fa.cost'), s.cost], [t('fa.accum'), s.accumulated], ['NBV', s.nbv]] : [];
  const acctOpts = (type?: string) => [{ value: '', label: '—' }, ...(accts.data ?? []).filter((x) => !type || x.type === type).map((x) => ({ value: x.id, label: `${x.code} ${x.name}` }))];
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.assets')}</h1></div></div>
      <div className="tabs">{(['register', 'depr', 'setup'] as const).map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => setTab(x)}>{t(k(`fa.tab.${x}`))}</button>)}</div>
      {bad && <div className="alert alert-error">{bad}</div>}{msg && <div className="alert">{msg}</div>}
      {tab === 'register' && <>
        <div style={{ display: 'flex', gap: 12, margin: '16px 0', flexWrap: 'wrap' }}>{cards.map(([l, v]) => <div key={l} className="panel" style={{ padding: '10px 16px', minWidth: 130 }}><div className="muted" style={{ fontSize: 12 }}>{l}</div><div style={{ fontSize: 22, fontWeight: 600 }}>{v}</div></div>)}</div>
        {manage && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div className="panel-head"><h2>{t('fa.new')}</h2></div><div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <TextField label={t('prj.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} /><SelectField label={t('fa.class')} value={f.cls} onChange={(v) => setF({ ...f, cls: v })} options={[{ value: '', label: '—' }, ...(classes.data ?? []).map((x) => ({ value: x.id, label: `${x.code} ${x.name}` }))]} />
          <TextField label={t('fa.acquired')} value={f.date} onChange={(v) => setF({ ...f, date: v })} /><TextField label={t('fa.cost')} value={f.cost} onChange={(v) => setF({ ...f, cost: v })} />
          <button className="btn btn-primary" disabled={!f.name || !f.cls || !f.cost} onClick={() => void act(async () => { const r = await request<{ id: string }>('POST', '/api/v1/fa/assets', { name: f.name, classId: f.cls, acquisitionDate: f.date, cost: f.cost }); setOpen(r.id); })}>{t('prj.create')}</button></div></section>}
        <DataTable rows={list.data ?? []} rowKey={(r) => r.id} exportName="fixed-assets" columns={[{ id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> }, { id: 'nm', header: t('prj.name'), value: (r) => r.name }, { id: 'c', header: t('fa.class'), value: (r) => r.class }, { id: 's', header: t('prj.status'), value: (r) => t(k(`fa.st.${r.status}`)) }, { id: 'd', header: t('fa.inServiceDate'), value: (r) => r.in_service_date ?? '' }, { id: 'co', header: t('fa.cost'), value: (r) => r.bookCost, align: 'right' }, { id: 'ac', header: t('fa.accum'), value: (r) => r.accumulated, align: 'right' }, { id: 'nb', header: 'NBV', value: (r) => r.nbv, align: 'right' }]} /></>}
      {tab === 'depr' && <div style={{ marginTop: 16 }}>
        {has('fa.depreciation.run') && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div style={{ display: 'flex', gap: 8, alignItems: 'end' }}><TextField label={t('fa.throughPeriod')} value={period} onChange={setPeriod} /><button className="btn btn-primary" onClick={() => void act(async () => { const r = await request<{ entries: number; total: string }>('POST', '/api/v1/fa/depreciation/run', { period }); setMsg(`${t('fa.runDone')}: ${r.entries} · ${r.total}`); })}>{t('fa.runDepr')}</button></div></section>}
        <DataTable rows={runs.data ?? []} rowKey={(r) => r.id} exportName="depreciation-runs" columns={[{ id: 'p', header: t('ctr.period'), value: (r) => r.period.slice(0, 7) }, { id: 'e', header: t('fa.entries'), value: (r) => String(r.entries), align: 'right' }, { id: 'a', header: t('fa.posted'), value: (r) => r.posted, align: 'right' }]} /></div>}
      {tab === 'setup' && <div style={{ marginTop: 16 }}>
        {has('fa.setup.manage') && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div className="panel-head"><h2>{t('fa.newClass')}</h2></div><div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <TextField label={t('prj.code')} value={c.code} onChange={(v) => setC({ ...c, code: v })} /><TextField label={t('prj.name')} value={c.name} onChange={(v) => setC({ ...c, name: v })} /><TextField label={t('fa.months')} value={c.life} onChange={(v) => setC({ ...c, life: v })} />
          <SelectField label={t('fa.assetAcct')} value={c.a} onChange={(v) => setC({ ...c, a: v })} options={acctOpts('asset')} /><SelectField label={t('fa.accumAcct')} value={c.ac} onChange={(v) => setC({ ...c, ac: v })} options={acctOpts('asset')} />
          <SelectField label={t('fa.expenseAcct')} value={c.e} onChange={(v) => setC({ ...c, e: v })} options={acctOpts('expense')} /><SelectField label={t('fa.gainAcct')} value={c.g} onChange={(v) => setC({ ...c, g: v })} options={acctOpts()} />
          <button className="btn btn-primary" disabled={!c.code || !c.name || !c.a || !c.ac || !c.e || !c.g} onClick={() => void act(() => request('POST', '/api/v1/fa/classes', { code: c.code, name: c.name, lifeMonths: Number(c.life), assetAccountId: c.a, accumAccountId: c.ac, expenseAccountId: c.e, gainLossAccountId: c.g }))}>{t('prj.add')}</button></div></section>}
        <DataTable rows={classes.data ?? []} rowKey={(r) => r.id} exportName="asset-classes" columns={[{ id: 'c', header: t('prj.code'), value: (r) => r.code }, { id: 'n', header: t('prj.name'), value: (r) => r.name }, { id: 'm', header: t('fa.method'), value: (r) => t(k(`fa.m.${r.method}`)) }, { id: 'l', header: t('fa.months'), value: (r) => String(r.life_months), align: 'right' }, { id: 's', header: `${t('fa.salvage')} %`, value: (r) => r.salvage_pct, align: 'right' }]} />
        <h3 style={{ marginTop: 24 }}>{t('fa.books')}</h3>
        {has('fa.setup.manage') && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginBottom: 8 }}><TextField label={t('prj.code')} value={bk.code} onChange={(v) => setBk({ ...bk, code: v })} /><TextField label={t('prj.name')} value={bk.name} onChange={(v) => setBk({ ...bk, name: v })} /><button className="btn" disabled={!bk.code || !bk.name} onClick={() => void act(() => request('POST', '/api/v1/fa/books', bk))}>{t('prj.add')}</button></div>}
        <ul>{(books.data ?? []).map((b) => <li key={b.id}>{b.code} — {b.name}{b.is_primary ? ` (${t('fa.primary')})` : ''}</li>)}</ul></div>}
      {open && <AssetModal id={open} can={{ manage, revalue: has('fa.assets.revalue'), dispose: has('fa.assets.dispose') }} onClose={() => setOpen(null)} />}
    </div>
  );
}
