import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal, d10, money, qty } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { FormActions, TextField } from '../shell/forms';
import type { Column } from '../shell/table';

interface DLine { id: string; sku: string | null; description: string; qty: string; unit_cost: string | null; returned_qty: string }
interface Delivery { id: string; number: string; order_number: string; customer_name: string; delivery_date: string; carrier: string | null; tracking_no: string | null; lines?: DLine[] }
interface Ret { id: string; number: string; delivery_number: string; order_number: string; customer_name: string; return_date: string; reason: string; credit_note_id: string | null }
const useGet = <T,>(key: string, path: string) => {
  const { companyId } = useSession();
  return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) });
};

export function Fulfillment() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const deliveries = useGet<Delivery[]>('sales-deliveries', '/api/v1/sales/deliveries');
  const returns = useGet<Ret[]>('sales-returns', '/api/v1/sales/returns');
  const [ret, setRet] = useState<Delivery | null>(null); const [reason, setReason] = useState(''); const [err, setErr] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('sales-') });
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); await refresh(); } catch (e) { setErr((e as Error).message); } };
  const openReturn = async (d: Delivery) => { const full = await request<Delivery>('GET', `/api/v1/sales/deliveries/${d.id}`); setRet(full); setReason(''); };
  const dcols: Column<Delivery>[] = [
    { id: 'n', header: '#', value: (r) => r.number }, { id: 'o', header: t('sales.tab.orders'), value: (r) => r.order_number },
    { id: 'c', header: t('sales.customer'), value: (r) => r.customer_name }, { id: 'd', header: t('sales.shipDate'), value: (r) => d10(r.delivery_date) },
    { id: 'k', header: t('sales.carrier'), value: (r) => [r.carrier, r.tracking_no].filter(Boolean).join(' · ') },
    { id: 'a', header: '', value: (r) => r.id, render: (r) => <button className="btn-link" onClick={() => void openReturn(r)}>{t('sales.return')}</button> },
  ];
  const rcols: Column<Ret>[] = [
    { id: 'n', header: '#', value: (r) => r.number }, { id: 'o', header: t('sales.tab.orders'), value: (r) => r.order_number }, { id: 'dl', header: t('sales.tab.deliveries'), value: (r) => r.delivery_number },
    { id: 'c', header: t('sales.customer'), value: (r) => r.customer_name }, { id: 'd', header: t('sales.shipDate'), value: (r) => d10(r.return_date) }, { id: 'r', header: t('sales.reason'), value: (r) => r.reason },
    { id: 'a', header: '', value: (r) => String(r.credit_note_id ?? ''), render: (r) => r.credit_note_id ? <span className="badge">{t('sales.credited')}</span> : <button className="btn-link" onClick={() => void run(() => request('POST', `/api/v1/sales/returns/${r.id}/credit-note`, {}))}>{t('sales.creditNote')}</button> },
  ];
  return (
    <>
      {err && <div className="alert alert-error">{err}</div>}
      <section className="panel"><div className="panel-head"><h2>{t('sales.tab.deliveries')}</h2></div><DataTable rows={deliveries.data ?? []} columns={dcols} rowKey={(r) => r.id} exportName="deliveries" pageSize={10} empty={t('sales.none')} /></section>
      <section className="panel"><div className="panel-head"><h2>{t('sales.returns')}</h2></div><DataTable rows={returns.data ?? []} columns={rcols} rowKey={(r) => r.id} exportName="sales-returns" pageSize={10} empty={t('sales.none')} /></section>
      {ret && (
        <Modal title={`${t('sales.return')} · ${ret.number}`} onClose={() => setRet(null)}>
          <p className="muted">{(ret.lines ?? []).map((l) => `${l.sku ?? l.description} ×${qty(String(Number(l.qty) - Number(l.returned_qty)))}`).join(', ')}</p>
          <TextField label={t('sales.reason')} value={reason} onChange={setReason} />
          <FormActions>
            <button className="btn btn-primary" disabled={!reason} onClick={() => void run(async () => {
              await request('POST', '/api/v1/sales/returns', { deliveryId: ret.id, reason, lines: (ret.lines ?? []).map((l) => ({ deliveryLineId: l.id, qty: String(Number(l.qty) - Number(l.returned_qty)) })).filter((l) => Number(l.qty) > 0) });
              setRet(null);
            })}>{t('sales.return')}</button>
          </FormActions>
        </Modal>
      )}
    </>
  );
}

export { money };
