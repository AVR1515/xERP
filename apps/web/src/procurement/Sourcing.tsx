import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';
import { Modal, d10, money, qty, useProducts, useVendors } from './common';
import { ReceiveDialog } from './Receiving';

const useList = <T,>(key: string, path: string) => {
  const { companyId } = useSession();
  return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) });
};
const useRefresh = () => { const qc = useQueryClient(); return () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('proc-') }); };
const grid = (cols: string) => ({ display: 'grid', gridTemplateColumns: cols, gap: 8, alignItems: 'end', marginTop: 12 } as const);

// ---------------------------------------------------------------- RFQs
interface Rfq { id: string; number: string; status: string; title: string; rfq_date: string; due_date: string | null; requisition_number: string | null; line_count: number; vendor_count: number; quote_count: number }
interface RfqDetail { id: string; number: string; status: string; title: string; due_date: string | null; lines: { id: string; line_no: number; sku: string | null; description: string; qty: string; uom: string | null }[]; vendors: { vendor_id: string; vendor_name: string; quoted: boolean }[]; quotes: { id: string; vendor_id: string; vendor_name: string; status: string; total: string }[] }
interface Cmp { rfq: RfqDetail; lines: { rfqLineId: string; lowestUnitPrice: string | null; bids: { quoteId: string; vendorId: string; unitPrice: string; amount: string; lowest: boolean }[] }[]; vendors: { quoteId: string; vendorId: string; total: string; coversAll: boolean }[]; cheapestComplete: string | null }
interface ReqRow { id: string; number: string; status: string; justification: string | null }

export function Rfqs() {
  const { t } = useI18n();
  const list = useList<Rfq[]>('proc-rfqs', '/api/v1/proc/rfqs');
  const refresh = useRefresh();
  const [dlg, setDlg] = useState<'new' | { view: string } | null>(null);
  const cols: Column<Rfq>[] = [
    { id: 'no', header: t('gl.col.number'), value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setDlg({ view: r.id })}>{r.number}</button> },
    { id: 'title', header: t('proc.rfqTitle'), value: (r) => r.title },
    { id: 'req', header: t('proc.requisition'), value: (r) => r.requisition_number ?? '' },
    { id: 'due', header: t('proc.dueDate'), value: (r) => d10(r.due_date) },
    { id: 'quotes', header: t('proc.quotes'), value: (r) => r.quote_count, format: (r) => `${r.quote_count} / ${r.vendor_count}`, align: 'right' },
    { id: 'status', header: t('home.col.status'), value: (r) => r.status, render: (r) => <span className="badge">{t(`proc.rfq.${r.status}` as never)}</span> },
  ];
  return (
    <>
      <div className="data-toolbar"><button className="btn btn-primary" onClick={() => setDlg('new')}>{t('proc.newRfq')}</button></div>
      <section className="panel"><div className="panel-head"><h2>{t('proc.tab.rfqs')}</h2></div><DataTable rows={list.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="rfqs" pageSize={15} empty={t('proc.noRfqs')} /></section>
      {dlg === 'new' && <RfqForm onClose={() => setDlg(null)} onDone={(id) => { void refresh(); setDlg({ view: id }); }} />}
      {dlg && typeof dlg === 'object' && <RfqView id={dlg.view} onClose={() => setDlg(null)} onChanged={() => void refresh()} />}
    </>
  );
}

