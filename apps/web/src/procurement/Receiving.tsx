import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';
import { Modal, d10, money, qty } from './common';

interface Receipt { id: string; number: string; receipt_date: string; reference: string | null; po_number: string; vendor_name: string; line_count: number; returned_qty: string }
interface ReceiptLine { id: string; line_no: number; sku: string | null; description: string; qty: string; uom: string | null; unit_cost: string; location_code: string | null; lot_no: string | null; serials: string[] | null; returned_qty: string }
interface ReceiptDetail extends Receipt { lines: ReceiptLine[]; returns: { id: string; number: string; reason: string }[] }
interface Ret { id: string; number: string; return_date: string; reason: string; receipt_number: string; po_number: string; vendor_name: string }
interface PoRow { id: string; number: string; status: string; vendor_name: string }
interface PoLine { id: string; description: string; sku: string | null; qty: string; received_qty: string; outstanding_qty: string; uom: string | null; unit_price: string }
interface PoDetail extends PoRow { lines: PoLine[] }
const grid = (cols: string) => ({ display: 'grid', gridTemplateColumns: cols, gap: 8, alignItems: 'end', marginTop: 12 } as const);
const useList = <T,>(key: string, path: string) => {
  const { companyId } = useSession();
  return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) });
};
const useRefresh = () => { const qc = useQueryClient(); return () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('proc-') }); };

export function Receiving() {
  const { t } = useI18n();
  const receipts = useList<Receipt[]>('proc-receipts', '/api/v1/proc/receipts');
  const returns = useList<Ret[]>('proc-returns', '/api/v1/proc/returns');
  const refresh = useRefresh();
  const [dlg, setDlg] = useState<'new' | { view: string } | null>(null);
  const cols: Column<Receipt>[] = [
    { id: 'no', header: t('gl.col.number'), value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setDlg({ view: r.id })}>{r.number}</button> },
    { id: 'date', header: t('gl.col.date'), value: (r) => d10(r.receipt_date) },
    { id: 'po', header: t('proc.order'), value: (r) => r.po_number },
    { id: 'vendor', header: t('proc.vendor'), value: (r) => r.vendor_name },
    { id: 'ref', header: t('proc.reference'), value: (r) => r.reference ?? '' },
    { id: 'ret', header: t('proc.returned'), value: (r) => Number(r.returned_qty), format: (r) => (Number(r.returned_qty) ? qty(r.returned_qty) : '—'), align: 'right' },
  ];
  const rcols: Column<Ret>[] = [
    { id: 'no', header: t('gl.col.number'), value: (r) => r.number }, { id: 'date', header: t('gl.col.date'), value: (r) => d10(r.return_date) },
    { id: 'rc', header: t('proc.receipt'), value: (r) => r.receipt_number }, { id: 'vendor', header: t('proc.vendor'), value: (r) => r.vendor_name }, { id: 'reason', header: t('proc.reason'), value: (r) => r.reason },
  ];
  return (
    <>
      <div className="data-toolbar"><button className="btn btn-primary" onClick={() => setDlg('new')}>{t('proc.newReceipt')}</button></div>
      <section className="panel"><div className="panel-head"><h2>{t('proc.tab.receipts')}</h2></div><DataTable rows={receipts.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="receipts" pageSize={15} empty={t('proc.noReceipts')} /></section>
      <section className="panel"><div className="panel-head"><h2>{t('proc.returnsToVendor')}</h2></div><DataTable rows={returns.data ?? []} columns={rcols} rowKey={(r) => r.id} exportName="vendor-returns" pageSize={10} empty={t('proc.noReturns')} /></section>
      {dlg === 'new' && <ReceiveDialog onClose={() => setDlg(null)} onDone={(id) => { void refresh(); setDlg({ view: id }); }} />}
      {dlg && typeof dlg === 'object' && <ReceiptView id={dlg.view} onClose={() => setDlg(null)} onChanged={() => void refresh()} />}
    </>
  );
}

