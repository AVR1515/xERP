import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';
import { Modal, d10, money, qty } from './common';
import { Matching } from './Matching';
import { Vendors } from './Vendors';
import { Receiving } from './Receiving';
import { Agreements, Orders, Rfqs } from './Sourcing';

interface Req { id: string; number: string; status: string; requester_email: string | null; department_name: string | null; request_date: string; required_date: string | null; currency: string; justification: string | null; total: string; line_count?: number; version: number; approval_id: string | null }
interface ReqLine { id: string; line_no: number; sku: string | null; description: string; qty: string; uom: string | null; est_unit_price: string; est_amount: string; vendor_name: string | null; product_id: string | null }
interface ReqDetail extends Req { lines: ReqLine[] }
interface Product { id: string; sku: string; name: string; type: string; is_purchasable?: boolean }
const STATUSES = ['draft', 'pending_approval', 'approved', 'rejected', 'cancelled', 'ordered'];

export function Procurement() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'requisitions' | 'rfqs' | 'orders' | 'receipts' | 'matching' | 'vendors' | 'agreements'>('requisitions');
  const tabs = [['requisitions', 'proc.tab.requisitions'], ['rfqs', 'proc.tab.rfqs'], ['orders', 'proc.tab.orders'], ['receipts', 'proc.tab.receipts'], ['matching', 'proc.tab.matching'], ['vendors', 'proc.tab.vendors'], ['agreements', 'proc.tab.agreements']] as const;
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.proc')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, k]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(k)}</button>)}</div>
      {tab === 'requisitions' && <Requisitions />}
      {tab === 'rfqs' && <Rfqs />}
      {tab === 'orders' && <Orders />}
      {tab === 'receipts' && <Receiving />}
      {tab === 'matching' && <Matching />}
      {tab === 'vendors' && <Vendors />}
      {tab === 'agreements' && <Agreements />}
    </>
  );
}

function Requisitions() {
  const { t } = useI18n();
  const { companyId } = useSession();
  const qc = useQueryClient();
  const [status, setStatus] = useState(''); const [mine, setMine] = useState(false);
  const [dlg, setDlg] = useState<{ edit?: ReqDetail } | { view: string } | null>(null);
  const qs = new URLSearchParams(); if (status) qs.set('status', status); if (mine) qs.set('mine', 'true');
  const list = useQuery({ queryKey: ['proc-req', companyId, status, mine], enabled: !!companyId, queryFn: () => request<Req[]>('GET', `/api/v1/proc/requisitions?${qs}`) });
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('proc-') });
  const rows = list.data ?? [];
  const open = rows.filter((r) => r.status === 'pending_approval').length;
  const cols: Column<Req>[] = [
    { id: 'no', header: t('gl.col.number'), value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setDlg({ view: r.id })}>{r.number}</button> },
    { id: 'date', header: t('gl.col.date'), value: (r) => d10(r.request_date) },
    { id: 'by', header: t('proc.requester'), value: (r) => r.requester_email ?? '' },
    { id: 'req', header: t('proc.requiredDate'), value: (r) => d10(r.required_date) },
    { id: 'memo', header: t('proc.justification'), value: (r) => r.justification ?? '' },
    { id: 'status', header: t('home.col.status'), value: (r) => r.status, render: (r) => <span className="badge">{t(`proc.status.${r.status}` as never)}</span> },
    { id: 'total', header: t('proc.estTotal'), value: (r) => Number(r.total), format: (r) => `${money(r.total)} ${r.currency}`, align: 'right' },
  ];
  return (
    <>
      <div className="cards">
        <div className="card"><div className="card-label">{t('proc.card.open')}</div><div className="card-value">{open}</div></div>
        <div className="card"><div className="card-label">{t('proc.card.total')}</div><div className="card-value">{money(rows.filter((r) => r.status === 'approved').reduce((a, r) => a + Number(r.total), 0))}</div></div>
      </div>
      <div className="data-toolbar">
        <select aria-label={t('home.col.status')} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t('proc.allStatuses')}</option>{STATUSES.map((s) => <option key={s} value={s}>{t(`proc.status.${s}` as never)}</option>)}</select>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />{t('proc.mineOnly')}</label>
        <button className="btn btn-primary" onClick={() => setDlg({})}>{t('proc.newRequisition')}</button>
      </div>
      <section className="panel"><div className="panel-head"><h2>{t('proc.tab.requisitions')}</h2></div><DataTable rows={rows} columns={cols} rowKey={(r) => r.id} exportName="requisitions" pageSize={15} empty={t('proc.noRequisitions')} /></section>
      {dlg && 'view' in dlg && <ViewDialog id={dlg.view} onClose={() => setDlg(null)} onEdit={(d) => setDlg({ edit: d })} onChanged={() => void refresh()} />}
      {dlg && !('view' in dlg) && <FormDialog edit={dlg.edit} onClose={() => setDlg(null)} onDone={() => { setDlg(null); void refresh(); }} />}
    </>
  );
}

