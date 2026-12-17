import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal, d10, money, qty } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';
import { PortalUsers } from './CustomerPortal';
import { Fulfillment } from './Fulfillment';

interface Doc { id: string; number: string; status: string; customer_id: string; customer_name: string; order_date?: string; quote_date?: string; valid_until?: string; is_expired?: boolean; promised_date?: string | null; total: string; discount_total: string; subtotal: string; currency: string; version: number; salesperson_email: string | null; order_id?: string | null; quote_number?: string | null; notes: string | null }
interface DocLine { id: string; line_no: number; sku: string | null; description: string; qty: string; uom: string | null; list_price: string; discount_pct: string; unit_price: string; amount: string; promised_date?: string | null; reserved_qty?: string; delivered_qty?: string }
interface DocDetail extends Doc { lines: DocLine[] }
interface Party { id: string; legal_name: string; is_customer: boolean }
interface Product { id: string; sku: string; name: string; is_sellable?: boolean }
interface Rule { id: string; name: string; percent: string; sku: string | null; customer_name: string | null; min_qty: string; active: boolean }
interface Plan { id: string; name: string; kind: string; rate: string; salespeople: number }
interface Statement { lines: { email: string; orders: number; base: string; planName: string | null; commission: string }[]; totalBase: string; totalCommission: string }
const grid = (cols: string) => ({ display: 'grid', gridTemplateColumns: cols, gap: 8, alignItems: 'end', marginTop: 12 } as const);
const useGet = <T,>(key: string, path: string, enabled = true) => {
  const { companyId } = useSession();
  return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) });
};

export function Sales() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'quotes' | 'orders' | 'fulfillment' | 'portal' | 'pricing' | 'commissions'>('orders');
  const tabs = [['quotes', 'sales.tab.quotes'], ['orders', 'sales.tab.orders'], ['fulfillment', 'sales.tab.deliveries'], ['portal', 'cportal.tab'], ['pricing', 'sales.tab.pricing'], ['commissions', 'sales.tab.commissions']] as const;
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.sales')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, k]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(k)}</button>)}</div>
      {tab === 'quotes' && <Documents kind="quotes" />}
      {tab === 'orders' && <Documents kind="orders" />}
      {tab === 'fulfillment' && <Fulfillment />}
      {tab === 'portal' && <PortalUsers />}
      {tab === 'pricing' && <Pricing />}
      {tab === 'commissions' && <Commissions />}
    </>
  );
}