export function ReceiveDialog({ poId, onClose, onDone }: { poId?: string; onClose: () => void; onDone: (receiptId: string) => void }) {
  const { t } = useI18n();
  const pos = useList<PoRow[]>('proc-po-receivable', '/api/v1/proc/purchase-orders');
  const [sel, setSel] = useState(poId ?? '');
  const po = useList<PoDetail>('proc-po-detail', `/api/v1/proc/purchase-orders/${sel || '00000000-0000-4000-8000-000000000000'}`);
  const [rows, setRows] = useState<Record<string, { qty: string; lot: string; serials: string }>>({});
  const [reference, setReference] = useState(''); const [err, setErr] = useState<string | null>(null);
  const open = (po.data && sel ? po.data.lines : []).filter((l) => Number(l.outstanding_qty) > 0);
  const get = (l: PoLine) => rows[l.id] ?? { qty: String(Number(l.outstanding_qty)), lot: '', serials: '' };
  const set = (l: PoLine, p: Partial<{ qty: string; lot: string; serials: string }>) => setRows({ ...rows, [l.id]: { ...get(l), ...p } });
  const submit = async () => {
    setErr(null);
    try {
      const lines = open.map((l) => ({ l, r: get(l) })).filter((x) => Number(x.r.qty) > 0).map(({ l, r }) => ({ poLineId: l.id, qty: r.qty, ...(r.lot ? { lotNo: r.lot } : {}), ...(r.serials ? { serials: r.serials.split(',').map((s) => s.trim()).filter(Boolean) } : {}) }));
      const res = await request<{ id: string }>('POST', '/api/v1/proc/receipts', { poId: sel, reference: reference || null, lines });
      onDone(res.id);
    } catch (e) { setErr((e as Error).message); }
  };
  const receivable = (pos.data ?? []).filter((p) => ['approved', 'partially_received'].includes(p.status));
  return (
    <Modal title={t('proc.newReceipt')} onClose={onClose} wide>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="row" style={{ gap: 12 }}>
        <SelectField label={t('proc.order')} value={sel} onChange={(v) => { setSel(v); setRows({}); }} options={[{ value: '', label: '—' }, ...receivable.map((p) => ({ value: p.id, label: `${p.number} · ${p.vendor_name}` }))]} />
        <TextField label={t('proc.reference')} value={reference} onChange={setReference} />
      </div>
      {sel && (
        <div style={grid('minmax(0,3fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1.2fr) minmax(0,1.6fr)')}>
          {[t('inv.col.product'), t('proc.outstanding'), t('proc.receiveQty'), t('proc.lot'), t('proc.serials')].map((h, i) => <span key={i} className="muted">{h}</span>)}
          {open.map((l) => (
            <Fragment key={l.id}>
              <span>{l.sku && <span className="muted">{l.sku} · </span>}{l.description}</span>
              <span>{qty(l.outstanding_qty)} {l.uom}</span>
              <TextField label="" value={get(l).qty} onChange={(v) => set(l, { qty: v })} />
              <TextField label="" value={get(l).lot} onChange={(v) => set(l, { lot: v })} />
              <TextField label="" value={get(l).serials} onChange={(v) => set(l, { serials: v })} />
            </Fragment>))}
        </div>
      )}
      {sel && !open.length && <p className="muted">{t('proc.nothingOutstanding')}</p>}
      <FormActions><button className="btn btn-primary" disabled={!sel || !open.length} onClick={() => void submit()}>{t('proc.postReceipt')}</button></FormActions>
    </Modal>
  );
}

