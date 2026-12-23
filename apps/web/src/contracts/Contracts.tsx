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

interface Contract { id: string; number: string; name: string; status: string; customer: string; start_date: string; end_date: string; billing_period: string; auto_renew: boolean; renewals: number; mrr: string; arr: string; escalator_pct: string }
interface Detail extends Contract { notice_days: number; nextBillDate: string | null; lines: { lineNo: number; description: string; quantity: string; unitPrice: string }[]; invoices: { ar_document_id: string; period_start: string; period_end: string; amount: string; prorated: boolean }[]; events: { seq: string; type: string; created_at: string }[] }
interface Summary { active: number; mrr: string; arr: string; expiring: { id: string; number: string; customer: string; endDate: string; daysLeft: number; autoRenew: boolean }[] }
interface Party { id: string; legal_name: string; is_customer: boolean }

function ContractModal({ id, can, canRun, onClose }: { id: string; can: boolean; canRun: boolean; onClose: () => void }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const d = useGet<Detail>('ctr-one', `/api/v1/ctr/contracts/${id}`); const c = d.data; const post = (p: string, b: object = {}) => void act(() => request('POST', `/api/v1/ctr/contracts/${id}/${p}`, b));
  return (
    <Modal title={`${c?.number ?? ''} · ${c?.name ?? ''}`} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      {c && <>
        <p className="muted">{c.customer} · {t(k(`ctr.st.${c.status}`))} · {t(k(`ctr.per.${c.billing_period}`))} · {c.start_date} → {c.end_date}{c.auto_renew ? ` · ${t('ctr.autoRenew')}` : ''} · MRR {c.mrr} · ARR {c.arr}</p>
        <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
          {can && c.status === 'draft' && <button className="btn btn-primary" onClick={() => post('activate')}>{t('ctr.activate')}</button>}
          {canRun && c.status === 'active' && <button className="btn btn-primary" onClick={() => post('bill', { asOf: today() })}>{t('ctr.billNow')}</button>}
          {can && c.status === 'active' && <><button className="btn" onClick={() => post('renew')}>{t('ctr.renew')}</button><button className="btn" onClick={() => post('suspend', { reason: 'Suspended' })}>{t('ctr.suspend')}</button></>}
          {can && c.status === 'suspended' && <button className="btn" onClick={() => post('resume')}>{t('ctr.resume')}</button>}
          {can && ['active', 'suspended'].includes(c.status) && <button className="btn" onClick={() => post('cancel', { reason: 'Cancelled' })}>{t('ctr.cancel')}</button>}
          {c.nextBillDate && <span className="muted" style={{ alignSelf: 'center' }}>{t('ctr.nextBill')}: {c.nextBillDate}</span>}</div>
        <h3>{t('ctr.lines')}</h3>
        <table className="table"><thead><tr><th>{t('prj.name')}</th><th style={{ textAlign: 'right' }}>{t('ctr.qty')}</th><th style={{ textAlign: 'right' }}>{t('ctr.price')}</th></tr></thead><tbody>{c.lines.map((l) => <tr key={l.lineNo}><td>{l.description}</td><td style={{ textAlign: 'right' }}>{l.quantity}</td><td style={{ textAlign: 'right' }}>{l.unitPrice}</td></tr>)}</tbody></table>
        <h3>{t('ctr.invoices')}</h3>
        <table className="table"><thead><tr><th>{t('ctr.period')}</th><th style={{ textAlign: 'right' }}>{t('prj.amount')}</th></tr></thead><tbody>{c.invoices.map((i) => <tr key={i.ar_document_id}><td>{i.period_start} → {i.period_end}{i.prorated ? ' *' : ''}</td><td style={{ textAlign: 'right' }}>{i.amount}</td></tr>)}</tbody></table>
        <h3>{t('ctr.history')}</h3>
        <ul>{c.events.map((e) => <li key={e.seq}>{new Date(e.created_at).toLocaleString()} — {t(k(`ctr.ev.${e.type}`))}</li>)}</ul></>}
    </Modal>
  );
}