function RfqForm({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const { t } = useI18n();
  const vendors = useVendors(); const products = useProducts();
  const reqs = useList<ReqRow[]>('proc-req-approved', '/api/v1/proc/requisitions?status=approved');
  const [f, setF] = useState({ title: '', dueDate: '', requisitionId: '' });
  const [picked, setPicked] = useState<string[]>([]);
  const [lines, setLines] = useState([{ productId: '', qty: '1' }]);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setErr(null);
    try {
      const body = { title: f.title, dueDate: f.dueDate || null, vendorIds: picked, ...(f.requisitionId ? { requisitionId: f.requisitionId } : { lines: lines.map((l) => ({ productId: l.productId || null, qty: l.qty })) }) };
      const r = await request<{ id: string }>('POST', '/api/v1/proc/rfqs', body); onDone(r.id);
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={t('proc.newRfq')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="row" style={{ gap: 12 }}>
        <TextField label={t('proc.rfqTitle')} value={f.title} onChange={(v) => setF({ ...f, title: v })} />
        <TextField label={t('proc.dueDate')} type="date" value={f.dueDate} onChange={(v) => setF({ ...f, dueDate: v })} />
        <SelectField label={t('proc.fromRequisition')} value={f.requisitionId} onChange={(v) => setF({ ...f, requisitionId: v })} options={[{ value: '', label: '—' }, ...(reqs.data ?? []).map((r) => ({ value: r.id, label: `${r.number}${r.justification ? ` · ${r.justification}` : ''}` }))]} />
      </div>
      {!f.requisitionId && (
        <div style={grid('minmax(0,3fr) minmax(0,1fr) 28px')}>
          <span className="muted">{t('inv.col.product')}</span><span className="muted">{t('inv.col.qty')}</span><span />
          {lines.map((l, i) => (
            <Fragment key={i}>
              <SelectField label="" value={l.productId} onChange={(v) => setLines(lines.map((x, k) => (k === i ? { ...x, productId: v } : x)))} options={[{ value: '', label: '—' }, ...(products.data ?? []).map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))]} />
              <TextField label="" value={l.qty} onChange={(v) => setLines(lines.map((x, k) => (k === i ? { ...x, qty: v } : x)))} />
              {lines.length > 1 ? <button className="btn-link" onClick={() => setLines(lines.filter((_, k) => k !== i))} aria-label="remove">✕</button> : <span />}
            </Fragment>))}
        </div>
      )}
      {!f.requisitionId && <p><button className="btn" onClick={() => setLines([...lines, { productId: '', qty: '1' }])}>{t('proc.addLine')}</button></p>}
      <h3 style={{ marginTop: 16 }}>{t('proc.invitedVendors')}</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0,1fr))', gap: 6 }}>
        {vendors.data.map((v) => <label key={v.id} className="row" style={{ gap: 6 }}><input type="checkbox" checked={picked.includes(v.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, v.id] : picked.filter((x) => x !== v.id))} />{v.legal_name}</label>)}
      </div>
      <FormActions><button className="btn btn-primary" onClick={() => void submit()}>{t('proc.save')}</button></FormActions>
    </Modal>
  );
}

