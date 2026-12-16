import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';
import { Modal, useVendors } from './common';

interface Card { vendorId: string; code: string; name: string; score: number | null; grade: string | null; metrics: { onTimePct: number | null; fillPct: number | null; returnPct: number | null; priceVarPct: number | null; ratingAvg: number | null }; orders: number; spend: string }
interface PortalUser { user_id: string; email: string; full_name: string; vendor_id: string; vendor_name: string }
interface UserRow { id: string; email: string; full_name?: string }
const pct = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)}%`);
const useGet = <T,>(key: string, path: string) => {
  const { companyId } = useSession();
  return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) });
};

export function Vendors() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const cards = useGet<Card[]>('proc-vendor-cards', '/api/v1/proc/vendors/scorecards');
  const users = useGet<PortalUser[]>('proc-portal-users', '/api/v1/proc/portal/users');
  const [rate, setRate] = useState<Card | null>(null); const [link, setLink] = useState(false);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('proc-') });
  const cols: Column<Card>[] = [
    { id: 'name', header: t('proc.vendor'), value: (r) => r.name },
    { id: 'score', header: t('proc.score'), value: (r) => r.score ?? -1, render: (r) => <span className="badge">{r.score === null ? '—' : `${r.score.toFixed(1)} · ${r.grade}`}</span>, align: 'right' },
    { id: 'otd', header: t('proc.onTime'), value: (r) => r.metrics.onTimePct ?? -1, format: (r) => pct(r.metrics.onTimePct), align: 'right' },
    { id: 'fill', header: t('proc.fillRate'), value: (r) => r.metrics.fillPct ?? -1, format: (r) => pct(r.metrics.fillPct), align: 'right' },
    { id: 'ret', header: t('proc.returnRate'), value: (r) => r.metrics.returnPct ?? -1, format: (r) => pct(r.metrics.returnPct), align: 'right' },
    { id: 'price', header: t('proc.priceVar'), value: (r) => r.metrics.priceVarPct ?? -1, format: (r) => pct(r.metrics.priceVarPct), align: 'right' },
    { id: 'rating', header: t('proc.rating'), value: (r) => r.metrics.ratingAvg ?? -1, format: (r) => (r.metrics.ratingAvg === null ? '—' : `${r.metrics.ratingAvg.toFixed(2)} / 5`), align: 'right' },
    { id: 'orders', header: t('proc.tab.orders'), value: (r) => r.orders, align: 'right' },
    { id: 'act', header: '', value: () => '', render: (r) => <button className="btn-link" onClick={() => setRate(r)}>{t('proc.rateVendor')}</button> },
  ];
  const ucols: Column<PortalUser>[] = [
    { id: 'u', header: t('proc.portalUser'), value: (r) => r.email }, { id: 'v', header: t('proc.vendor'), value: (r) => r.vendor_name },
    { id: 'x', header: '', value: () => '', render: (r) => <button className="btn-link" onClick={() => void request('DELETE', `/api/v1/proc/portal/users/${r.user_id}`).then(refresh)}>{t('proc.unlink')}</button> },
  ];
  return (
    <>
      <section className="panel"><div className="panel-head"><h2>{t('proc.scorecards')}</h2></div><DataTable rows={cards.data ?? []} columns={cols} rowKey={(r) => r.vendorId} exportName="vendor-scorecards" pageSize={15} empty={t('proc.noScorecards')} /><p className="muted" style={{ padding: '0 16px' }}>{t('proc.scoreHint')}</p></section>
      <div className="data-toolbar"><button className="btn" onClick={() => setLink(true)}>{t('proc.linkUser')}</button></div>
      <section className="panel"><div className="panel-head"><h2>{t('proc.portalUsers')}</h2></div><DataTable rows={users.data ?? []} columns={ucols} rowKey={(r) => r.user_id} exportName="portal-users" pageSize={10} empty={t('proc.noPortalUsers')} /></section>
      {rate && <RateDialog vendor={rate} onClose={() => setRate(null)} onDone={() => { setRate(null); void refresh(); }} />}
      {link && <LinkDialog onClose={() => setLink(false)} onDone={() => { setLink(false); void refresh(); }} />}
    </>
  );
}

function RateDialog({ vendor, onClose, onDone }: { vendor: Card; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [v, setV] = useState({ quality: '5', delivery: '5', price: '5', service: '5' }); const [comment, setComment] = useState(''); const [err, setErr] = useState<string | null>(null);
  const opts = [5, 4, 3, 2, 1].map((n) => ({ value: String(n), label: String(n) }));
  const submit = async () => {
    setErr(null);
    try { await request('POST', `/api/v1/proc/vendors/${vendor.vendorId}/ratings`, { quality: +v.quality, delivery: +v.delivery, price: +v.price, service: +v.service, comment: comment || null }); onDone(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={`${t('proc.rateVendor')} · ${vendor.name}`} onClose={onClose}>
      {err && <div className="alert alert-error">{err}</div>}
      <div className="row" style={{ gap: 12 }}>
        {(['quality', 'delivery', 'price', 'service'] as const).map((k) => <SelectField key={k} label={t(`proc.rate.${k}` as never)} value={v[k]} onChange={(x) => setV({ ...v, [k]: x })} options={opts} />)}
      </div>
      <TextField label={t('proc.comment')} value={comment} onChange={setComment} />
      <FormActions><button className="btn btn-primary" onClick={() => void submit()}>{t('proc.save')}</button></FormActions>
    </Modal>
  );
}

function LinkDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const users = useGet<UserRow[]>('proc-iam-users', '/api/v1/iam/users');
  const vendors = useVendors();
  const [u, setU] = useState(''); const [v, setV] = useState(''); const [err, setErr] = useState<string | null>(null);
  const submit = async () => { setErr(null); try { await request('POST', '/api/v1/proc/portal/users', { userId: u, vendorId: v }); onDone(); } catch (e) { setErr((e as Error).message); } };
  return (
    <Modal title={t('proc.linkUser')} onClose={onClose}>
      {err && <div className="alert alert-error">{err}</div>}
      <SelectField label={t('proc.portalUser')} value={u} onChange={setU} options={[{ value: '', label: '—' }, ...(users.data ?? []).map((x) => ({ value: x.id, label: x.email }))]} />
      <SelectField label={t('proc.vendor')} value={v} onChange={setV} options={[{ value: '', label: '—' }, ...vendors.data.map((x) => ({ value: x.id, label: x.legal_name }))]} />
      <p className="muted">{t('proc.linkHint')}</p>
      <FormActions><button className="btn btn-primary" disabled={!u || !v} onClick={() => void submit()}>{t('proc.save')}</button></FormActions>
    </Modal>
  );
}
