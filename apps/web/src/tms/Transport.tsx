import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const num = (v: string | null) => (v === null ? '' : String(Number(v)));
const useGet = <T,>(key: string, path: string) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) }); };
const today = () => new Date().toISOString().slice(0, 10);

interface Carrier { id: string; code: string; name: string; mode: string; active: boolean }
interface Route { id: string; code: string; name: string; origin: string; destination: string; distance_km: string; transit_days: number }
interface Rate { id: string; carrier_code: string; route_code: string | null; basis: string; rate: string; min_charge: string; valid_from: string; valid_to: string | null }
interface Shipment { id: string; number: string; status: string; tracking_no: string | null; weight_kg: string; planned_date: string; delivered_date: string | null; freight_estimated: string | null; freight_actual: string | null; carrier_code: string; route_code: string | null; delivery_number: string | null }
interface Detail extends Shipment { events: { seq: string; status: string; location: string | null; note: string | null; occurred_at: string }[] }
interface Score { carrier: string; shipments: number; delivered: number; onTimeRate: string | null; freightEstimated: string; freightActual: string; freightVariance: string }

function useAct() {
  const qc = useQueryClient(); const [bad, setBad] = useState<string | null>(null);
  return { bad, act: async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); return true; } catch (e) { setBad((e as Error).message); return false; } } };
}

function ShipmentModal({ id, can, onClose }: { id: string; can: boolean; onClose: () => void }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const d = useGet<Detail>('tms-ship', `/api/v1/tms/shipments/${id}`); const [loc, setLoc] = useState(''); const [fr, setFr] = useState('');
  const s = d.data; const track = (status: string) => void act(() => request('POST', `/api/v1/tms/shipments/${id}/track`, { status, ...(loc ? { location: loc } : {}) }));
  return (
    <Modal title={`${t('tms.shipment')} ${s?.number ?? ''}`} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      {s && <p className="muted">{s.carrier_code} · {s.route_code ?? '—'} · {t(k(`tms.st.${s.status}`))} · {t('tms.estimated')} {num(s.freight_estimated) || '—'} · {t('tms.actual')} {num(s.freight_actual) || '—'}</p>}
      <ol>{(s?.events ?? []).map((e) => <li key={e.seq}><strong>{t(k(`tms.st.${e.status}`))}</strong> — {new Date(e.occurred_at).toLocaleString()}{e.location ? ` · ${e.location}` : ''}{e.note ? ` · ${e.note}` : ''}</li>)}</ol>
      {can && s && !['delivered', 'cancelled'].includes(s.status) && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
        <TextField label={t('tms.location')} value={loc} onChange={setLoc} />
        <button className="btn" onClick={() => track('in_transit')}>{t('tms.st.in_transit')}</button><button className="btn" onClick={() => track('exception')}>{t('tms.st.exception')}</button><button className="btn btn-primary" onClick={() => track('delivered')}>{t('tms.st.delivered')}</button>
        {s.status === 'planned' && <button className="btn" onClick={() => void act(() => request('POST', `/api/v1/tms/shipments/${id}/cancel`))}>{t('wms.ts.cancelled')}</button>}</div>}
      {can && s && s.status !== 'cancelled' && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 10 }}><TextField label={t('tms.invoiced')} value={fr} onChange={setFr} /><button className="btn" disabled={!fr} onClick={() => void act(() => request('PUT', `/api/v1/tms/shipments/${id}/freight`, { amount: fr }))}>{t('inv.save')}</button></div>}
    </Modal>
  );
}