export function ContractsPage() {
  const { t } = useI18n(); const { me } = useSession(); const has = (c: string) => !!me?.permissions.includes(c); const can = has('ctr.contracts.manage'); const canRun = has('ctr.billing.run');
  const { bad, act } = useAct(); const sum = useGet<Summary>('ctr-sum', '/api/v1/ctr/summary'); const list = useGet<Contract[]>('ctr-list', '/api/v1/ctr/contracts'); const parties = useGet<Party[]>('ctr-parties', '/api/v1/parties', can);
  const accts = useGet<{ id: string; code: string; name: string; type: string }[]>('ctr-accts', '/api/v1/gl/accounts', can);
  const [f, setF] = useState({ name: '', customer: '', period: 'monthly', start: today(), end: `${new Date().getFullYear() + 1}-${today().slice(5)}`, desc: '', qty: '1', price: '', rev: '', auto: false }); const [open, setOpen] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null); const s = sum.data;
  const cards = s ? [[t('ctr.activeCount'), String(s.active)], ['MRR', s.mrr], ['ARR', s.arr], [t('ctr.expiring'), String(s.expiring.length)]] : [];
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.contracts')}</h1></div>
        {canRun && <button className="btn btn-primary" onClick={() => void act(async () => { const r = await request<{ billed: unknown[]; renewed: string[]; expired: string[] }>('POST', '/api/v1/ctr/run', { asOf: today() }); setMsg(`${t('ctr.runDone')}: ${r.billed.length} / ${r.renewed.length} / ${r.expired.length}`); })}>{t('ctr.runBilling')}</button>}</div>
      {bad && <div className="alert alert-error">{bad}</div>}{msg && <div className="alert">{msg}</div>}
      <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>{cards.map(([l, v]) => <div key={l} className="panel" style={{ padding: '10px 16px', minWidth: 130 }}><div className="muted" style={{ fontSize: 12 }}>{l}</div><div style={{ fontSize: 22, fontWeight: 600 }}>{v}</div></div>)}</div>
      {can && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div className="panel-head"><h2>{t('ctr.new')}</h2></div><div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
        <TextField label={t('prj.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} />
        <SelectField label={t('crm.customer')} value={f.customer} onChange={(v) => setF({ ...f, customer: v })} options={[{ value: '', label: '—' }, ...(parties.data ?? []).filter((p) => p.is_customer).map((p) => ({ value: p.id, label: p.legal_name }))]} />
        <SelectField label={t('ctr.billing')} value={f.period} onChange={(v) => setF({ ...f, period: v })} options={['monthly', 'quarterly', 'annual'].map((x) => ({ value: x, label: t(k(`ctr.per.${x}`)) }))} />
        <TextField label={t('ctr.start')} value={f.start} onChange={(v) => setF({ ...f, start: v })} /><TextField label={t('ctr.end')} value={f.end} onChange={(v) => setF({ ...f, end: v })} />
        <TextField label={t('ctr.service')} value={f.desc} onChange={(v) => setF({ ...f, desc: v })} /><TextField label={t('ctr.qty')} value={f.qty} onChange={(v) => setF({ ...f, qty: v })} /><TextField label={t('ctr.price')} value={f.price} onChange={(v) => setF({ ...f, price: v })} />
        <SelectField label={t('prj.revenueAccount')} value={f.rev} onChange={(v) => setF({ ...f, rev: v })} options={[{ value: '', label: '—' }, ...(accts.data ?? []).filter((a) => a.type === 'revenue').map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))]} />
        <label><input type="checkbox" checked={f.auto} onChange={(e) => setF({ ...f, auto: e.target.checked })} /> {t('ctr.autoRenew')}</label>
        <button className="btn btn-primary" disabled={!f.name || !f.customer || !f.desc || !f.price} onClick={() => void act(async () => { const r = await request<{ id: string }>('POST', '/api/v1/ctr/contracts', { name: f.name, customerId: f.customer, billingPeriod: f.period, startDate: f.start, endDate: f.end, autoRenew: f.auto, ...(f.rev ? { revenueAccountId: f.rev } : {}), lines: [{ description: f.desc, quantity: f.qty, unitPrice: f.price }] }); setOpen(r.id); })}>{t('prj.create')}</button></div></section>}
      <DataTable rows={list.data ?? []} rowKey={(r) => r.id} exportName="contracts" columns={[{ id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> }, { id: 'nm', header: t('prj.name'), value: (r) => r.name }, { id: 'c', header: t('crm.customer'), value: (r) => r.customer }, { id: 's', header: t('prj.status'), value: (r) => t(k(`ctr.st.${r.status}`)) }, { id: 'p', header: t('ctr.billing'), value: (r) => t(k(`ctr.per.${r.billing_period}`)) }, { id: 'e', header: t('ctr.end'), value: (r) => r.end_date }, { id: 'm', header: 'MRR', value: (r) => r.mrr, align: 'right' }, { id: 'a', header: 'ARR', value: (r) => r.arr, align: 'right' }]} />
      {open && <ContractModal id={open} can={can} canRun={canRun} onClose={() => setOpen(null)} />}
    </div>
  );
}