function Documents({ kind }: { kind: 'quotes' | 'orders' }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const [dlg, setDlg] = useState<'new' | { view: string } | null>(null);
  const list = useGet<Doc[]>(`sales-${kind}`, `/api/v1/sales/${kind}${status ? `?status=${status}` : ''}`);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('sales-') });
  const statuses = kind === 'quotes' ? ['draft', 'sent', 'accepted', 'rejected', 'converted', 'cancelled'] : ['draft', 'pending_approval', 'approved', 'rejected', 'partially_delivered', 'delivered', 'closed', 'cancelled'];
  const cols: Column<Doc>[] = [
    { id: 'no', header: t('gl.col.number'), value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setDlg({ view: r.id })}>{r.number}</button> },
    { id: 'date', header: t('gl.col.date'), value: (r) => d10(r.order_date ?? r.quote_date ?? null) },
    { id: 'cust', header: t('sales.customer'), value: (r) => r.customer_name },
    kind === 'quotes' ? { id: 'valid', header: t('sales.validUntil'), value: (r) => d10(r.valid_until ?? null), render: (r) => <>{d10(r.valid_until ?? null)}{r.is_expired && <span className="badge" style={{ marginLeft: 6 }}>{t('sales.expired')}</span>}</> }
      : { id: 'prom', header: t('sales.promised'), value: (r) => d10(r.promised_date ?? null) },
    { id: 'rep', header: t('sales.salesperson'), value: (r) => r.salesperson_email ?? '' },
    { id: 'status', header: t('home.col.status'), value: (r) => r.status, render: (r) => <span className="badge">{t(`sales.status.${r.status}` as never)}</span> },
    { id: 'total', header: t('gl.col.amount'), value: (r) => Number(r.total), format: (r) => `${money(r.total)} ${r.currency}`, align: 'right' },
  ];
  const open = (list.data ?? []).filter((r) => (kind === 'quotes' ? ['draft', 'sent'].includes(r.status) : ['approved', 'partially_delivered'].includes(r.status)));
  return (
    <>
      <div className="cards">
        <div className="card"><div className="card-label">{t(kind === 'quotes' ? 'sales.card.openQuotes' : 'sales.card.openOrders')}</div><div className="card-value">{open.length}</div></div>
        <div className="card"><div className="card-label">{t('sales.card.value')}</div><div className="card-value">{money(open.reduce((a, r) => a + Number(r.total), 0))}</div></div>
      </div>
      <div className="data-toolbar">
        <select aria-label={t('home.col.status')} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t('proc.allStatuses')}</option>{statuses.map((s) => <option key={s} value={s}>{t(`sales.status.${s}` as never)}</option>)}</select>
        <button className="btn btn-primary" onClick={() => setDlg('new')}>{t(kind === 'quotes' ? 'sales.newQuote' : 'sales.newOrder')}</button>
      </div>
      <section className="panel"><div className="panel-head"><h2>{t(kind === 'quotes' ? 'sales.tab.quotes' : 'sales.tab.orders')}</h2></div><DataTable rows={list.data ?? []} columns={cols} rowKey={(r) => r.id} exportName={`sales-${kind}`} pageSize={15} empty={t('sales.none')} /></section>
      {dlg === 'new' && <FormDialog kind={kind} onClose={() => setDlg(null)} onDone={(id) => { void refresh(); setDlg({ view: id }); }} />}
      {dlg && typeof dlg === 'object' && <ViewDialog kind={kind} id={dlg.view} onClose={() => setDlg(null)} onChanged={() => void refresh()} onOpen={(id) => setDlg({ view: id })} />}
    </>
  );
}

