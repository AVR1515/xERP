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

interface Budget { id: string; name: string; year: number; kind: string; status: string; control_mode: string; line_count: number; total: string }
interface VRow { accountId: string; code: string; name: string; type: string; budget: string; actual: string; encumbered: string; variance: string; usedPct: number | null; favorable: boolean; annualBudget: string }
interface Variance { budget: { id: string; name: string; year: number }; throughMonth: number; rows: VRow[]; totals: { revenueBudget: string; revenueActual: string; expenseBudget: string; expenseActual: string; netBudget: string; netActual: string } }
interface FRow { accountId: string; code: string; name: string; type: string; ytdActual: string; annualBudget: string; projected: string; variance: string }
interface Forecast { rows: FRow[]; projectedRevenue: string; projectedExpense: string; projectedNet: string }
interface Account { id: string; code: string; name: string; type: string }
interface Enc { id: string; source_type: string; description: string; account: string; enc_date: string; amount: string; liquidated: string; remaining: string; status: string }

const bar = (pct: number | null, ok: boolean) => <div style={{ background: '#e6e9ee', borderRadius: 3, height: 8, width: 90, display: 'inline-block', verticalAlign: 'middle' }}><div style={{ background: ok ? '#1f4e8c' : '#a1262b', width: `${Math.min(pct ?? 0, 100)}%`, height: 8, borderRadius: 3 }} /></div>;

function BudgetModal({ id, can, onClose }: { id: string; can: { manage: boolean; approve: boolean }; onClose: () => void }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const d = useGet<Budget & { lines: { code: string; name: string; month: number; amount: string }[] }>('bud-one', `/api/v1/bud/budgets/${id}`); const accts = useGet<Account[]>('bud-accts', '/api/v1/gl/accounts');
  const [f, setF] = useState({ acc: '', annual: '' }); const b = d.data; const byAcc = new Map<string, { name: string; m: string[] }>();
  for (const l of b?.lines ?? []) { const e = byAcc.get(l.code) ?? { name: l.name, m: Array(12).fill('0') as string[] }; e.m[l.month - 1] = l.amount; byAcc.set(l.code, e); }
  return (
    <Modal title={`${b?.name ?? ''} · ${b?.year ?? ''}`} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      {b && <p className="muted">{t(k(`bud.kind.${b.kind}`))} · {t(k(`bud.st.${b.status}`))} · {t('bud.control')}: {t(k(`bud.mode.${b.control_mode}`))} · {t('bud.total')} {b.total}</p>}
      <div style={{ overflowX: 'auto' }}><table className="table"><thead><tr><th>{t('fa.account')}</th>{Array.from({ length: 12 }, (_, i) => <th key={i} style={{ textAlign: 'right' }}>{i + 1}</th>)}</tr></thead>
        <tbody>{[...byAcc.entries()].map(([code, e]) => <tr key={code}><td>{code} {e.name}</td>{e.m.map((v, i) => <td key={i} style={{ textAlign: 'right' }}>{Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 })}</td>)}</tr>)}</tbody></table></div>
      {can.manage && b?.status === 'draft' && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 12, flexWrap: 'wrap' }}>
        <SelectField label={t('fa.account')} value={f.acc} onChange={(v) => setF({ ...f, acc: v })} options={[{ value: '', label: '—' }, ...(accts.data ?? []).filter((a) => ['expense', 'revenue'].includes(a.type)).map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))]} />
        <TextField label={t('bud.annual')} value={f.annual} onChange={(v) => setF({ ...f, annual: v })} /><button className="btn" disabled={!f.acc || !f.annual} onClick={() => void act(async () => { await request('POST', `/api/v1/bud/budgets/${id}/spread`, { accountId: f.acc, annual: f.annual }); setF({ acc: '', annual: '' }); })}>{t('bud.spread')}</button>
        {can.approve && <button className="btn btn-primary" onClick={() => void act(() => request('POST', `/api/v1/bud/budgets/${id}/approve`))}>{t('bud.approve')}</button>}</div>}
    </Modal>
  );
}

