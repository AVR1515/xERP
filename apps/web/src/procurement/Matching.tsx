import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';
import { Modal, money, qty } from './common';

interface Settings { qtyPct: string; pricePct: string; amount: string }
interface Exc { document_id: string; supplier_ref: string; document_status: string; supplier_name: string; total: string; line_no: number; po_number: string; exceptions: { code: string; message: string }[] }
interface MLine { line_no: number; po_number: string; po_line_no: number; description: string; qty: string; unit_price: string; po_price: string; received_qty: string; line_total: string; variance_amount: string; status: string; exceptions: { code: string; message: string }[]; override_reason: string | null }
interface Match { documentId: string; status: string; lines: MLine[]; totalVariance: string }
interface Invoice { id: string; number: string | null; supplier_ref: string; supplier_id: string; supplier_name?: string; status: string; total: string }
interface InvDetail extends Invoice { lines: { line_no: number; description: string | null; quantity: string; unit_price: string | null; amount: string }[] }
interface PoRow { id: string; number: string; status: string; vendor_id: string; vendor_name: string }
interface PoLine { id: string; line_no: number; description: string; sku: string | null; qty: string; unit_price: string }
const grid = (cols: string) => ({ display: 'grid', gridTemplateColumns: cols, gap: 8, alignItems: 'end', marginTop: 12 } as const);
const useGet = <T,>(key: string, path: string, enabled = true) => {
  const { companyId } = useSession();
  return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) });
};

export function Matching() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const settings = useGet<Settings>('proc-match-settings', '/api/v1/proc/matching/settings');
  const exc = useGet<Exc[]>('proc-match-exc', '/api/v1/proc/matching/exceptions');
  const [dlg, setDlg] = useState<'new' | { view: string } | null>(null);
  const [form, setForm] = useState<Settings | null>(null); const [err, setErr] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('proc-') });
  const cur = form ?? settings.data;
  const save = async () => { setErr(null); try { await request('PUT', '/api/v1/proc/matching/settings', form); setForm(null); void refresh(); } catch (e) { setErr((e as Error).message); } };
  const cols: Column<Exc>[] = [
    { id: 'inv', header: t('proc.invoiceRef'), value: (r) => r.supplier_ref, render: (r) => <button className="btn-link" onClick={() => setDlg({ view: r.document_id })}>{r.supplier_ref}</button> },
    { id: 'vendor', header: t('proc.vendor'), value: (r) => r.supplier_name },
    { id: 'po', header: t('proc.order'), value: (r) => r.po_number },
    { id: 'line', header: t('proc.line'), value: (r) => r.line_no },
    { id: 'why', header: t('proc.exception'), value: (r) => r.exceptions.map((e) => e.message).join('; ') },
    { id: 'status', header: t('home.col.status'), value: (r) => r.document_status, render: (r) => <span className="badge">{r.document_status}</span> },
    { id: 'total', header: t('proc.estTotal'), value: (r) => Number(r.total), format: (r) => money(r.total), align: 'right' },
  ];
  return (
    <>
      <div className="data-toolbar"><button className="btn btn-primary" onClick={() => setDlg('new')}>{t('proc.matchInvoice')}</button></div>
      <section className="panel">
        <div className="panel-head"><h2>{t('proc.tolerances')}</h2></div>
        {err && <div className="alert alert-error">{err}</div>}
        {cur && (
          <div className="row" style={{ gap: 12, alignItems: 'end' }}>
            <TextField label={t('proc.tolQty')} value={cur.qtyPct} onChange={(v) => setForm({ ...cur, qtyPct: v })} />
            <TextField label={t('proc.tolPrice')} value={cur.pricePct} onChange={(v) => setForm({ ...cur, pricePct: v })} />
            <TextField label={t('proc.tolAmount')} value={cur.amount} onChange={(v) => setForm({ ...cur, amount: v })} />
            <button className="btn btn-primary" disabled={!form} onClick={() => void save()}>{t('proc.save')}</button>
          </div>
        )}
        <p className="muted">{t('proc.tolHint')}</p>
      </section>
      <section className="panel"><div className="panel-head"><h2>{t('proc.matchExceptions')}</h2></div><DataTable rows={exc.data ?? []} columns={cols} rowKey={(r) => `${r.document_id}-${r.line_no}`} exportName="match-exceptions" pageSize={15} empty={t('proc.noExceptions')} /></section>
      {dlg === 'new' && <MatchDialog onClose={() => setDlg(null)} onDone={(id) => { void refresh(); setDlg({ view: id }); }} />}
      {dlg && typeof dlg === 'object' && <MatchView id={dlg.view} onClose={() => setDlg(null)} onChanged={() => void refresh()} />}
    </>
  );
}

function MatchDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const { t } = useI18n();
  const invoices = useGet<Invoice[]>('proc-match-invoices', '/api/v1/ap/documents?kind=invoice&status=draft');
  const [inv, setInv] = useState(''); const [po, setPo] = useState(''); const [map, setMap] = useState<Record<number, string>>({}); const [err, setErr] = useState<string | null>(null);
  const detail = useGet<InvDetail>('proc-match-inv', `/api/v1/ap/documents/${inv}`, !!inv);
  const pos = useGet<PoRow[]>('proc-match-pos', '/api/v1/proc/purchase-orders');
  const poDetail = useGet<{ lines: PoLine[] }>('proc-match-po', `/api/v1/proc/purchase-orders/${po}`, !!po);
  const vendorId = detail.data?.supplier_id;
  const eligible = (pos.data ?? []).filter((p) => ['approved', 'partially_received', 'received'].includes(p.status) && (!vendorId || p.vendor_id === vendorId));
  const lines = inv ? detail.data?.lines ?? [] : [];
  const submit = async () => {
    setErr(null);
    try {
      const links = Object.entries(map).filter(([, v]) => v).map(([n, v]) => ({ lineNo: Number(n), poLineId: v }));
      await request('POST', `/api/v1/proc/matching/invoices/${inv}`, { lines: links });
      onDone(inv);
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={t('proc.matchInvoice')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="row" style={{ gap: 12 }}>
        <SelectField label={t('proc.invoiceRef')} value={inv} onChange={(v) => { setInv(v); setPo(''); setMap({}); }} options={[{ value: '', label: '—' }, ...(invoices.data ?? []).map((i) => ({ value: i.id, label: `${i.supplier_ref} · ${money(i.total)}` }))]} />
        <SelectField label={t('proc.order')} value={po} onChange={(v) => { setPo(v); setMap({}); }} options={[{ value: '', label: '—' }, ...eligible.map((p) => ({ value: p.id, label: `${p.number} · ${p.vendor_name}` }))]} />
      </div>
      {inv && po && (
        <div style={grid('minmax(0,3fr) minmax(0,1fr) minmax(0,1fr) minmax(0,3fr)')}>
          {[t('proc.invoiceLine'), t('proc.quantity'), t('proc.unitPrice'), t('proc.orderLine')].map((h, i) => <span key={i} className="muted">{h}</span>)}
          {lines.map((l) => (
            <Fragment key={l.line_no}>
              <span>{l.line_no}. {l.description ?? ''}</span><span>{l.quantity ? qty(l.quantity) : '—'}</span><span>{l.unit_price ? money(l.unit_price) : '—'}</span>
              <SelectField label="" value={map[l.line_no] ?? ''} onChange={(v) => setMap({ ...map, [l.line_no]: v })} options={[{ value: '', label: '—' }, ...(poDetail.data?.lines ?? []).map((p) => ({ value: p.id, label: `${p.line_no}. ${p.sku ? `${p.sku} · ` : ''}${p.description} (${qty(p.qty)} @ ${money(p.unit_price)})` }))]} />
            </Fragment>))}
        </div>
      )}
      <FormActions><button className="btn btn-primary" disabled={!inv || !po || !Object.values(map).some(Boolean)} onClick={() => void submit()}>{t('proc.runMatch')}</button></FormActions>
    </Modal>
  );
}

function MatchView({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { t } = useI18n();
  const m = useGet<Match>('proc-match-view', `/api/v1/proc/matching/invoices/${id}`);
  const [reason, setReason] = useState(''); const [err, setErr] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); onChanged(); await m.refetch(); } catch (e) { setErr((e as Error).message); } };
  const d = m.data;
  return (
    <Modal title={t('proc.matchResult')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      {d && (
        <>
          <p><span className="badge">{t(`proc.match.${d.status}` as never)}</span> <span className="muted">{t('proc.totalVariance')}: {money(d.totalVariance)}</span></p>
          <div style={grid('minmax(0,0.6fr) minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1fr) minmax(0,2fr)')}>
            {[t('proc.line'), t('proc.order'), t('proc.quantity'), t('proc.unitPrice'), t('proc.orderPrice'), t('proc.variance'), t('home.col.status')].map((h, i) => <span key={i} className="muted">{h}</span>)}
            {d.lines.map((l) => (
              <Fragment key={l.line_no}>
                <span>{l.line_no}</span><span>{l.po_number} · {l.description}</span><span>{qty(l.qty)}</span><span>{money(l.unit_price)}</span><span>{money(l.po_price)}</span><span>{money(l.variance_amount)}</span>
                <span><span className="badge">{l.status}</span>{l.exceptions.map((e) => <div key={e.code} className="muted">{e.message}</div>)}{l.override_reason && <div className="muted">{l.override_reason}</div>}</span>
              </Fragment>))}
          </div>
          {d.status === 'exception' && (
            <div className="row" style={{ gap: 12, alignItems: 'end', marginTop: 16 }}>
              <TextField label={t('proc.overrideReason')} value={reason} onChange={setReason} />
              <button className="btn" disabled={reason.trim().length < 3} onClick={() => void act(() => request('POST', `/api/v1/proc/matching/invoices/${id}/override`, { reason }))}>{t('proc.override')}</button>
            </div>
          )}
          <FormActions><button className="btn" onClick={() => void act(() => request('DELETE', `/api/v1/proc/matching/invoices/${id}`))}>{t('proc.unmatch')}</button></FormActions>
        </>
      )}
    </Modal>
  );
}