function FormDialog({ kind, onClose, onDone }: { kind: 'quotes' | 'orders'; onClose: () => void; onDone: (id: string) => void }) {
  const { t } = useI18n();
  const parties = useGet<Party[]>('sales-parties', '/api/v1/parties');
  const products = useGet<Product[]>('sales-products', '/api/v1/catalog/products');
  const [customerId, setCustomerId] = useState(''); const [customerPo, setCustomerPo] = useState(''); const [notes, setNotes] = useState(''); const [err, setErr] = useState<string | null>(null);
  const [rows, setRows] = useState([{ productId: '', qty: '1', discountPct: '' }]);
  const set = (i: number, p: Partial<(typeof rows)[0]>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  const submit = async () => {
    setErr(null);
    try {
      const lines = rows.filter((r) => r.productId).map((r) => ({ productId: r.productId, qty: r.qty, ...(r.discountPct ? { discountPct: r.discountPct } : {}) }));
      const res = await request<{ id: string }>('POST', `/api/v1/sales/${kind}`, { customerId, notes: notes || null, ...(kind === 'orders' && customerPo ? { customerPo } : {}), lines });
      onDone(res.id);
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={t(kind === 'quotes' ? 'sales.newQuote' : 'sales.newOrder')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="row" style={{ gap: 12 }}>
        <SelectField label={t('sales.customer')} value={customerId} onChange={setCustomerId} options={[{ value: '', label: '—' }, ...(parties.data ?? []).filter((p) => p.is_customer).map((p) => ({ value: p.id, label: p.legal_name }))]} />
        {kind === 'orders' && <TextField label={t('sales.customerPo')} value={customerPo} onChange={setCustomerPo} />}
        <TextField label={t('proc.comment')} value={notes} onChange={setNotes} />
      </div>
      <div style={grid('minmax(0,4fr) minmax(0,1fr) minmax(0,1fr)')}>
        {[t('inv.col.product'), t('inv.col.qty'), t('sales.discountPct')].map((h, i) => <span key={i} className="muted">{h}</span>)}
        {rows.map((r, i) => (
          <Fragment key={i}>
            <SelectField label="" value={r.productId} onChange={(v) => set(i, { productId: v })} options={[{ value: '', label: '—' }, ...(products.data ?? []).filter((p) => p.is_sellable !== false).map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))]} />
            <TextField label="" value={r.qty} onChange={(v) => set(i, { qty: v })} />
            <TextField label="" value={r.discountPct} onChange={(v) => set(i, { discountPct: v })} hint={t('sales.autoDiscount')} />
          </Fragment>))}
      </div>
      <FormActions>
        <button className="btn" onClick={() => setRows([...rows, { productId: '', qty: '1', discountPct: '' }])}>{t('sales.add')}</button>
        <button className="btn btn-primary" disabled={!customerId || !rows.some((r) => r.productId)} onClick={() => void submit()}>{t('proc.save')}</button>
      </FormActions>
    </Modal>
  );
}

function ViewDialog({ kind, id, onClose, onChanged, onOpen }: { kind: 'quotes' | 'orders'; id: string; onClose: () => void; onChanged: () => void; onOpen: (id: string) => void }) {
  const { t } = useI18n();
  const q = useGet<DocDetail>(`sales-${kind}-one`, `/api/v1/sales/${kind}/${id}`);
  const [err, setErr] = useState<string | null>(null);
  const act = async (path: string) => { setErr(null); try { const r = await request<{ id: string }>('POST', `/api/v1/sales/${kind}/${id}/${path}`, {}); onChanged(); if (path === 'convert') { onClose(); onOpen(r.id); } else await q.refetch(); } catch (e) { setErr((e as Error).message); } };
  const d = q.data;
  const ship = async () => {
    setErr(null);
    try {
      const lines = (d?.lines ?? []).filter((l) => Number(l.qty) - Number(l.delivered_qty ?? 0) > 0).map((l) => ({ orderLineId: l.id, qty: String(Number(l.qty) - Number(l.delivered_qty ?? 0)) }));
      await request('POST', '/api/v1/sales/deliveries', { orderId: id, lines });
      onChanged(); await q.refetch();
    } catch (e) { setErr((e as Error).message); }
  };
  const cols: Column<DocLine>[] = [
    { id: 'n', header: '#', value: (l) => l.line_no },
    { id: 'item', header: t('inv.col.product'), value: (l) => l.description, render: (l) => <>{l.sku && <span className="muted">{l.sku} · </span>}{l.description}</> },
    { id: 'qty', header: t('inv.col.qty'), value: (l) => Number(l.qty), format: (l) => `${qty(l.qty)} ${l.uom ?? ''}`, align: 'right' },
    { id: 'list', header: t('sales.listPrice'), value: (l) => Number(l.list_price), format: (l) => money(l.list_price), align: 'right' },
    { id: 'disc', header: t('sales.discountPct'), value: (l) => Number(l.discount_pct), format: (l) => `${Number(l.discount_pct)}%`, align: 'right' },
    { id: 'unit', header: t('proc.unitPrice'), value: (l) => Number(l.unit_price), format: (l) => money(l.unit_price), align: 'right' },
    ...(kind === 'orders' ? [{ id: 'res', header: t('sales.reserved'), value: (l: DocLine) => Number(l.reserved_qty ?? 0), format: (l: DocLine) => qty(l.reserved_qty ?? 0), align: 'right' as const }, { id: 'del', header: t('sales.delivered'), value: (l: DocLine) => Number(l.delivered_qty ?? 0), format: (l: DocLine) => qty(l.delivered_qty ?? 0), align: 'right' as const }, { id: 'prom', header: t('sales.promised'), value: (l: DocLine) => d10(l.promised_date ?? null) }] : []),
    { id: 'amt', header: t('gl.col.amount'), value: (l) => Number(l.amount), format: (l) => money(l.amount), align: 'right' },
  ];
  const s = d?.status;
  return (
    <Modal title={d ? `${d.number} · ${d.customer_name}` : '…'} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      {d && (
        <>
          <div className="row" style={{ gap: 24, marginBottom: 12 }}>
            <div><span className="muted">{t('home.col.status')}</span><div><span className="badge">{t(`sales.status.${d.status}` as never)}</span></div></div>
            <div><span className="muted">{t('sales.salesperson')}</span><div>{d.salesperson_email}</div></div>
            <div><span className="muted">{t('sales.subtotal')}</span><div>{money(d.subtotal)}</div></div>
            <div><span className="muted">{t('sales.discount')}</span><div>−{money(d.discount_total)}</div></div>
            <div><span className="muted">{t('gl.col.amount')}</span><div><strong>{money(d.total)} {d.currency}</strong></div></div>
            {kind === 'orders' && <div><span className="muted">{t('sales.promised')}</span><div>{d10(d.promised_date ?? null)}</div></div>}
          </div>
          <DataTable rows={d.lines} columns={cols} rowKey={(l) => l.id} exportName={d.number} pageSize={50} empty="" />
          <FormActions>
            {kind === 'quotes' && s === 'draft' && <button className="btn btn-primary" onClick={() => void act('send')}>{t('sales.send')}</button>}
            {kind === 'quotes' && s === 'sent' && <button className="btn btn-primary" onClick={() => void act('accept')}>{t('sales.accept')}</button>}
            {kind === 'quotes' && s === 'sent' && <button className="btn" onClick={() => void act('reject')}>{t('sales.reject')}</button>}
            {kind === 'quotes' && s === 'accepted' && <button className="btn btn-primary" onClick={() => void act('convert')}>{t('sales.convert')}</button>}
            {kind === 'quotes' && d.order_id && <button className="btn" onClick={() => { onClose(); }}>{t('sales.converted')}</button>}
            {kind === 'orders' && ['draft', 'rejected'].includes(s ?? '') && <button className="btn btn-primary" onClick={() => void act('submit')}>{t('sales.submit')}</button>}
            {kind === 'orders' && ['approved', 'partially_delivered'].includes(s ?? '') && <button className="btn btn-primary" onClick={() => void ship()}>{t('sales.ship')}</button>}
            {kind === 'orders' && ['partially_delivered', 'delivered', 'closed'].includes(s ?? '') && <button className="btn" onClick={() => void act('invoice')}>{t('sales.invoice')}</button>}
            {kind === 'orders' && ['approved', 'partially_delivered', 'delivered'].includes(s ?? '') && <button className="btn" onClick={() => void act('close')}>{t('sales.close')}</button>}
            {['draft', 'sent', 'accepted'].includes(s ?? '') && kind === 'quotes' && <button className="btn" onClick={() => void act('cancel')}>{t('sales.cancel')}</button>}
            {kind === 'orders' && ['draft', 'rejected', 'pending_approval', 'approved'].includes(s ?? '') && <button className="btn" onClick={() => void act('cancel')}>{t('sales.cancel')}</button>}
          </FormActions>
        </>
      )}
    </Modal>
  );
}

function Pricing() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const accounts = useGet<{ id: string; code: string; name: string; type: string }[]>('sales-accounts', '/api/v1/gl/accounts');
  const settings = useGet<{ maxDiscountPct: string; quoteValidityDays: number; revenueAccountId?: string | null }>('sales-settings', '/api/v1/sales/settings');
  const rules = useGet<Rule[]>('sales-rules', '/api/v1/sales/discount-rules');
  const products = useGet<Product[]>('sales-products', '/api/v1/catalog/products');
  const [form, setForm] = useState<{ maxDiscountPct: string; quoteValidityDays: string } | null>(null);
  const [rule, setRule] = useState({ name: '', percent: '', minQty: '' }); const [err, setErr] = useState<string | null>(null);
  const [chk, setChk] = useState({ productId: '', qty: '1' }); const [res, setRes] = useState<{ available: string | null; promisedDate: string | null; shortfall: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('sales-') });
  const cur = form ?? (settings.data ? { maxDiscountPct: settings.data.maxDiscountPct, quoteValidityDays: String(settings.data.quoteValidityDays) } : null);
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); void refresh(); } catch (e) { setErr((e as Error).message); } };
  const cols: Column<Rule>[] = [
    { id: 'n', header: t('sales.ruleName'), value: (r) => r.name }, { id: 'p', header: t('sales.discountPct'), value: (r) => Number(r.percent), format: (r) => `${Number(r.percent)}%`, align: 'right' },
    { id: 's', header: t('inv.col.product'), value: (r) => r.sku ?? t('sales.any') }, { id: 'c', header: t('sales.customer'), value: (r) => r.customer_name ?? t('sales.any') },
    { id: 'm', header: t('sales.minQty'), value: (r) => Number(r.min_qty), format: (r) => qty(r.min_qty), align: 'right' },
    { id: 'a', header: '', value: (r) => String(r.active), render: (r) => <button className="btn-link" onClick={() => void run(() => request('PATCH', `/api/v1/sales/discount-rules/${r.id}`, { active: !r.active }))}>{r.active ? t('sales.deactivate') : t('sales.activate')}</button> },
  ];
  return (
    <>
      {err && <div className="alert alert-error">{err}</div>}
      <section className="panel">
        <div className="panel-head"><h2>{t('sales.limits')}</h2></div>
        {cur && <div className="row" style={{ gap: 12, alignItems: 'end' }}>
          <TextField label={t('sales.maxDiscount')} value={cur.maxDiscountPct} onChange={(v) => setForm({ ...cur, maxDiscountPct: v })} hint={t('sales.maxDiscountHint')} />
          <TextField label={t('sales.validityDays')} value={cur.quoteValidityDays} onChange={(v) => setForm({ ...cur, quoteValidityDays: v })} />
          <SelectField label={t('sales.revenueAccount')} value={settings.data?.revenueAccountId ?? ''} onChange={(v) => void run(() => request('PUT', '/api/v1/sales/settings', { revenueAccountId: v || null }))} options={[{ value: '', label: '—' }, ...(accounts.data ?? []).filter((a) => a.type === 'revenue').map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))]} />
          <button className="btn btn-primary" disabled={!form} onClick={() => void run(async () => { await request('PUT', '/api/v1/sales/settings', { maxDiscountPct: form!.maxDiscountPct, quoteValidityDays: Number(form!.quoteValidityDays) }); setForm(null); })}>{t('proc.save')}</button>
        </div>}
      </section>
      <section className="panel"><div className="panel-head"><h2>{t('sales.discountRules')}</h2></div>
        <DataTable rows={rules.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="discount-rules" pageSize={10} empty={t('sales.noRules')} />
        <div className="row" style={{ gap: 12, alignItems: 'end', padding: 16 }}>
          <TextField label={t('sales.ruleName')} value={rule.name} onChange={(v) => setRule({ ...rule, name: v })} />
          <TextField label={t('sales.discountPct')} value={rule.percent} onChange={(v) => setRule({ ...rule, percent: v })} />
          <TextField label={t('sales.minQty')} value={rule.minQty} onChange={(v) => setRule({ ...rule, minQty: v })} />
          <button className="btn btn-primary" disabled={!rule.name || !rule.percent} onClick={() => void run(async () => { await request('POST', '/api/v1/sales/discount-rules', { name: rule.name, percent: rule.percent, ...(rule.minQty ? { minQty: rule.minQty } : {}) }); setRule({ name: '', percent: '', minQty: '' }); })}>{t('sales.add')}</button>
        </div>
      </section>
      <section className="panel"><div className="panel-head"><h2>{t('sales.checkAvailability')}</h2></div>
        <div className="row" style={{ gap: 12, alignItems: 'end', padding: 16 }}>
          <SelectField label={t('inv.col.product')} value={chk.productId} onChange={(v) => setChk({ ...chk, productId: v })} options={[{ value: '', label: '—' }, ...(products.data ?? []).map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))]} />
          <TextField label={t('inv.col.qty')} value={chk.qty} onChange={(v) => setChk({ ...chk, qty: v })} />
          <button className="btn" disabled={!chk.productId} onClick={() => void run(async () => setRes(await request('POST', '/api/v1/sales/availability', chk)))}>{t('sales.check')}</button>
          {res && <span>{t('sales.available')}: <strong>{res.available === null ? '—' : qty(res.available)}</strong> · {t('sales.promised')}: <strong>{res.promisedDate ?? t('sales.noSupply')}</strong>{Number(res.shortfall) > 0 && res.promisedDate === null && ` (${t('sales.short')} ${qty(res.shortfall)})`}</span>}
        </div>
      </section>
    </>
  );
}

