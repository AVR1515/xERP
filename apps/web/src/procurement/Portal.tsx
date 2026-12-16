import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';
import { Modal, d10, money, qty } from './common';

interface RfqRow { id: string; number: string; title: string; status: string; due_date: string | null; quoted: boolean }
interface RfqDetail extends RfqRow { notes: string | null; lines: { id: string; line_no: number; description: string; sku: string | null; qty: string; uom: string | null }[]; quote: { total: string; lead_time_days: number | null; lines: { rfq_line_id: string; unit_price: string }[] } | null }
interface OrderRow { id: string; number: string; status: string; order_date: string; expected_date: string | null; total: string; currency: string; ack_status: string | null; promised_date: string | null }
interface OrderDetail extends OrderRow { ack_note: string | null; lines: { id: string; line_no: number; description: string; sku: string | null; qty: string; uom: string | null; unit_price: string; amount: string; received_qty: string }[] }
interface Inv { number: string | null; supplier_ref: string; doc_date: string; due_date: string | null; total: string; currency: string; kind: string }
const grid = (cols: string) => ({ display: 'grid', gridTemplateColumns: cols, gap: 8, alignItems: 'end', marginTop: 12 } as const);
const useGet = <T,>(key: string, path: string, enabled = true) => {
  const { companyId } = useSession();
  return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) });
};

/** What a supplier sees after signing in: only its own invitations, orders and invoices. */
export function Portal() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const me = useGet<{ name: string }>('portal-me', '/api/v1/proc/portal/me');
  const rfqs = useGet<RfqRow[]>('portal-rfqs', '/api/v1/proc/portal/rfqs');
  const orders = useGet<OrderRow[]>('portal-orders', '/api/v1/proc/portal/orders');
  const invs = useGet<Inv[]>('portal-invoices', '/api/v1/proc/portal/invoices');
  const [dlg, setDlg] = useState<{ rfq: string } | { order: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('portal-') });
  const rc: Column<RfqRow>[] = [
    { id: 'n', header: t('gl.col.number'), value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setDlg({ rfq: r.id })}>{r.number}</button> },
    { id: 't', header: t('proc.rfqTitle'), value: (r) => r.title }, { id: 'd', header: t('proc.dueDate'), value: (r) => d10(r.due_date) },
    { id: 's', header: t('home.col.status'), value: (r) => r.status, render: (r) => <span className="badge">{r.quoted ? t('proc.quoted') : r.status}</span> },
  ];
  const oc: Column<OrderRow>[] = [
    { id: 'n', header: t('gl.col.number'), value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setDlg({ order: r.id })}>{r.number}</button> },
    { id: 'd', header: t('gl.col.date'), value: (r) => d10(r.order_date) }, { id: 'e', header: t('proc.expectedDate'), value: (r) => d10(r.expected_date) },
    { id: 'a', header: t('proc.acknowledgement'), value: (r) => r.ack_status ?? '', render: (r) => <span className="badge">{r.ack_status ?? t('proc.pendingAck')}</span> },
    { id: 't', header: t('proc.estTotal'), value: (r) => Number(r.total), format: (r) => `${money(r.total)} ${r.currency}`, align: 'right' },
  ];
  const ic: Column<Inv>[] = [
    { id: 'n', header: t('proc.invoiceRef'), value: (r) => r.supplier_ref }, { id: 'no', header: t('gl.col.number'), value: (r) => r.number ?? '' },
    { id: 'd', header: t('gl.col.date'), value: (r) => d10(r.doc_date) }, { id: 'due', header: t('proc.dueDate'), value: (r) => d10(r.due_date) },
    { id: 't', header: t('proc.estTotal'), value: (r) => Number(r.total), format: (r) => `${money(r.total)} ${r.currency}`, align: 'right' },
  ];
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.portal')}</h1><p className="muted">{me.data?.name}</p></div></div>
      <section className="panel"><div className="panel-head"><h2>{t('proc.tab.rfqs')}</h2></div><DataTable rows={rfqs.data ?? []} columns={rc} rowKey={(r) => r.id} exportName="portal-rfqs" pageSize={10} empty={t('proc.noRfqsPortal')} /></section>
      <section className="panel"><div className="panel-head"><h2>{t('proc.tab.orders')}</h2></div><DataTable rows={orders.data ?? []} columns={oc} rowKey={(r) => r.id} exportName="portal-orders" pageSize={10} empty={t('proc.noOrdersPortal')} /></section>
      <section className="panel"><div className="panel-head"><h2>{t('proc.invoicesPortal')}</h2></div><DataTable rows={invs.data ?? []} columns={ic} rowKey={(r) => r.supplier_ref} exportName="portal-invoices" pageSize={10} empty={t('proc.noInvoicesPortal')} /></section>
      {dlg && 'rfq' in dlg && <QuoteDialog id={dlg.rfq} onClose={() => setDlg(null)} onDone={() => { setDlg(null); void refresh(); }} />}
      {dlg && 'order' in dlg && <AckDialog id={dlg.order} onClose={() => setDlg(null)} onDone={() => { setDlg(null); void refresh(); }} />}
    </>
  );
}

function QuoteDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const d = useGet<RfqDetail>('portal-rfq', `/api/v1/proc/portal/rfqs/${id}`);
  const [prices, setPrices] = useState<Record<string, string>>({}); const [lead, setLead] = useState(''); const [err, setErr] = useState<string | null>(null);
  const mine = (lineId: string) => prices[lineId] ?? d.data?.quote?.lines.find((l) => l.rfq_line_id === lineId)?.unit_price?.replace(/\.?0+$/, '') ?? '';
  const open = d.data?.status === 'sent';
  const submit = async () => {
    setErr(null);
    try {
      const lines = (d.data?.lines ?? []).filter((l) => mine(l.id)).map((l) => ({ rfqLineId: l.id, unitPrice: mine(l.id) }));
      await request('POST', `/api/v1/proc/portal/rfqs/${id}/quote`, { lines, ...(lead ? { leadTimeDays: Number(lead) } : {}) }); onDone();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={d.data ? `${d.data.number} · ${d.data.title}` : '…'} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      {d.data && (
        <>
          <div style={grid('minmax(0,3fr) minmax(0,1fr) minmax(0,1.4fr)')}>
            {[t('inv.col.product'), t('proc.quantity'), t('proc.unitPrice')].map((h, i) => <span key={i} className="muted">{h}</span>)}
            {d.data.lines.map((l) => (
              <Fragment key={l.id}>
                <span>{l.sku && <span className="muted">{l.sku} · </span>}{l.description}</span><span>{qty(l.qty)} {l.uom}</span>
                <TextField label="" value={mine(l.id)} onChange={(v) => setPrices({ ...prices, [l.id]: v })} />
              </Fragment>))}
          </div>
          {d.data.quote && <p className="muted">{t('proc.yourQuote')}: {money(d.data.quote.total)}</p>}
          {open && <div className="row" style={{ gap: 12, marginTop: 12 }}><TextField label={t('proc.leadTime')} value={lead} onChange={setLead} /></div>}
          <FormActions>{open ? <button className="btn btn-primary" onClick={() => void submit()}>{t('proc.submitQuote')}</button> : <span className="muted">{t('proc.rfqClosed')}</span>}</FormActions>
        </>
      )}
    </Modal>
  );
}

function AckDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const d = useGet<OrderDetail>('portal-order', `/api/v1/proc/portal/orders/${id}`);
  const [status, setStatus] = useState('accepted'); const [date, setDate] = useState(''); const [note, setNote] = useState(''); const [err, setErr] = useState<string | null>(null);
  const submit = async () => { setErr(null); try { await request('POST', `/api/v1/proc/portal/orders/${id}/acknowledge`, { status, promisedDate: date || null, note: note || null }); onDone(); } catch (e) { setErr((e as Error).message); } };
  const openOrder = d.data && ['approved', 'partially_received'].includes(d.data.status);
  return (
    <Modal title={d.data?.number ?? '…'} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      {d.data && (
        <>
          <div style={grid('minmax(0,3fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr)')}>
            {[t('inv.col.product'), t('proc.quantity'), t('proc.unitPrice'), t('proc.received')].map((h, i) => <span key={i} className="muted">{h}</span>)}
            {d.data.lines.map((l) => <Fragment key={l.id}><span>{l.description}</span><span>{qty(l.qty)} {l.uom}</span><span>{money(l.unit_price)}</span><span>{qty(l.received_qty)}</span></Fragment>)}
          </div>
          {openOrder && (
            <div className="row" style={{ gap: 12, alignItems: 'end', marginTop: 16 }}>
              <SelectField label={t('proc.acknowledgement')} value={status} onChange={setStatus} options={[{ value: 'accepted', label: t('proc.accept') }, { value: 'rejected', label: t('proc.reject') }]} />
              <TextField label={t('proc.promisedDate')} type="date" value={date} onChange={setDate} />
              <TextField label={t('proc.comment')} value={note} onChange={setNote} />
              <button className="btn btn-primary" onClick={() => void submit()}>{t('proc.save')}</button>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