function ViewDialog({ id, onClose, onEdit, onChanged }: { id: string; onClose: () => void; onEdit: (d: ReqDetail) => void; onChanged: () => void }) {
  const { t } = useI18n();
  const { companyId } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['proc-req-one', companyId, id], enabled: !!companyId, queryFn: () => request<ReqDetail>('GET', `/api/v1/proc/requisitions/${id}`) });
  const [err, setErr] = useState<string | null>(null);
  const act = async (path: string, body?: unknown) => { setErr(null); try { await request('POST', `/api/v1/proc/requisitions/${id}/${path}`, body ?? {}); await qc.invalidateQueries({ queryKey: ['proc-req-one'] }); onChanged(); } catch (e) { setErr((e as Error).message); } };
  const r = q.data;
  const cols: Column<ReqLine>[] = [
    { id: 'n', header: '#', value: (l) => l.line_no },
    { id: 'item', header: t('inv.col.product'), value: (l) => l.description, render: (l) => <>{l.sku && <span className="muted">{l.sku} · </span>}{l.description}</> },
    { id: 'qty', header: t('inv.col.qty'), value: (l) => Number(l.qty), format: (l) => `${qty(l.qty)} ${l.uom ?? ''}`, align: 'right' },
    { id: 'price', header: t('proc.estPrice'), value: (l) => Number(l.est_unit_price), format: (l) => money(l.est_unit_price), align: 'right' },
    { id: 'vendor', header: t('proc.suggestedVendor'), value: (l) => l.vendor_name ?? '' },
    { id: 'amt', header: t('gl.col.amount'), value: (l) => Number(l.est_amount), format: (l) => money(l.est_amount), align: 'right' },
  ];
  return (
    <Modal title={r ? `${t('proc.requisition')} ${r.number}` : t('proc.requisition')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      {r && (
        <>
          <div className="row" style={{ gap: 24, marginBottom: 12 }}>
            <div><span className="muted">{t('home.col.status')}</span><div><span className="badge">{t(`proc.status.${r.status}` as never)}</span></div></div>
            <div><span className="muted">{t('proc.requester')}</span><div>{r.requester_email}</div></div>
            <div><span className="muted">{t('proc.requiredDate')}</span><div>{d10(r.required_date)}</div></div>
            <div><span className="muted">{t('proc.estTotal')}</span><div>{money(r.total)} {r.currency}</div></div>
          </div>
          {r.justification && <p>{r.justification}</p>}
          <DataTable rows={r.lines} columns={cols} rowKey={(l) => l.id} exportName={r.number} pageSize={50} empty="" />
          <FormActions>
            {(r.status === 'draft' || r.status === 'rejected') && <button className="btn" onClick={() => onEdit(r)}>{t('proc.edit')}</button>}
            {(r.status === 'draft' || r.status === 'rejected') && <button className="btn btn-primary" onClick={() => void act('submit')}>{t('proc.submit')}</button>}
            {['draft', 'rejected', 'pending_approval', 'approved'].includes(r.status) && <button className="btn" onClick={() => void act('cancel')}>{t('proc.cancel')}</button>}
          </FormActions>
        </>
      )}
    </Modal>
  );
}