export function BudgetsPage() {
  const { t } = useI18n(); const { me } = useSession(); const has = (c: string) => !!me?.permissions.includes(c); const manage = has('bud.budgets.manage'); const encManage = has('bud.encumbrances.manage');
  const { bad, act } = useAct(); const year = new Date().getUTCFullYear(); const [tab, setTab] = useState<'variance' | 'forecast' | 'budgets' | 'enc'>('variance'); const [open, setOpen] = useState<string | null>(null); const [method, setMethod] = useState('budget');
  const list = useGet<Budget[]>('bud-list', '/api/v1/bud/budgets'); const approved = (list.data ?? []).find((b) => b.kind === 'budget' && b.status === 'approved');
  const v = useGet<Variance>('bud-var', `/api/v1/bud/variance?budgetId=${approved?.id ?? ''}`, !!approved && tab === 'variance'); const fc = useGet<Forecast>('bud-fc', `/api/v1/bud/forecast?budgetId=${approved?.id ?? ''}&method=${method}`, !!approved && tab === 'forecast');
  const encs = useGet<Enc[]>('bud-enc', '/api/v1/bud/encumbrances', tab === 'enc'); const accts = useGet<Account[]>('bud-accts', '/api/v1/gl/accounts', tab === 'enc' || tab === 'budgets');
  const [nb, setNb] = useState({ name: '', year: String(year), mode: 'warn' }); const [ne, setNe] = useState({ desc: '', acc: '', amount: '' }); const [msg, setMsg] = useState<string | null>(null);
  const t0 = v.data?.totals; const cards = t0 ? [[t('bud.revenue'), `${t0.revenueActual} / ${t0.revenueBudget}`], [t('bud.expense'), `${t0.expenseActual} / ${t0.expenseBudget}`], [t('bud.net'), `${t0.netActual} / ${t0.netBudget}`]] : [];
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.budgets')}</h1></div></div>
      <div className="tabs">{(['variance', 'forecast', 'budgets', 'enc'] as const).map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => setTab(x)}>{t(k(`bud.tab.${x}`))}</button>)}</div>
      {bad && <div className="alert alert-error">{bad}</div>}{msg && <div className="alert">{msg}</div>}
      {!approved && tab !== 'budgets' && tab !== 'enc' && <p className="muted" style={{ marginTop: 16 }}>{t('bud.noApproved')}</p>}
      {tab === 'variance' && v.data && <>
        <p className="muted" style={{ marginTop: 16 }}>{v.data.budget.name} · {t('bud.throughMonth')} {v.data.throughMonth}</p>
        <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>{cards.map(([l, x]) => <div key={l} className="panel" style={{ padding: '10px 16px', minWidth: 190 }}><div className="muted" style={{ fontSize: 12 }}>{l} ({t('bud.actualBudget')})</div><div style={{ fontSize: 20, fontWeight: 600 }}>{x}</div></div>)}</div>
        <DataTable rows={v.data.rows} rowKey={(r) => r.accountId} exportName="budget-variance" columns={[{ id: 'a', header: t('fa.account'), value: (r) => `${r.code} ${r.name}` }, { id: 'b', header: t('bud.budget'), value: (r) => r.budget, align: 'right' }, { id: 'ac', header: t('bud.actual'), value: (r) => r.actual, align: 'right' }, { id: 'e', header: t('bud.encumbered'), value: (r) => r.encumbered, align: 'right' }, { id: 'v', header: t('bud.variance'), value: (r) => r.variance, align: 'right', render: (r) => <span style={{ color: r.favorable ? undefined : '#a1262b' }}>{r.variance}</span> }, { id: 'u', header: t('bud.used'), value: (r) => String(r.usedPct ?? ''), render: (r) => <>{bar(r.usedPct, r.favorable)} {r.usedPct ?? '—'}%</> }, { id: 'an', header: t('bud.annualBudget'), value: (r) => r.annualBudget, align: 'right' }]} /></>}
      {tab === 'forecast' && fc.data && <>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', margin: '16px 0' }}><SelectField label={t('bud.method')} value={method} onChange={setMethod} options={[{ value: 'budget', label: t('bud.m.budget') }, { value: 'runrate', label: t('bud.m.runrate') }]} /><span className="muted">{t('bud.projectedNet')}: <strong>{fc.data.projectedNet}</strong></span></div>
        <DataTable rows={fc.data.rows} rowKey={(r) => r.accountId} exportName="budget-forecast" columns={[{ id: 'a', header: t('fa.account'), value: (r) => `${r.code} ${r.name}` }, { id: 'y', header: t('bud.ytd'), value: (r) => r.ytdActual, align: 'right' }, { id: 'p', header: t('bud.projected'), value: (r) => r.projected, align: 'right' }, { id: 'b', header: t('bud.annualBudget'), value: (r) => r.annualBudget, align: 'right' }, { id: 'v', header: t('bud.variance'), value: (r) => r.variance, align: 'right', render: (r) => <span style={{ color: (r.type === 'revenue' ? Number(r.variance) > 0 : Number(r.variance) < 0) ? '#a1262b' : undefined }}>{r.variance}</span> }]} /></>}
      {tab === 'budgets' && <div style={{ marginTop: 16 }}>
        {manage && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}><TextField label={t('prj.name')} value={nb.name} onChange={(x) => setNb({ ...nb, name: x })} /><TextField label={t('bud.year')} value={nb.year} onChange={(x) => setNb({ ...nb, year: x })} />
          <SelectField label={t('bud.control')} value={nb.mode} onChange={(x) => setNb({ ...nb, mode: x })} options={['none', 'warn', 'block'].map((m) => ({ value: m, label: t(k(`bud.mode.${m}`)) }))} />
          <button className="btn btn-primary" disabled={!nb.name} onClick={() => void act(async () => { const r = await request<{ id: string }>('POST', '/api/v1/bud/budgets', { name: nb.name, year: Number(nb.year), controlMode: nb.mode }); setOpen(r.id); })}>{t('prj.create')}</button></div></section>}
        <DataTable rows={list.data ?? []} rowKey={(r) => r.id} exportName="budgets" columns={[{ id: 'n', header: t('prj.name'), value: (r) => r.name, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.name}</button> }, { id: 'y', header: t('bud.year'), value: (r) => String(r.year) }, { id: 'k', header: t('bud.kindH'), value: (r) => t(k(`bud.kind.${r.kind}`)) }, { id: 's', header: t('prj.status'), value: (r) => t(k(`bud.st.${r.status}`)) }, { id: 'm', header: t('bud.control'), value: (r) => t(k(`bud.mode.${r.control_mode}`)) }, { id: 't', header: t('bud.total'), value: (r) => r.total, align: 'right' }]} /></div>}
      {tab === 'enc' && <div style={{ marginTop: 16 }}>
        {encManage && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}><TextField label={t('prj.name')} value={ne.desc} onChange={(x) => setNe({ ...ne, desc: x })} />
          <SelectField label={t('fa.account')} value={ne.acc} onChange={(x) => setNe({ ...ne, acc: x })} options={[{ value: '', label: '—' }, ...(accts.data ?? []).filter((a) => a.type === 'expense').map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))]} /><TextField label={t('prj.amount')} value={ne.amount} onChange={(x) => setNe({ ...ne, amount: x })} />
          <button className="btn btn-primary" disabled={!ne.desc || !ne.acc || !ne.amount} onClick={() => void act(async () => { const r = await request<{ warning?: boolean }>('POST', '/api/v1/bud/encumbrances', { description: ne.desc, accountId: ne.acc, amount: ne.amount, date: today() }); setMsg(r.warning ? t('bud.overWarning') : null); setNe({ desc: '', acc: '', amount: '' }); })}>{t('bud.commit')}</button>
          <button className="btn" onClick={() => void act(async () => { const r = await request<{ created: number; updated: number; cancelled: number }>('POST', '/api/v1/bud/encumbrances/sync-pos'); setMsg(`PO: +${r.created} / ~${r.updated} / −${r.cancelled}`); })}>{t('bud.syncPos')}</button></div></section>}
        <DataTable rows={encs.data ?? []} rowKey={(r) => r.id} exportName="encumbrances" columns={[{ id: 'd', header: t('prj.date'), value: (r) => r.enc_date }, { id: 'x', header: t('prj.name'), value: (r) => r.description }, { id: 'a', header: t('fa.account'), value: (r) => r.account }, { id: 'am', header: t('prj.amount'), value: (r) => r.amount, align: 'right' }, { id: 'l', header: t('bud.liquidated'), value: (r) => r.liquidated, align: 'right' }, { id: 'r', header: t('bud.remaining'), value: (r) => r.remaining, align: 'right' }, { id: 's', header: t('prj.status'), value: (r) => t(k(`bud.es.${r.status}`)) }]} /></div>}
      {open && <BudgetModal id={open} can={{ manage, approve: has('bud.budgets.approve') }} onClose={() => setOpen(null)} />}
    </div>
  );
}