function Commissions() {
  const { t } = useI18n();
  const year = new Date().getFullYear();
  const [from, setFrom] = useState(`${year}-01-01`); const [to, setTo] = useState(`${year}-12-31`);
  const st = useGet<Statement>('sales-commissions', `/api/v1/sales/commissions?from=${from}&to=${to}`);
  const plans = useGet<Plan[]>('sales-plans', '/api/v1/sales/commission-plans');
  const cols: Column<Statement['lines'][0]>[] = [
    { id: 'e', header: t('sales.salesperson'), value: (r) => r.email }, { id: 'o', header: t('sales.tab.orders'), value: (r) => r.orders, align: 'right' },
    { id: 'b', header: t('sales.base'), value: (r) => Number(r.base), format: (r) => money(r.base), align: 'right' }, { id: 'p', header: t('sales.plan'), value: (r) => r.planName ?? '—' },
    { id: 'c', header: t('sales.commission'), value: (r) => Number(r.commission), format: (r) => money(r.commission), align: 'right' },
  ];
  const pcols: Column<Plan>[] = [
    { id: 'n', header: t('sales.plan'), value: (r) => r.name }, { id: 'k', header: t('sales.planKind'), value: (r) => r.kind },
    { id: 'r', header: t('sales.rate'), value: (r) => Number(r.rate), format: (r) => (r.kind === 'flat' ? `${(Number(r.rate) * 100).toFixed(2)}%` : '—'), align: 'right' }, { id: 's', header: t('sales.salespeople'), value: (r) => r.salespeople, align: 'right' },
  ];
  return (
    <>
      <div className="data-toolbar"><TextField label={t('gl.from')} type="date" value={from} onChange={setFrom} /><TextField label={t('gl.to')} type="date" value={to} onChange={setTo} /></div>
      <section className="panel"><div className="panel-head"><h2>{t('sales.statement')}</h2></div>
        <DataTable rows={st.data?.lines ?? []} columns={cols} rowKey={(r) => r.email} exportName="commissions" pageSize={15} empty={t('sales.none')} />
        {st.data && <p style={{ padding: '0 16px' }}>{t('sales.base')}: <strong>{money(st.data.totalBase)}</strong> · {t('sales.commission')}: <strong>{money(st.data.totalCommission)}</strong></p>}
      </section>
      <section className="panel"><div className="panel-head"><h2>{t('sales.plans')}</h2></div><DataTable rows={plans.data ?? []} columns={pcols} rowKey={(r) => r.id} exportName="commission-plans" pageSize={10} empty={t('sales.noPlans')} /></section>
    </>
  );
}