function RfqView({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { t } = useI18n();
  const { companyId } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['proc-rfq-cmp', companyId, id], enabled: !!companyId, queryFn: () => request<Cmp>('GET', `/api/v1/proc/rfqs/${id}/comparison`) });
  const [err, setErr] = useState<string | null>(null); const [quoting, setQuoting] = useState(false);
  const [win, setWin] = useState<Record<string, string>>({});
  const [created, setCreated] = useState<string[] | null>(null);
  const reload = async () => { await qc.invalidateQueries({ queryKey: ['proc-rfq-cmp'] }); onChanged(); };
  const act = async (path: string, body?: unknown) => { setErr(null); try { await request('POST', `/api/v1/proc/rfqs/${id}/${path}`, body ?? {}); await reload(); } catch (e) { setErr((e as Error).message); } };
  const award = async () => {
    setErr(null);
    try { const r = await request<{ orders: { number: string }[] }>('POST', `/api/v1/proc/rfqs/${id}/award`, { awards: Object.entries(win).map(([rfqLineId, quoteId]) => ({ rfqLineId, quoteId })) }); setCreated(r.orders.map((o) => o.number)); await reload(); } catch (e) { setErr((e as Error).message); }
  };
  const c = q.data; const r = c?.rfq;
  const sent = r?.status === 'sent';
  return (
    <Modal title={r ? `${t('proc.rfq')} ${r.number} · ${r.title}` : t('proc.rfq')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      {created && <div className="alert">{t('proc.ordersCreated')}: {created.join(', ')}</div>}
      {r && c && (
        <>
          <div className="row" style={{ gap: 24, marginBottom: 12 }}>
            <div><span className="muted">{t('home.col.status')}</span><div><span className="badge">{t(`proc.rfq.${r.status}` as never)}</span></div></div>
            <div><span className="muted">{t('proc.dueDate')}</span><div>{d10(r.due_date)}</div></div>
            <div><span className="muted">{t('proc.invitedVendors')}</span><div>{r.vendors.map((v) => v.vendor_name + (v.quoted ? ' ✓' : '')).join(', ')}</div></div>
          </div>
          <h3>{t('proc.comparison')}</h3>
          <div style={{ overflowX: 'auto' }}>
            <table className="table" style={{ width: '100%' }}>
              <thead><tr><th>{t('inv.col.product')}</th><th style={{ textAlign: 'right' }}>{t('inv.col.qty')}</th>{r.quotes.map((qq) => <th key={qq.id} style={{ textAlign: 'right' }}>{qq.vendor_name}{c.cheapestComplete === qq.id && <span className="badge" style={{ marginLeft: 6 }}>{t('proc.cheapest')}</span>}</th>)}</tr></thead>
              <tbody>
                {r.lines.map((l) => {
                  const row = c.lines.find((x) => x.rfqLineId === l.id);
                  return (
                    <tr key={l.id}>
                      <td>{l.sku && <span className="muted">{l.sku} · </span>}{l.description}</td><td style={{ textAlign: 'right' }}>{qty(l.qty)} {l.uom}</td>
                      {r.quotes.map((qq) => {
                        const b = row?.bids.find((x) => x.quoteId === qq.id);
                        return <td key={qq.id} style={{ textAlign: 'right', fontWeight: b?.lowest ? 700 : 400, background: b?.lowest ? 'rgba(31,78,140,0.08)' : undefined }}>
                          {b ? <>{sent && <input type="radio" name={`w-${l.id}`} aria-label={`${qq.vendor_name} ${l.description}`} checked={win[l.id] === qq.id} onChange={() => setWin({ ...win, [l.id]: qq.id })} style={{ marginRight: 6 }} />}{money(b.unitPrice)} <span className="muted">({money(b.amount)})</span></> : '—'}
                        </td>;
                      })}
                    </tr>
                  );
                })}
                <tr><td colSpan={2}><strong>{t('proc.total')}</strong></td>{r.quotes.map((qq) => <td key={qq.id} style={{ textAlign: 'right' }}><strong>{money(c.vendors.find((v) => v.quoteId === qq.id)?.total ?? 0)}</strong>{!c.vendors.find((v) => v.quoteId === qq.id)?.coversAll && <div className="muted">{t('proc.partialBid')}</div>}</td>)}</tr>
              </tbody>
            </table>
          </div>
          {!r.quotes.length && <p className="muted">{t('proc.noQuotes')}</p>}
          <FormActions>
            {r.status === 'draft' && <button className="btn btn-primary" onClick={() => void act('send')}>{t('proc.sendRfq')}</button>}
            {sent && <button className="btn" onClick={() => setQuoting(true)}>{t('proc.recordQuote')}</button>}
            {sent && <button className="btn btn-primary" disabled={!Object.keys(win).length} onClick={() => void award()}>{t('proc.award')}</button>}
            {sent && <button className="btn" onClick={() => void act('close')}>{t('proc.closeRfq')}</button>}
            {['draft', 'sent'].includes(r.status) && <button className="btn" onClick={() => void act('cancel')}>{t('proc.cancel')}</button>}
          </FormActions>
          {quoting && <QuoteDialog rfq={r} onClose={() => setQuoting(false)} onDone={() => { setQuoting(false); void reload(); }} />}
        </>
      )}
    </Modal>
  );
}