function Shipments({ can }: { can: boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const list = useGet<Shipment[]>('tms-ships', '/api/v1/tms/shipments'); const carriers = useGet<Carrier[]>('tms-car', '/api/v1/tms/carriers'); const routes = useGet<Route[]>('tms-rt', '/api/v1/tms/routes');
  const [f, setF] = useState({ carrier: '', route: '', weight: '', date: today(), tracking: '' }); const [open, setOpen] = useState<string | null>(null);
  const q = useGet<{ carrierCode: string; amount: string }[]>('tms-quote', `/api/v1/tms/quote?routeId=${f.route || '00000000-0000-7000-8000-000000000000'}&weightKg=${f.weight || '0'}`);
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      {can && <section className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <div className="panel-head"><h2>{t('tms.newShipment')}</h2></div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <SelectField label={t('tms.route')} value={f.route} onChange={(v) => setF({ ...f, route: v })} options={[{ value: '', label: '—' }, ...(routes.data ?? []).map((r) => ({ value: r.id, label: r.code }))]} />
          <TextField label="kg" value={f.weight} onChange={(v) => setF({ ...f, weight: v })} />
          <SelectField label={t('tms.carrier')} value={f.carrier} onChange={(v) => setF({ ...f, carrier: v })} options={[{ value: '', label: '—' }, ...(carriers.data ?? []).filter((c) => c.active).map((c) => ({ value: c.id, label: c.code }))]} />
          <TextField label={t('tms.plannedDate')} value={f.date} onChange={(v) => setF({ ...f, date: v })} /><TextField label={t('tms.tracking')} value={f.tracking} onChange={(v) => setF({ ...f, tracking: v })} />
          <button className="btn btn-primary" disabled={!f.carrier} onClick={() => void act(async () => { const s = await request<{ id: string }>('POST', '/api/v1/tms/shipments', { carrierId: f.carrier, routeId: f.route || null, weightKg: f.weight || '0', plannedDate: f.date, trackingNo: f.tracking || null }); setOpen(s.id); })}>{t('tms.create')}</button></div>
        {f.route && <p>{t('tms.quote')}: {(q.data ?? []).map((x) => `${x.carrierCode} ${num(x.amount)}`).join(' · ') || '—'}</p>}
      </section>}
      <DataTable rows={list.data ?? []} rowKey={(r) => r.id} exportName="shipments" columns={[
        { id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> }, { id: 'c', header: t('tms.carrier'), value: (r) => r.carrier_code }, { id: 'r', header: t('tms.route'), value: (r) => r.route_code ?? '' },
        { id: 'p', header: t('tms.plannedDate'), value: (r) => r.planned_date }, { id: 'w', header: 'kg', value: (r) => Number(r.weight_kg), align: 'right' }, { id: 'e', header: t('tms.estimated'), value: (r) => Number(r.freight_estimated ?? 0), format: (r) => num(r.freight_estimated), align: 'right' }, { id: 'a', header: t('tms.actual'), value: (r) => Number(r.freight_actual ?? 0), format: (r) => num(r.freight_actual), align: 'right' },
        { id: 's', header: t('hcm.status'), value: (r) => r.status, format: (r) => t(k(`tms.st.${r.status}`)) }]} />
      {open && <ShipmentModal id={open} can={can} onClose={() => setOpen(null)} />}
    </>
  );
}