function ReceiptView({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { t } = useI18n();
  const { companyId } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['proc-receipt-one', companyId, id], enabled: !!companyId, queryFn: () => request<ReceiptDetail>('GET', `/api/v1/proc/receipts/${id}`) });
  const [returning, setReturning] = useState(false);
  const r = q.data;
  const cols: Column<ReceiptLine>[] = [
    { id: 'n', header: '#', value: (l) => l.line_no },
    { id: 'item', header: t('inv.col.product'), value: (l) => l.description, render: (l) => <>{l.sku && <span className="muted">{l.sku} · </span>}{l.description}</> },
    { id: 'qty', header: t('inv.col.qty'), value: (l) => Number(l.qty), format: (l) => `${qty(l.qty)} ${l.uom ?? ''}`, align: 'right' },
    { id: 'cost', header: t('proc.unitPrice'), value: (l) => Number(l.unit_cost), format: (l) => money(l.unit_cost), align: 'right' },
    { id: 'loc', header: t('proc.location'), value: (l) => l.location_code ?? '', format: (l) => (l.location_code ?? '—') + (l.lot_no ? ` · ${l.lot_no}` : '') },
    { id: 'ret', header: t('proc.returned'), value: (l) => Number(l.returned_qty), format: (l) => (Number(l.returned_qty) ? qty(l.returned_qty) : '—'), align: 'right' },
  ];
  return (
    <Modal title={r ? `${t('proc.receipt')} ${r.number}` : t('proc.receipt')} onClose={onClose} wide>
      {r && (
        <>
          <div className="row" style={{ gap: 24, marginBottom: 12 }}>
            <div><span className="muted">{t('proc.order')}</span><div>{r.po_number}</div></div>
            <div><span className="muted">{t('proc.vendor')}</span><div>{r.vendor_name}</div></div>
            <div><span className="muted">{t('gl.col.date')}</span><div>{d10(r.receipt_date)}</div></div>
            {r.reference && <div><span className="muted">{t('proc.reference')}</span><div>{r.reference}</div></div>}
          </div>
          <DataTable rows={r.lines} columns={cols} rowKey={(l) => l.id} exportName={r.number} pageSize={50} empty="" />
          {r.returns.length > 0 && <p className="muted">{t('proc.returnsToVendor')}: {r.returns.map((x) => `${x.number} (${x.reason})`).join(' · ')}</p>}
          <FormActions><button className="btn" onClick={() => setReturning(true)}>{t('proc.returnToVendor')}</button></FormActions>
          {returning && <ReturnDialog receipt={r} onClose={() => setReturning(false)} onDone={() => { setReturning(false); void qc.invalidateQueries({ queryKey: ['proc-receipt-one'] }); onChanged(); }} />}
        </>
      )}
    </Modal>
  );
}

function ReturnDialog({ receipt, onClose, onDone }: { receipt: ReceiptDetail; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [reason, setReason] = useState(''); const [rows, setRows] = useState<Record<string, { qty: string; serials: string }>>({}); const [err, setErr] = useState<string | null>(null);
  const open = receipt.lines.filter((l) => Number(l.qty) > Number(l.returned_qty));
  const get = (id: string) => rows[id] ?? { qty: '', serials: '' };
  const submit = async () => {
    setErr(null);
    try {
      const lines = open.filter((l) => Number(get(l.id).qty) > 0).map((l) => ({ receiptLineId: l.id, qty: get(l.id).qty, ...(get(l.id).serials ? { serials: get(l.id).serials.split(',').map((s) => s.trim()).filter(Boolean) } : {}) }));
      await request('POST', '/api/v1/proc/returns', { receiptId: receipt.id, reason, lines }); onDone();
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={t('proc.returnToVendor')} onClose={onClose}>
      {err && <div className="alert alert-error">{err}</div>}
      <TextField label={t('proc.reason')} value={reason} onChange={setReason} />
      <div style={grid('minmax(0,3fr) minmax(0,1fr) minmax(0,1fr) minmax(0,1.6fr)')}>
        {[t('inv.col.product'), t('proc.returnable'), t('proc.returnQty'), t('proc.serials')].map((h, i) => <span key={i} className="muted">{h}</span>)}
        {open.map((l) => (
          <Fragment key={l.id}>
            <span>{l.sku && <span className="muted">{l.sku} · </span>}{l.description}</span>
            <span>{qty(Number(l.qty) - Number(l.returned_qty))}</span>
            <TextField label="" value={get(l.id).qty} onChange={(v) => setRows({ ...rows, [l.id]: { ...get(l.id), qty: v } })} />
            <TextField label="" value={get(l.id).serials} onChange={(v) => setRows({ ...rows, [l.id]: { ...get(l.id), serials: v } })} />
          </Fragment>))}
      </div>
      <FormActions><button className="btn btn-primary" onClick={() => void submit()}>{t('proc.postReturn')}</button></FormActions>
    </Modal>
  );
}