interface FormLine { productId: string; description: string; qty: string; price: string }
function FormDialog({ edit, onClose, onDone }: { edit?: ReqDetail; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const { companyId } = useSession();
  const products = useQuery({ queryKey: ['proc-products', companyId], enabled: !!companyId, queryFn: () => request<Product[]>('GET', '/api/v1/catalog/products') });
  const [f, setF] = useState({ requiredDate: edit?.required_date?.slice(0, 10) ?? '', justification: edit?.justification ?? '' });
  const [lines, setLines] = useState<FormLine[]>(edit ? edit.lines.map((l) => ({ productId: l.product_id ?? '', description: l.product_id ? '' : l.description, qty: String(Number(l.qty)), price: String(Number(l.est_unit_price)) })) : [{ productId: '', description: '', qty: '1', price: '' }]);
  const [err, setErr] = useState<string | null>(null);
  const set = (i: number, p: Partial<FormLine>) => setLines(lines.map((l, k) => (k === i ? { ...l, ...p } : l)));
  const total = lines.reduce((a, l) => a + (Number(l.qty) || 0) * (Number(l.price) || 0), 0);
  const submit = async () => {
    setErr(null);
    const body = { requiredDate: f.requiredDate || null, justification: f.justification || null, lines: lines.map((l) => ({ productId: l.productId || null, description: l.description || undefined, qty: l.qty, estUnitPrice: l.price || '0' })) };
    try { if (edit) await request('PATCH', `/api/v1/proc/requisitions/${edit.id}`, { ...body, version: edit.version }); else await request('POST', '/api/v1/proc/requisitions', body); onDone(); } catch (e) { setErr((e as Error).message); }
  };
  const buyable = (products.data ?? []).filter((p) => p.is_purchasable !== false);
  return (
    <Modal title={edit ? `${t('proc.edit')} ${edit.number}` : t('proc.newRequisition')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="row" style={{ gap: 12 }}>
        <TextField label={t('proc.requiredDate')} type="date" value={f.requiredDate} onChange={(v) => setF({ ...f, requiredDate: v })} />
        <TextField label={t('proc.justification')} value={f.justification} onChange={(v) => setF({ ...f, justification: v })} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) 28px', gap: 8, alignItems: 'end', marginTop: 12 }}>
        {[t('inv.col.product'), t('proc.description'), t('inv.col.qty'), t('proc.estPrice'), ''].map((h, i) => <span key={i} className="muted">{h}</span>)}
        {lines.map((l, i) => (
          <Fragment key={i}>
            <SelectField label="" value={l.productId} onChange={(v) => set(i, { productId: v })} options={[{ value: '', label: '—' }, ...buyable.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))]} />
            <TextField label="" value={l.description} onChange={(v) => set(i, { description: v })} />
            <TextField label="" value={l.qty} onChange={(v) => set(i, { qty: v })} />
            <TextField label="" value={l.price} onChange={(v) => set(i, { price: v })} />
            {lines.length > 1 ? <button className="btn-link" onClick={() => setLines(lines.filter((_, k) => k !== i))} aria-label="remove">✕</button> : <span />}
          </Fragment>))}
      </div>
      <FormActions>
        <button className="btn" onClick={() => setLines([...lines, { productId: '', description: '', qty: '1', price: '' }])}>{t('proc.addLine')}</button>
        <span className="muted" style={{ marginLeft: 'auto' }}>{t('proc.estTotal')}: {money(total)}</span>
        <button className="btn btn-primary" onClick={() => void submit()}>{t('proc.save')}</button>
      </FormActions>
    </Modal>
  );
}
