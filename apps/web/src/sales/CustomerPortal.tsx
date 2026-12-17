import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal, d10, money, qty } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';

interface CatItem { id: string; sku: string; name: string; price: string; availability: 'in_stock' | 'backorder' | 'service' }
interface OrderRow { id: string; number: string; status: string; order_date: string; promised_date: string | null; customer_po: string | null; total: string; currency: string; source: string }
interface OrderDetail extends OrderRow { lines: { id: string; sku: string | null; description: string; qty: string; unit_price: string; amount: string; delivered_qty: string }[]; deliveries: { number: string; delivery_date: string; carrier: string | null; tracking_no: string | null }[]; invoices: { number: string; doc_date: string; due_date: string; total: string; kind: string }[] }
const useGet = <T,>(key: string, path: string) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) }); };

/** What a customer sees: their catalog with their prices, their orders with shipment tracking and invoices. */
export function CustomerPortal() {
  const { t } = useI18n(); const qc = useQueryClient();
  const me = useGet<{ name: string }>('cportal-me', '/api/v1/sales/portal/me');
  const catalog = useGet<CatItem[]>('cportal-catalog', '/api/v1/sales/portal/catalog');
  const orders = useGet<OrderRow[]>('cportal-orders', '/api/v1/sales/portal/orders');
  const [cart, setCart] = useState<Record<string, string>>({}); const [po, setPo] = useState(''); const [err, setErr] = useState<string | null>(null); const [info, setInfo] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const items = (catalog.data ?? []).filter((c) => Number(cart[c.id] ?? 0) > 0);
  const total = items.reduce((s, c) => s + Number(cart[c.id]) * Number(c.price), 0);
  const place = async () => {
    setErr(null); setInfo(null);
    try {
      const r = await request<{ number: string; status: string; submitError: string | null }>('POST', '/api/v1/sales/portal/orders', { externalRef: crypto.randomUUID(), customerPo: po || null, lines: items.map((c) => ({ productId: c.id, qty: cart[c.id]! })) });
      setInfo(r.submitError ? `${r.number}: ${r.submitError}` : `${r.number} · ${t(`sales.status.${r.status}` as never)}`); setCart({}); setPo('');
      void qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('cportal-') });
    } catch (e) { setErr((e as Error).message); }
  };
  const ccols: Column<CatItem>[] = [
    { id: 's', header: 'SKU', value: (r) => r.sku }, { id: 'n', header: t('org.col.name'), value: (r) => r.name },
    { id: 'a', header: t('cportal.availability'), value: (r) => r.availability, render: (r) => <span className="badge">{t(`cportal.av.${r.availability}` as never)}</span> },
    { id: 'p', header: t('proc.unitPrice'), value: (r) => Number(r.price), format: (r) => money(r.price), align: 'right' },
    { id: 'q', header: t('inv.col.qty'), value: (r) => Number(cart[r.id] ?? 0), render: (r) => <input style={{ width: 70 }} value={cart[r.id] ?? ''} placeholder="0" onChange={(e) => setCart({ ...cart, [r.id]: e.target.value.replace(/[^\d.]/g, '') })} /> },
  ];
  const ocols: Column<OrderRow>[] = [
    { id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> },
    { id: 'd', header: t('sales.shipDate'), value: (r) => d10(r.order_date) }, { id: 'po', header: t('sales.customerPo'), value: (r) => r.customer_po ?? '' },
    { id: 'p', header: t('sales.promised'), value: (r) => d10(r.promised_date) }, { id: 's', header: t('home.col.status'), value: (r) => r.status, render: (r) => <span className="badge">{t(`sales.status.${r.status}` as never)}</span> },
    { id: 't', header: t('pos.total'), value: (r) => Number(r.total), format: (r) => `${money(r.total)} ${r.currency}`, align: 'right' },
  ];
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{me.data?.name}</div><h1>{t('nav.cportal')}</h1></div></div>
      {err && <div className="alert alert-error">{err}</div>}{info && <div className="alert">{info}</div>}
      <section className="panel"><div className="panel-head"><h2>{t('cportal.newOrder')}</h2></div>
        <DataTable rows={catalog.data ?? []} columns={ccols} rowKey={(r) => r.id} exportName="catalog" pageSize={10} empty={t('sales.none')} />
        <div className="row" style={{ gap: 12, alignItems: 'end', padding: 16 }}>
          <TextField label={t('sales.customerPo')} value={po} onChange={setPo} />
          <div><span className="muted">{t('pos.total')}</span><div><strong>{money(total.toFixed(2))}</strong></div></div>
          <button className="btn btn-primary" disabled={!items.length} onClick={() => void place()}>{t('cportal.place')}</button>
        </div>
      </section>
      <section className="panel"><div className="panel-head"><h2>{t('cportal.myOrders')}</h2></div><DataTable rows={orders.data ?? []} columns={ocols} rowKey={(r) => r.id} exportName="my-orders" pageSize={10} empty={t('sales.none')} /></section>
      {open && <OrderView id={open} onClose={() => setOpen(null)} onChanged={() => void qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('cportal-') })} />}
    </>
  );
}

