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

interface Group { id: string; code: string; name: string; currency: string; members: number }
interface Detail { id: string; code: string; name: string; currency: string; members: { company_id: string; code: string; name: string; base_currency: string; ownership_pct: string; method: string }[]; maps: { id: string; account_code: string; group_code: string }[]; rules: { id: string; name: string; debit_code: string; credit_code: string }[]; adjustments: { id: string; adj_date: string; description: string; lines: { code: string; debit?: string; credit?: string }[] }[] }
interface Cons {
  currency: string; asOf: string; from: string; members: { companyId: string; code: string; currency: string; closingRate: string; averageRate: string; cta: string; nci: string; ownershipPct: string; method: string }[];
  rows: { code: string; name: string; type: string; members: Record<string, string>; combined: string; eliminations: string; adjustments: string; consolidated: string }[];
  eliminations: { name: string; side1: string; side2: string; eliminated: string; mismatch: string; reconciled: boolean }[]; totals: { debit: string; credit: string; balanced: boolean };
  statements: { assets: string; liabilities: string; equity: string; revenue: string; expenses: string; netIncome: string }; nci: string;
}
interface Company { id: string; code: string; name: string }

export function ConsolidationPage() {
  const { t } = useI18n(); const { me } = useSession(); const can = !!me?.permissions.includes('con.groups.manage'); const { bad, act } = useAct();
  const groups = useGet<Group[]>('con-groups', '/api/v1/con/groups'); const [sel, setSel] = useState(''); const gid = sel || groups.data?.[0]?.id || '';
  const [tab, setTab] = useState<'report' | 'setup'>('report'); const [asOf, setAsOf] = useState(today());
  const detail = useGet<Detail>('con-detail', `/api/v1/con/groups/${gid}`, !!gid); const rep = useGet<Cons>('con-rep', `/api/v1/con/groups/${gid}/consolidate?asOf=${asOf}`, !!gid && tab === 'report' && /^\d{4}-\d{2}-\d{2}$/.test(asOf));
  const companies = useGet<Company[]>('con-companies', '/api/v1/org/companies', tab === 'setup');
  const [ng, setNg] = useState({ code: '', name: '', currency: 'USD' }); const [mem, setMem] = useState({ company: '', pct: '100' }); const [rule, setRule] = useState({ name: '', debit: '', credit: '' }); const [adj, setAdj] = useState({ desc: '', dr: '', cr: '', amount: '' });
  const d = detail.data; const r = rep.data;
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.finance')}</div><h1>{t('nav.consolidation')}</h1></div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}>{(groups.data?.length ?? 0) > 0 && <SelectField label={t('con.group')} value={gid} onChange={setSel} options={(groups.data ?? []).map((g) => ({ value: g.id, label: `${g.code} · ${g.name} (${g.currency})` }))} />}</div></div>
      {bad && <div className="alert alert-error">{bad}</div>}
      {can && <section className="panel" style={{ padding: 12, marginBottom: 12 }}><div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}><TextField label={t('con.code')} value={ng.code} onChange={(v) => setNg({ ...ng, code: v })} /><TextField label={t('con.name')} value={ng.name} onChange={(v) => setNg({ ...ng, name: v })} /><TextField label={t('con.currency')} value={ng.currency} onChange={(v) => setNg({ ...ng, currency: v.toUpperCase() })} />
        <button className="btn" disabled={!ng.code || !ng.name} onClick={() => void act(async () => { const g = await request<{ id: string }>('POST', '/api/v1/con/groups', ng); setSel(g.id); setNg({ code: '', name: '', currency: 'USD' }); })}>{t('con.newGroup')}</button></div></section>}
      {gid && <>
        <div className="tabs">{(['report', 'setup'] as const).map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => setTab(x)}>{t(k(`con.tab.${x}`))}</button>)}</div>
        {tab === 'report' && <div style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginBottom: 12 }}><TextField label={t('con.asOf')} value={asOf} onChange={setAsOf} /></div>
          {r && <>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>{[[t('con.assets'), r.statements.assets], [t('con.liabilities'), r.statements.liabilities], [t('con.equity'), r.statements.equity], [t('con.netIncome'), r.statements.netIncome], [t('con.nci'), r.nci]].map(([l, v]) => <div key={l} className="panel" style={{ padding: '10px 16px', minWidth: 150 }}><div className="muted" style={{ fontSize: 12 }}>{l} ({r.currency})</div><div style={{ fontSize: 20, fontWeight: 600 }}>{v}</div></div>)}</div>
            <p className="muted">{r.totals.balanced ? t('con.balanced') : t('con.unbalanced')} · {r.members.map((m) => `${m.code} ${m.currency} → ${r.currency}: ${m.closingRate} / ${m.averageRate}${m.ownershipPct !== '100.0000' ? ` · ${m.ownershipPct}%` : ''}`).join(' · ')}</p>
            <DataTable rows={r.rows} rowKey={(x) => x.code} exportName="consolidation" columns={[{ id: 'c', header: t('con.code'), value: (x) => x.code }, { id: 'n', header: t('con.name'), value: (x) => x.name },
              ...r.members.map((m) => ({ id: `m${m.companyId}`, header: m.code, value: (x: Cons['rows'][number]) => x.members[m.companyId] ?? '0.00', align: 'right' as const })),
              { id: 'cb', header: t('con.combined'), value: (x) => x.combined, align: 'right' }, { id: 'e', header: t('con.eliminations'), value: (x) => x.eliminations, align: 'right' }, { id: 'a', header: t('con.adjustments'), value: (x) => x.adjustments, align: 'right' }, { id: 'co', header: t('con.consolidated'), value: (x) => x.consolidated, align: 'right', render: (x) => <strong>{x.consolidated}</strong> }]} />
            {r.eliminations.length > 0 && <><h3 style={{ marginTop: 20 }}>{t('con.reconciliation')}</h3><DataTable rows={r.eliminations} rowKey={(x) => x.name} exportName="eliminations" columns={[{ id: 'n', header: t('con.rule'), value: (x) => x.name }, { id: 's1', header: t('con.side1'), value: (x) => x.side1, align: 'right' }, { id: 's2', header: t('con.side2'), value: (x) => x.side2, align: 'right' }, { id: 'e', header: t('con.eliminated'), value: (x) => x.eliminated, align: 'right' }, { id: 'm', header: t('con.mismatch'), value: (x) => x.mismatch, align: 'right', render: (x) => <span style={{ color: x.reconciled ? undefined : '#a1262b' }}>{x.mismatch}</span> }]} /></>}</>}</div>}
        {tab === 'setup' && d && <div style={{ marginTop: 16 }}>
          <h3>{t('con.members')}</h3>
          <DataTable rows={d.members} rowKey={(x) => x.company_id} exportName="members" columns={[{ id: 'c', header: t('con.company'), value: (x) => `${x.code} · ${x.name}` }, { id: 'b', header: t('con.currency'), value: (x) => x.base_currency }, { id: 'p', header: t('con.ownership'), value: (x) => x.ownership_pct, align: 'right' }, { id: 'm', header: t('con.method'), value: (x) => t(k(`con.method.${x.method}`)) },
            { id: 'x', header: '', value: () => '', render: (x) => can ? <button className="btn-link" onClick={() => void act(() => request('DELETE', `/api/v1/con/groups/${gid}/members/${x.company_id}`))}>{t('con.remove')}</button> : null }]} />
          {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', margin: '8px 0 20px' }}><SelectField label={t('con.company')} value={mem.company} onChange={(v) => setMem({ ...mem, company: v })} options={[{ value: '', label: '—' }, ...(companies.data ?? []).map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))]} /><TextField label={t('con.ownership')} value={mem.pct} onChange={(v) => setMem({ ...mem, pct: v })} /><button className="btn" disabled={!mem.company} onClick={() => void act(() => request('PUT', `/api/v1/con/groups/${gid}/members/${mem.company}`, { ownershipPct: mem.pct }))}>{t('con.addMember')}</button></div>}
          <h3>{t('con.rules')}</h3>
          <DataTable rows={d.rules} rowKey={(x) => x.id} exportName="rules" columns={[{ id: 'n', header: t('con.rule'), value: (x) => x.name }, { id: 'd', header: t('con.debitCode'), value: (x) => x.debit_code }, { id: 'c', header: t('con.creditCode'), value: (x) => x.credit_code }, { id: 'x', header: '', value: () => '', render: (x) => can ? <button className="btn-link" onClick={() => void act(() => request('DELETE', `/api/v1/con/groups/${gid}/rules/${x.id}`))}>{t('con.remove')}</button> : null }]} />
          {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', margin: '8px 0 20px' }}><TextField label={t('con.rule')} value={rule.name} onChange={(v) => setRule({ ...rule, name: v })} /><TextField label={t('con.debitCode')} value={rule.debit} onChange={(v) => setRule({ ...rule, debit: v })} /><TextField label={t('con.creditCode')} value={rule.credit} onChange={(v) => setRule({ ...rule, credit: v })} /><button className="btn" disabled={!rule.name || !rule.debit || !rule.credit} onClick={() => void act(async () => { await request('POST', `/api/v1/con/groups/${gid}/rules`, { name: rule.name, debitCode: rule.debit, creditCode: rule.credit }); setRule({ name: '', debit: '', credit: '' }); })}>{t('con.addRule')}</button></div>}
          <h3>{t('con.adjustments')}</h3>
          <DataTable rows={d.adjustments} rowKey={(x) => x.id} exportName="adjustments" columns={[{ id: 'd', header: t('con.date'), value: (x) => x.adj_date }, { id: 'n', header: t('con.name'), value: (x) => x.description }, { id: 'l', header: t('con.lines'), value: (x) => x.lines.map((l) => `${l.code} ${l.debit ? `Dr ${l.debit}` : `Cr ${l.credit ?? ''}`}`).join(' · ') }, { id: 'x', header: '', value: () => '', render: (x) => can ? <button className="btn-link" onClick={() => void act(() => request('DELETE', `/api/v1/con/groups/${gid}/adjustments/${x.id}`))}>{t('con.remove')}</button> : null }]} />
          {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8 }}><TextField label={t('con.name')} value={adj.desc} onChange={(v) => setAdj({ ...adj, desc: v })} /><TextField label={t('con.debitCode')} value={adj.dr} onChange={(v) => setAdj({ ...adj, dr: v })} /><TextField label={t('con.creditCode')} value={adj.cr} onChange={(v) => setAdj({ ...adj, cr: v })} /><TextField label={t('con.amount')} value={adj.amount} onChange={(v) => setAdj({ ...adj, amount: v })} />
            <button className="btn" disabled={!adj.desc || !adj.dr || !adj.cr || !adj.amount} onClick={() => void act(async () => { await request('POST', `/api/v1/con/groups/${gid}/adjustments`, { date: asOf, description: adj.desc, lines: [{ code: adj.dr, debit: adj.amount }, { code: adj.cr, credit: adj.amount }] }); setAdj({ desc: '', dr: '', cr: '', amount: '' }); })}>{t('con.addAdjustment')}</button></div>}
        </div>}
      </>}
      {!gid && !groups.isLoading && <p className="muted" style={{ marginTop: 16 }}>{t('con.empty')}</p>}
    </div>
  );
}