function Setup({ can }: { can: boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const carriers = useGet<Carrier[]>('tms-car', '/api/v1/tms/carriers'); const routes = useGet<Route[]>('tms-rt', '/api/v1/tms/routes'); const rates = useGet<Rate[]>('tms-rates', '/api/v1/tms/rates');
  const [c, setC] = useState({ code: '', name: '' }); const [r, setR] = useState({ code: '', name: '', origin: '', destination: '', km: '', days: '1' }); const [x, setX] = useState({ carrier: '', route: '', basis: 'per_kg', rate: '', min: '' });
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div className="panel-head"><h2>{t('tms.carriers')}</h2></div>
        <DataTable rows={carriers.data ?? []} rowKey={(v) => v.id} exportName="carriers" columns={[{ id: 'c', header: t('tms.code'), value: (v) => v.code }, { id: 'n', header: t('tms.name'), value: (v) => v.name }, { id: 'm', header: t('tms.mode'), value: (v) => v.mode }]} />
        {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8 }}><TextField label={t('tms.code')} value={c.code} onChange={(v) => setC({ ...c, code: v })} /><TextField label={t('tms.name')} value={c.name} onChange={(v) => setC({ ...c, name: v })} /><button className="btn btn-primary" disabled={!c.code || !c.name} onClick={() => void act(async () => { await request('POST', '/api/v1/tms/carriers', c); setC({ code: '', name: '' }); })}>{t('tms.add')}</button></div>}</section>
      <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div className="panel-head"><h2>{t('tms.routes')}</h2></div>
        <DataTable rows={routes.data ?? []} rowKey={(v) => v.id} exportName="routes" columns={[{ id: 'c', header: t('tms.code'), value: (v) => v.code }, { id: 'o', header: t('tms.origin'), value: (v) => v.origin }, { id: 'd', header: t('tms.destination'), value: (v) => v.destination }, { id: 'k', header: 'km', value: (v) => Number(v.distance_km), align: 'right' }, { id: 't', header: t('tms.days'), value: (v) => v.transit_days, align: 'right' }]} />
        {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8, flexWrap: 'wrap' }}>{(['code', 'name', 'origin', 'destination', 'km', 'days'] as const).map((f) => <TextField key={f} label={f === 'km' ? 'km' : t(k(`tms.${f}`))} value={r[f]} onChange={(v) => setR({ ...r, [f]: v })} />)}<button className="btn btn-primary" disabled={!r.code || !r.name || !r.origin || !r.destination} onClick={() => void act(async () => { await request('POST', '/api/v1/tms/routes', { code: r.code, name: r.name, origin: r.origin, destination: r.destination, distanceKm: r.km || '0', transitDays: Number(r.days) }); setR({ code: '', name: '', origin: '', destination: '', km: '', days: '1' }); })}>{t('tms.add')}</button></div>}</section>
      <section className="panel" style={{ padding: 16 }}><div className="panel-head"><h2>{t('tms.rates')}</h2></div>
        <DataTable rows={rates.data ?? []} rowKey={(v) => v.id} exportName="rates" columns={[{ id: 'c', header: t('tms.carrier'), value: (v) => v.carrier_code }, { id: 'r', header: t('tms.route'), value: (v) => v.route_code ?? '', format: (v) => v.route_code ?? t('tms.anyRoute') }, { id: 'b', header: t('tms.basis'), value: (v) => v.basis, format: (v) => t(k(`tms.basis.${v.basis}`)) }, { id: 'x', header: t('tms.rate'), value: (v) => Number(v.rate), align: 'right' }, { id: 'm', header: t('tms.min'), value: (v) => Number(v.min_charge), align: 'right' }, { id: 'f', header: t('tms.validFrom'), value: (v) => v.valid_from }]} />
        {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8, flexWrap: 'wrap' }}>
          <SelectField label={t('tms.carrier')} value={x.carrier} onChange={(v) => setX({ ...x, carrier: v })} options={[{ value: '', label: '—' }, ...(carriers.data ?? []).map((v) => ({ value: v.id, label: v.code }))]} />
          <SelectField label={t('tms.route')} value={x.route} onChange={(v) => setX({ ...x, route: v })} options={[{ value: '', label: t('tms.anyRoute') }, ...(routes.data ?? []).map((v) => ({ value: v.id, label: v.code }))]} />
          <SelectField label={t('tms.basis')} value={x.basis} onChange={(v) => setX({ ...x, basis: v })} options={['flat', 'per_kg', 'per_km'].map((b) => ({ value: b, label: t(k(`tms.basis.${b}`)) }))} />
          <TextField label={t('tms.rate')} value={x.rate} onChange={(v) => setX({ ...x, rate: v })} /><TextField label={t('tms.min')} value={x.min} onChange={(v) => setX({ ...x, min: v })} />
          <button className="btn btn-primary" disabled={!x.carrier || !x.rate} onClick={() => void act(() => request('POST', '/api/v1/tms/rates', { carrierId: x.carrier, routeId: x.route || null, basis: x.basis, rate: x.rate, minCharge: x.min || '0', validFrom: today() }))}>{t('tms.add')}</button></div>}</section>
    </>
  );
}

function Scorecard() {
  const { t } = useI18n(); const r = useGet<Score[]>('tms-rep', '/api/v1/tms/report');
  return <DataTable rows={r.data ?? []} rowKey={(v) => v.carrier} exportName="carrier-scorecard" columns={[{ id: 'c', header: t('tms.carrier'), value: (v) => v.carrier }, { id: 's', header: t('tms.shipments'), value: (v) => v.shipments, align: 'right' }, { id: 'd', header: t('tms.delivered'), value: (v) => v.delivered, align: 'right' }, { id: 'o', header: t('tms.onTime'), value: (v) => Number(v.onTimeRate ?? 0), format: (v) => (v.onTimeRate ? `${v.onTimeRate}%` : '—'), align: 'right' }, { id: 'e', header: t('tms.estimated'), value: (v) => Number(v.freightEstimated), align: 'right' }, { id: 'a', header: t('tms.actual'), value: (v) => Number(v.freightActual), align: 'right' }, { id: 'v', header: t('tms.variance'), value: (v) => Number(v.freightVariance), align: 'right' }]} />;
}

export function Transport() {
  const { t } = useI18n(); const { me } = useSession(); const has = (p: string) => !!me?.permissions.includes(p); const [tab, setTab] = useState<'ships' | 'score' | 'setup'>('ships');
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.tms')}</h1></div></div>
      <div className="tabs">{([['ships', 'tms.shipments'], ['score', 'tms.scorecard'], ['setup', 'tms.setup']] as const).map(([id, l]) => (id !== 'setup' || has('tms.setup.read')) && <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(l)}</button>)}</div>
      {tab === 'ships' && <Shipments can={has('tms.shipments.manage')} />}{tab === 'score' && <Scorecard />}{tab === 'setup' && <Setup can={has('tms.setup.manage')} />}
    </div>
  );
}