function OrderView({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { t } = useI18n(); const o = useGet<OrderDetail>('cportal-order', `/api/v1/sales/portal/orders/${id}`); const [err, setErr] = useState<string | null>(null);
  const d = o.data;
  return (
    <Modal title={d ? `${d.number} · ${t(`sales.status.${d.status}` as never)}` : '…'} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      {d && <>
        <table className="table"><thead><tr><th>{t('inv.col.product')}</th><th style={{ textAlign: 'right' }}>{t('inv.col.qty')}</th><th style={{ textAlign: 'right' }}>{t('sales.delivered')}</th><th style={{ textAlign: 'right' }}>{t('proc.unitPrice')}</th><th style={{ textAlign: 'right' }}>{t('gl.col.amount')}</th></tr></thead>
          <tbody>{d.lines.map((l) => <tr key={l.id}><td>{l.sku && <span className="muted">{l.sku} · </span>}{l.description}</td><td style={{ textAlign: 'right' }}>{qty(l.qty)}</td><td style={{ textAlign: 'right' }}>{qty(l.delivered_qty)}</td><td style={{ textAlign: 'right' }}>{money(l.unit_price)}</td><td style={{ textAlign: 'right' }}>{money(l.amount)}</td></tr>)}</tbody></table>
        {d.deliveries.length > 0 && <p><strong>{t('sales.tab.deliveries')}:</strong> {d.deliveries.map((x) => `${x.number} · ${d10(x.delivery_date)}${x.carrier ? ` · ${x.carrier} ${x.tracking_no ?? ''}` : ''}`).join(' | ')}</p>}
        {d.invoices.length > 0 && <p><strong>{t('cportal.invoices')}:</strong> {d.invoices.map((x) => `${x.number} · ${money(x.total)} · ${t('cportal.due')} ${d10(x.due_date)}`).join(' | ')}</p>}
        <FormActions>
          {['draft', 'rejected'].includes(d.status) && <button className="btn btn-primary" onClick={() => void request('POST', `/api/v1/sales/portal/orders/${id}/submit`, {}).then(() => { onChanged(); void o.refetch(); }).catch((e: Error) => setErr(e.message))}>{t('sales.submit')}</button>}
          {['draft', 'rejected', 'pending_approval', 'approved'].includes(d.status) && d.deliveries.length === 0 && <button className="btn" onClick={() => void request('POST', `/api/v1/sales/portal/orders/${id}/cancel`, {}).then(() => { onChanged(); void o.refetch(); }).catch((e: Error) => setErr(e.message))}>{t('sales.cancel')}</button>}
        </FormActions>
      </>}
    </Modal>
  );
}

/** For sales staff: which user acts for which customer. */
export function PortalUsers() {
  const { t } = useI18n(); const qc = useQueryClient(); const [err, setErr] = useState<string | null>(null); const [f, setF] = useState({ userId: '', customerId: '' });
  const users = useGet<{ user_id: string; email: string; customer_name: string }[]>('sales-portal-users', '/api/v1/sales/portal/users');
  const all = useGet<{ id: string; email: string }[]>('sales-iam-users', '/api/v1/iam/users');
  const parties = useGet<{ id: string; legal_name: string; is_customer: boolean }[]>('sales-parties', '/api/v1/parties');
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); void qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('sales-') }); } catch (e) { setErr((e as Error).message); } };
  const cols: Column<{ user_id: string; email: string; customer_name: string }>[] = [{ id: 'e', header: 'Email', value: (r) => r.email }, { id: 'c', header: t('sales.customer'), value: (r) => r.customer_name },
    { id: 'a', header: '', value: (r) => r.user_id, render: (r) => <button className="btn-link" onClick={() => void run(() => request('DELETE', `/api/v1/sales/portal/users/${r.user_id}`))}>{t('cportal.unlink')}</button> }];
  return (
    <>
      {err && <div className="alert alert-error">{err}</div>}
      <section className="panel"><div className="panel-head"><h2>{t('cportal.users')}</h2></div>
        <DataTable rows={users.data ?? []} columns={cols} rowKey={(r) => r.user_id} exportName="portal-users" pageSize={10} empty={t('sales.none')} />
        <div className="row" style={{ gap: 12, alignItems: 'end', padding: 16 }}>
          <SelectField label="Email" value={f.userId} onChange={(v) => setF({ ...f, userId: v })} options={[{ value: '', label: '—' }, ...(all.data ?? []).map((u) => ({ value: u.id, label: u.email }))]} />
          <SelectField label={t('sales.customer')} value={f.customerId} onChange={(v) => setF({ ...f, customerId: v })} options={[{ value: '', label: '—' }, ...(parties.data ?? []).filter((p) => p.is_customer).map((p) => ({ value: p.id, label: p.legal_name }))]} />
          <button className="btn btn-primary" disabled={!f.userId || !f.customerId} onClick={() => void run(async () => { await request('POST', '/api/v1/sales/portal/users', f); setF({ userId: '', customerId: '' }); })}>{t('cportal.link')}</button>
        </div>
      </section>
    </>
  );
}