function QuoteDialog({ rfq, onClose, onDone }: { rfq: RfqDetail; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [vendorId, setVendorId] = useState(rfq.vendors[0]?.vendor_id ?? '');
  const [prices, setPrices] = useState<Record<string, string>>({}); const [lead, setLead] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    setErr(null);
    try { await request('POST', `/api/v1/proc/rfqs/${rfq.id}/quotes`, { vendorId, leadTimeDays: lead ? Number(lead) : null, lines: Object.entries(prices).filter(([, p]) => p !== '').map(([rfqLineId, unitPrice]) => ({ rfqLineId, unitPrice })) }); onDone(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={t('proc.recordQuote')} onClose={onClose}>
      {err && <div className="alert alert-error">{err}</div>}
      <SelectField label={t('proc.vendor')} value={vendorId} onChange={setVendorId} options={rfq.vendors.map((v) => ({ value: v.vendor_id, label: v.vendor_name }))} />
      <TextField label={t('proc.leadTime')} value={lead} onChange={setLead} />
      <div style={grid('minmax(0,2fr) minmax(0,1fr)')}>
        {rfq.lines.map((l) => (<Fragment key={l.id}><span>{l.description} <span className="muted">× {qty(l.qty)}</span></span><TextField label="" value={prices[l.id] ?? ''} onChange={(v) => setPrices({ ...prices, [l.id]: v })} /></Fragment>))}
      </div>
      <FormActions><button className="btn btn-primary" onClick={() => void submit()}>{t('proc.save')}</button></FormActions>
    </Modal>
  );
}

// ---------------------------------------------------------------- Purchase orders
interface Po { id: string; number: string; status: string; vendor_name: string; order_date: string; expected_date: string | null; currency: string; total: string; agreement_number: string | null; version: number }
interface PoLine { id: string; line_no: number; sku: string | null; description: string; qty: string; uom: string | null; unit_price: string; amount: string; received_qty: string }
interface PoDetail extends Po { lines: PoLine[]; notes: string | null }
interface OpenLine { po_id: string; number: string; vendor_name: string; sku: string | null; description: string; qty: string; received_qty: string; outstanding_qty: string; outstanding_amount: string; due_date: string | null }
interface AgrRow { id: string; number: string; status: string; effective_status: string; vendor_id: string; vendor_name: string; start_date: string; end_date: string; total_limit: string | null; released_amount: string }

export function Orders() {
  const { t } = useI18n();
  const [view, setView] = useState<'all' | 'open'>('all');
  const [status, setStatus] = useState('');
  const list = useList<Po[]>('proc-po', `/api/v1/proc/purchase-orders${status ? `?status=${status}` : ''}`);
  const open = useList<OpenLine[]>('proc-po-open', '/api/v1/proc/purchase-orders/open');
  const refresh = useRefresh();
  const [dlg, setDlg] = useState<'new' | { view: string } | null>(null);
  const cols: Column<Po>[] = [
    { id: 'no', header: t('gl.col.number'), value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setDlg({ view: r.id })}>{r.number}</button> },
    { id: 'date', header: t('gl.col.date'), value: (r) => d10(r.order_date) },
    { id: 'vendor', header: t('proc.vendor'), value: (r) => r.vendor_name },
    { id: 'agr', header: t('proc.agreement'), value: (r) => r.agreement_number ?? '' },
    { id: 'exp', header: t('proc.expected'), value: (r) => d10(r.expected_date) },
    { id: 'status', header: t('home.col.status'), value: (r) => r.status, render: (r) => <span className="badge">{t(`proc.po.${r.status}` as never)}</span> },
    { id: 'total', header: t('gl.col.amount'), value: (r) => Number(r.total), format: (r) => `${money(r.total)} ${r.currency}`, align: 'right' },
  ];
  const ocols: Column<OpenLine>[] = [
    { id: 'no', header: t('gl.col.number'), value: (r) => r.number }, { id: 'vendor', header: t('proc.vendor'), value: (r) => r.vendor_name },
    { id: 'item', header: t('inv.col.product'), value: (r) => r.description, render: (r) => <>{r.sku && <span className="muted">{r.sku} · </span>}{r.description}</> },
    { id: 'due', header: t('proc.expected'), value: (r) => d10(r.due_date) },
    { id: 'qty', header: t('inv.col.qty'), value: (r) => Number(r.qty), format: (r) => qty(r.qty), align: 'right' },
    { id: 'rec', header: t('proc.received'), value: (r) => Number(r.received_qty), format: (r) => qty(r.received_qty), align: 'right' },
    { id: 'out', header: t('proc.outstanding'), value: (r) => Number(r.outstanding_qty), format: (r) => qty(r.outstanding_qty), align: 'right' },
    { id: 'amt', header: t('proc.outstandingAmount'), value: (r) => Number(r.outstanding_amount), format: (r) => money(r.outstanding_amount), align: 'right' },
  ];
  return (
    <>
      <div className="cards">
        <div className="card"><div className="card-label">{t('proc.card.openLines')}</div><div className="card-value">{(open.data ?? []).length}</div></div>
        <div className="card"><div className="card-label">{t('proc.card.openValue')}</div><div className="card-value">{money((open.data ?? []).reduce((a, l) => a + Number(l.outstanding_amount), 0))}</div></div>
      </div>
      <div className="data-toolbar">
        <select aria-label={t('proc.view')} value={view} onChange={(e) => setView(e.target.value as 'all' | 'open')}><option value="all">{t('proc.tab.orders')}</option><option value="open">{t('proc.openOrders')}</option></select>
        {view === 'all' && <select aria-label={t('home.col.status')} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t('proc.allStatuses')}</option>{['draft', 'pending_approval', 'approved', 'rejected', 'partially_received', 'received', 'closed', 'cancelled'].map((s) => <option key={s} value={s}>{t(`proc.po.${s}` as never)}</option>)}</select>}
        <button className="btn btn-primary" onClick={() => setDlg('new')}>{t('proc.newOrder')}</button>
      </div>
      <section className="panel"><div className="panel-head"><h2>{view === 'all' ? t('proc.tab.orders') : t('proc.openOrders')}</h2></div>
        {view === 'all' ? <DataTable rows={list.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="purchase-orders" pageSize={15} empty={t('proc.noOrders')} /> : <DataTable rows={open.data ?? []} columns={ocols} rowKey={(r) => `${r.po_id}-${r.description}-${r.qty}`} exportName="open-orders" pageSize={15} empty={t('proc.noOpen')} />}
      </section>
      {dlg === 'new' && <OrderForm onClose={() => setDlg(null)} onDone={(id) => { void refresh(); setDlg({ view: id }); }} />}
      {dlg && typeof dlg === 'object' && <OrderView id={dlg.view} onClose={() => setDlg(null)} onChanged={() => void refresh()} />}
    </>
  );
}

function OrderForm({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const { t } = useI18n();
  const vendors = useVendors(); const products = useProducts();
  const agrs = useList<AgrRow[]>('proc-agr-active', '/api/v1/proc/agreements?status=active');
  const [f, setF] = useState({ vendorId: '', agreementId: '', expectedDate: '', notes: '' });
  const [lines, setLines] = useState([{ productId: '', description: '', qty: '1', price: '' }]);
  const [err, setErr] = useState<string | null>(null);
  const set = (i: number, p: Partial<(typeof lines)[number]>) => setLines(lines.map((l, k) => (k === i ? { ...l, ...p } : l)));
  const usable = (agrs.data ?? []).filter((a) => a.vendor_id === f.vendorId && a.effective_status === 'active');
  const total = lines.reduce((a, l) => a + (Number(l.qty) || 0) * (Number(l.price) || 0), 0);
  const submit = async () => {
    setErr(null);
    try {
      const r = await request<{ id: string }>('POST', '/api/v1/proc/purchase-orders', { vendorId: f.vendorId, agreementId: f.agreementId || null, expectedDate: f.expectedDate || null, notes: f.notes || null, lines: lines.map((l) => ({ productId: l.productId || null, description: l.description || undefined, qty: l.qty, ...(l.price ? { unitPrice: l.price } : {}) })) });
      onDone(r.id);
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={t('proc.newOrder')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="row" style={{ gap: 12 }}>
        <SelectField label={t('proc.vendor')} value={f.vendorId} onChange={(v) => setF({ ...f, vendorId: v, agreementId: '' })} options={[{ value: '', label: '—' }, ...vendors.data.map((v) => ({ value: v.id, label: v.legal_name }))]} />
        <SelectField label={t('proc.agreement')} value={f.agreementId} onChange={(v) => setF({ ...f, agreementId: v })} options={[{ value: '', label: '—' }, ...usable.map((a) => ({ value: a.id, label: a.number }))]} />
        <TextField label={t('proc.expected')} type="date" value={f.expectedDate} onChange={(v) => setF({ ...f, expectedDate: v })} />
      </div>
      <TextField label={t('proc.notes')} value={f.notes} onChange={(v) => setF({ ...f, notes: v })} />
      <div style={grid('minmax(0,2fr) minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) 28px')}>
        {[t('inv.col.product'), t('proc.description'), t('inv.col.qty'), t('proc.unitPrice'), ''].map((h, i) => <span key={i} className="muted">{h}</span>)}
        {lines.map((l, i) => (
          <Fragment key={i}>
            <SelectField label="" value={l.productId} onChange={(v) => set(i, { productId: v })} options={[{ value: '', label: '—' }, ...(products.data ?? []).map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))]} />
            <TextField label="" value={l.description} onChange={(v) => set(i, { description: v })} />
            <TextField label="" value={l.qty} onChange={(v) => set(i, { qty: v })} />
            <TextField label="" value={l.price} onChange={(v) => set(i, { price: v })} />
            {lines.length > 1 ? <button className="btn-link" onClick={() => setLines(lines.filter((_, k) => k !== i))} aria-label="remove">✕</button> : <span />}
          </Fragment>))}
      </div>
      <FormActions>
        <button className="btn" onClick={() => setLines([...lines, { productId: '', description: '', qty: '1', price: '' }])}>{t('proc.addLine')}</button>
        <span className="muted" style={{ marginLeft: 'auto' }}>{t('proc.total')}: {money(total)}</span>
        <button className="btn btn-primary" onClick={() => void submit()}>{t('proc.save')}</button>
      </FormActions>
    </Modal>
  );
}

function OrderView({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { t } = useI18n();
  const { companyId } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['proc-po-one', companyId, id], enabled: !!companyId, queryFn: () => request<PoDetail>('GET', `/api/v1/proc/purchase-orders/${id}`) });
  const [err, setErr] = useState<string | null>(null); const [receiving, setReceiving] = useState(false);
  const act = async (path: string) => { setErr(null); try { await request('POST', `/api/v1/proc/purchase-orders/${id}/${path}`, {}); await qc.invalidateQueries({ queryKey: ['proc-po-one'] }); onChanged(); } catch (e) { setErr((e as Error).message); } };
  const o = q.data;
  const cols: Column<PoLine>[] = [
    { id: 'n', header: '#', value: (l) => l.line_no },
    { id: 'item', header: t('inv.col.product'), value: (l) => l.description, render: (l) => <>{l.sku && <span className="muted">{l.sku} · </span>}{l.description}</> },
    { id: 'qty', header: t('inv.col.qty'), value: (l) => Number(l.qty), format: (l) => `${qty(l.qty)} ${l.uom ?? ''}`, align: 'right' },
    { id: 'rec', header: t('proc.received'), value: (l) => Number(l.received_qty), format: (l) => qty(l.received_qty), align: 'right' },
    { id: 'price', header: t('proc.unitPrice'), value: (l) => Number(l.unit_price), format: (l) => money(l.unit_price), align: 'right' },
    { id: 'amt', header: t('gl.col.amount'), value: (l) => Number(l.amount), format: (l) => money(l.amount), align: 'right' },
  ];
  return (
    <Modal title={o ? `${t('proc.order')} ${o.number}` : t('proc.order')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      {o && (
        <>
          <div className="row" style={{ gap: 24, marginBottom: 12 }}>
            <div><span className="muted">{t('home.col.status')}</span><div><span className="badge">{t(`proc.po.${o.status}` as never)}</span></div></div>
            <div><span className="muted">{t('proc.vendor')}</span><div>{o.vendor_name}</div></div>
            <div><span className="muted">{t('proc.expected')}</span><div>{d10(o.expected_date)}</div></div>
            {o.agreement_number && <div><span className="muted">{t('proc.agreement')}</span><div>{o.agreement_number}</div></div>}
            <div><span className="muted">{t('gl.col.amount')}</span><div>{money(o.total)} {o.currency}</div></div>
          </div>
          <DataTable rows={o.lines} columns={cols} rowKey={(l) => l.id} exportName={o.number} pageSize={50} empty="" />
          <FormActions>
            {['draft', 'rejected'].includes(o.status) && <button className="btn btn-primary" onClick={() => void act('submit')}>{t('proc.submit')}</button>}
            {['approved', 'partially_received'].includes(o.status) && <button className="btn btn-primary" onClick={() => setReceiving(true)}>{t('proc.receiveGoods')}</button>}
            {['approved', 'partially_received', 'received'].includes(o.status) && <button className="btn" onClick={() => void act('close')}>{t('proc.closeOrder')}</button>}
            {['draft', 'rejected', 'pending_approval', 'approved'].includes(o.status) && <button className="btn" onClick={() => void act('cancel')}>{t('proc.cancel')}</button>}
          </FormActions>
          {receiving && <ReceiveDialog poId={id} onClose={() => setReceiving(false)} onDone={() => { setReceiving(false); void qc.invalidateQueries({ queryKey: ['proc-po-one'] }); onChanged(); }} />}
        </>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- Blanket agreements
interface AgrDetail extends AgrRow { lines: { id: string; line_no: number; sku: string; product_name: string; unit_price: string; max_qty: string | null; released_qty: string; remaining_qty: string | null }[]; releases: { id: string; number: string; status: string; order_date: string; total: string }[]; remaining_amount: string | null; notes: string | null }

export function Agreements() {
  const { t } = useI18n();
  const list = useList<AgrRow[]>('proc-agr', '/api/v1/proc/agreements');
  const refresh = useRefresh();
  const [dlg, setDlg] = useState<'new' | { view: string } | null>(null);
  const cols: Column<AgrRow>[] = [
    { id: 'no', header: t('gl.col.number'), value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setDlg({ view: r.id })}>{r.number}</button> },
    { id: 'vendor', header: t('proc.vendor'), value: (r) => r.vendor_name },
    { id: 'period', header: t('proc.period'), value: (r) => d10(r.start_date), format: (r) => `${d10(r.start_date)} → ${d10(r.end_date)}` },
    { id: 'status', header: t('home.col.status'), value: (r) => r.effective_status, render: (r) => <span className="badge">{t(`proc.agr.${r.effective_status}` as never)}</span> },
    { id: 'used', header: t('proc.released'), value: (r) => Number(r.released_amount), format: (r) => `${money(r.released_amount)}${r.total_limit ? ` / ${money(r.total_limit)}` : ''}`, align: 'right' },
  ];
  return (
    <>
      <div className="data-toolbar"><button className="btn btn-primary" onClick={() => setDlg('new')}>{t('proc.newAgreement')}</button></div>
      <section className="panel"><div className="panel-head"><h2>{t('proc.tab.agreements')}</h2></div><DataTable rows={list.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="agreements" pageSize={15} empty={t('proc.noAgreements')} /></section>
      {dlg === 'new' && <AgreementForm onClose={() => setDlg(null)} onDone={(id) => { void refresh(); setDlg({ view: id }); }} />}
      {dlg && typeof dlg === 'object' && <AgreementView id={dlg.view} onClose={() => setDlg(null)} onChanged={() => void refresh()} />}
    </>
  );
}

function AgreementForm({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const { t } = useI18n();
  const vendors = useVendors(); const products = useProducts();
  const [f, setF] = useState({ vendorId: '', startDate: '', endDate: '', totalLimit: '' });
  const [lines, setLines] = useState([{ productId: '', price: '', maxQty: '' }]);
  const [err, setErr] = useState<string | null>(null);
  const set = (i: number, p: Partial<(typeof lines)[number]>) => setLines(lines.map((l, k) => (k === i ? { ...l, ...p } : l)));
  const submit = async () => {
    setErr(null);
    try { const r = await request<{ id: string }>('POST', '/api/v1/proc/agreements', { vendorId: f.vendorId, startDate: f.startDate, endDate: f.endDate, totalLimit: f.totalLimit || null, lines: lines.map((l) => ({ productId: l.productId, unitPrice: l.price, maxQty: l.maxQty || null })) }); onDone(r.id); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={t('proc.newAgreement')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="row" style={{ gap: 12 }}>
        <SelectField label={t('proc.vendor')} value={f.vendorId} onChange={(v) => setF({ ...f, vendorId: v })} options={[{ value: '', label: '—' }, ...vendors.data.map((v) => ({ value: v.id, label: v.legal_name }))]} />
        <TextField label={t('proc.startDate')} type="date" value={f.startDate} onChange={(v) => setF({ ...f, startDate: v })} />
        <TextField label={t('proc.endDate')} type="date" value={f.endDate} onChange={(v) => setF({ ...f, endDate: v })} />
        <TextField label={t('proc.limit')} value={f.totalLimit} onChange={(v) => setF({ ...f, totalLimit: v })} />
      </div>
      <div style={grid('minmax(0,3fr) minmax(0,1fr) minmax(0,1fr) 28px')}>
        {[t('inv.col.product'), t('proc.agreedPrice'), t('proc.maxQty'), ''].map((h, i) => <span key={i} className="muted">{h}</span>)}
        {lines.map((l, i) => (
          <Fragment key={i}>
            <SelectField label="" value={l.productId} onChange={(v) => set(i, { productId: v })} options={[{ value: '', label: '—' }, ...(products.data ?? []).map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))]} />
            <TextField label="" value={l.price} onChange={(v) => set(i, { price: v })} />
            <TextField label="" value={l.maxQty} onChange={(v) => set(i, { maxQty: v })} />
            {lines.length > 1 ? <button className="btn-link" onClick={() => setLines(lines.filter((_, k) => k !== i))} aria-label="remove">✕</button> : <span />}
          </Fragment>))}
      </div>
      <FormActions><button className="btn" onClick={() => setLines([...lines, { productId: '', price: '', maxQty: '' }])}>{t('proc.addLine')}</button><button className="btn btn-primary" onClick={() => void submit()}>{t('proc.save')}</button></FormActions>
    </Modal>
  );
}

function AgreementView({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { t } = useI18n();
  const { companyId } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['proc-agr-one', companyId, id], enabled: !!companyId, queryFn: () => request<AgrDetail>('GET', `/api/v1/proc/agreements/${id}`) });
  const [err, setErr] = useState<string | null>(null);
  const act = async (path: string) => { setErr(null); try { await request('POST', `/api/v1/proc/agreements/${id}/${path}`, {}); await qc.invalidateQueries({ queryKey: ['proc-agr-one'] }); onChanged(); } catch (e) { setErr((e as Error).message); } };
  const a = q.data;
  const cols: Column<AgrDetail['lines'][number]>[] = [
    { id: 'item', header: t('inv.col.product'), value: (l) => l.sku, render: (l) => <><span className="muted">{l.sku} · </span>{l.product_name}</> },
    { id: 'price', header: t('proc.agreedPrice'), value: (l) => Number(l.unit_price), format: (l) => money(l.unit_price), align: 'right' },
    { id: 'max', header: t('proc.maxQty'), value: (l) => Number(l.max_qty ?? 0), format: (l) => (l.max_qty ? qty(l.max_qty) : '∞'), align: 'right' },
    { id: 'rel', header: t('proc.released'), value: (l) => Number(l.released_qty), format: (l) => qty(l.released_qty), align: 'right' },
    { id: 'rem', header: t('proc.remaining'), value: (l) => Number(l.remaining_qty ?? 0), format: (l) => (l.remaining_qty === null ? '∞' : qty(l.remaining_qty)), align: 'right' },
  ];
  return (
    <Modal title={a ? `${t('proc.agreement')} ${a.number}` : t('proc.agreement')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      {a && (
        <>
          <div className="row" style={{ gap: 24, marginBottom: 12 }}>
            <div><span className="muted">{t('home.col.status')}</span><div><span className="badge">{t(`proc.agr.${a.effective_status}` as never)}</span></div></div>
            <div><span className="muted">{t('proc.vendor')}</span><div>{a.vendor_name}</div></div>
            <div><span className="muted">{t('proc.period')}</span><div>{d10(a.start_date)} → {d10(a.end_date)}</div></div>
            <div><span className="muted">{t('proc.released')}</span><div>{money(a.released_amount)}{a.total_limit ? ` / ${money(a.total_limit)}` : ''}</div></div>
          </div>
          <DataTable rows={a.lines} columns={cols} rowKey={(l) => l.id} exportName={a.number} pageSize={50} empty="" />
          <h3 style={{ marginTop: 12 }}>{t('proc.releases')}</h3>
          {a.releases.length ? <p>{a.releases.map((r) => `${r.number} (${money(r.total)})`).join(' · ')}</p> : <p className="muted">{t('proc.noReleases')}</p>}
          <FormActions>
            {a.status === 'draft' && <button className="btn btn-primary" onClick={() => void act('activate')}>{t('proc.activate')}</button>}
            {a.status === 'active' && <button className="btn" onClick={() => void act('close')}>{t('proc.closeAgreement')}</button>}
          </FormActions>
        </>
      )}
    </Modal>
  );
}
