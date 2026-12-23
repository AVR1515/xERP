import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { d10, Modal, money } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const err = (e: unknown) => (e as Error).message;
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };

interface Asset { id: string; code: string; name: string; work_center: string | null; serial_no: string | null; down: boolean; open_orders: number; next_due: string | null; status: string }
interface Plan { id: string; asset_code: string; name: string; interval_days: number; next_due: string; last_done: string | null; active: boolean }
interface Order { id: string; number: string; asset_code: string; asset_name: string; kind: string; priority: string; title: string; status: string; stopped: boolean; due_date: string | null; downtime_minutes: number; total_cost: string; overdue: boolean }
interface Metric { assetId: string; code: string; name: string; failures: number; downtimeMinutes: number; availability: string; mttrMinutes: string | null; mtbfHours: string | null; orders: number; preventiveOrders: number; laborCost: string; partsCost: string }
interface Loc { id: string; code: string; warehouse_code: string; is_storable: boolean }
const prio = (p: string) => (p === 'urgent' ? '#a1262b' : p === 'high' ? '#9a5b00' : undefined);

function useAct() {
  const qc = useQueryClient(); const [bad, setBad] = useState<string | null>(null);
  return { bad, act: async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); return true; } catch (e) { setBad(err(e)); return false; } } };
}

function OrderModal({ o, onClose, can }: { o: Order; onClose: () => void; can: (p: string) => boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct();
  const d = useGet<{ status: string; description: string | null; resolution: string | null; labor_cost: string; parts_cost: string; labor_minutes: number; parts: { id: string; sku: string; name: string; quantity: string; cost: string }[] }>('mnt-o', `/api/v1/mnt/orders/${o.id}`);
  const products = useGet<{ id: string; sku: string; name: string; type: string }[]>('mnt-prods', '/api/v1/catalog/products'); const locs = useGet<Loc[]>('mnt-locs', '/api/v1/inv/locations');
  const [p, setP] = useState({ productId: '', locationId: '', quantity: '' }); const [c, setC] = useState({ resolution: '', laborMinutes: '', downtimeMinutes: '' });
  const live = d.data && ['open', 'in_progress'].includes(d.data.status) && can('mnt.orders.execute');
  return (
    <Modal title={`${o.number} · ${o.title}`} onClose={onClose}>
      {bad && <div className="alert alert-error">{bad}</div>}
      <p className="muted">{o.asset_code} · {t(k(`mnt.kind.${o.kind}`))} · {t(k(`mnt.st.${d.data?.status ?? o.status}`))}</p>
      {d.data?.description && <p>{d.data.description}</p>}
      <h3>{t('mnt.parts')}</h3>
      <ul>{(d.data?.parts ?? []).map((x) => <li key={x.id}>{x.sku} · {x.name} × {Number(x.quantity)} — ${money(x.cost)}</li>)}{!d.data?.parts.length && <li className="muted">—</li>}</ul>
      {live && <>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <SelectField label={t('mnt.part')} value={p.productId} onChange={(v) => setP({ ...p, productId: v })} options={[{ value: '', label: '—' }, ...(products.data ?? []).filter((x) => x.type === 'goods').map((x) => ({ value: x.id, label: `${x.sku} · ${x.name}` }))]} />
          <SelectField label={t('mfg.sourceLoc')} value={p.locationId} onChange={(v) => setP({ ...p, locationId: v })} options={[{ value: '', label: '—' }, ...(locs.data ?? []).filter((l) => l.is_storable).map((l) => ({ value: l.id, label: `${l.warehouse_code} · ${l.code}` }))]} />
          <TextField label={t('qa.qty')} value={p.quantity} onChange={(v) => setP({ ...p, quantity: v })} />
          <button className="btn" disabled={!p.productId || !p.locationId || !p.quantity} onClick={() => void act(async () => { await request('POST', `/api/v1/mnt/orders/${o.id}/parts`, p); setP({ productId: '', locationId: '', quantity: '' }); })}>{t('mnt.issuePart')}</button></div>
        <h3>{t('mnt.complete')}</h3>
        <TextField label={t('mnt.resolution')} value={c.resolution} onChange={(v) => setC({ ...c, resolution: v })} /><TextField label={t('mnt.laborMin')} value={c.laborMinutes} onChange={(v) => setC({ ...c, laborMinutes: v })} /><TextField label={t('mnt.downMin')} value={c.downtimeMinutes} onChange={(v) => setC({ ...c, downtimeMinutes: v })} />
        <button className="btn btn-primary" disabled={!c.resolution || !c.laborMinutes} onClick={() => void act(async () => { await request('POST', `/api/v1/mnt/orders/${o.id}/complete`, { resolution: c.resolution, laborMinutes: Number(c.laborMinutes), downtimeMinutes: Number(c.downtimeMinutes || 0) }); onClose(); })}>{t('mnt.complete')}</button>
      </>}
      {d.data?.status === 'completed' && <p>{d.data.resolution} · {t('mnt.labor')} ${money(d.data.labor_cost)} · {t('mnt.parts')} ${money(d.data.parts_cost)}</p>}
    </Modal>
  );
}

function OrdersTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const rows = useGet<Order[]>('mnt-orders', '/api/v1/mnt/orders'); const assets = useGet<Asset[]>('mnt-assets', '/api/v1/mnt/assets'); const { bad, act } = useAct();
  const [sel, setSel] = useState<Order | null>(null); const [f, setF] = useState({ assetId: '', title: '', stopped: false });
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      {can('mnt.orders.manage') && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginBottom: 12 }}>
        <SelectField label={t('mnt.asset')} value={f.assetId} onChange={(v) => setF({ ...f, assetId: v })} options={[{ value: '', label: '—' }, ...(assets.data ?? []).filter((a) => a.status === 'active').map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))]} />
        <TextField label={t('mnt.problem')} value={f.title} onChange={(v) => setF({ ...f, title: v })} />
        <label style={{ display: 'flex', gap: 4 }}><input type="checkbox" checked={f.stopped} onChange={(e) => setF({ ...f, stopped: e.target.checked })} />{t('mnt.stopped')}</label>
        <button className="btn btn-primary" disabled={!f.assetId || !f.title} onClick={() => void act(async () => { await request('POST', '/api/v1/mnt/orders', { assetId: f.assetId, kind: 'corrective', title: f.title, stopped: f.stopped }); setF({ assetId: '', title: '', stopped: false }); })}>{t('mnt.reportFailure')}</button>
        <button className="btn" onClick={() => void act(() => request('POST', '/api/v1/mnt/plans/generate', {}))}>{t('mnt.generate')}</button></div>}
      <DataTable rows={rows.data ?? []} rowKey={(r) => r.id} exportName="maintenance-orders" columns={[
        { id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setSel(r)}>{r.number}</button> }, { id: 'a', header: t('mnt.asset'), value: (r) => r.asset_code }, { id: 't', header: t('qa.title'), value: (r) => r.title },
        { id: 'k', header: t('qa.type'), value: (r) => r.kind, format: (r) => t(k(`mnt.kind.${r.kind}`)) }, { id: 'p', header: t('mnt.priority'), value: (r) => r.priority, render: (r) => <span style={{ color: prio(r.priority) }}>{t(k(`mnt.pr.${r.priority}`))}</span> },
        { id: 'd', header: t('qa.due'), value: (r) => r.due_date ?? '', render: (r) => <span style={{ color: r.overdue ? '#a1262b' : undefined }}>{r.due_date ? d10(r.due_date) : ''}</span> },
        { id: 'c', header: t('mnt.cost'), value: (r) => Number(r.total_cost), format: (r) => money(r.total_cost), align: 'right' }, { id: 's', header: t('hcm.status'), value: (r) => r.status, render: (r) => <span>{t(k(`mnt.st.${r.status}`))}{r.stopped && ['open', 'in_progress'].includes(r.status) ? ' ⛔' : ''}</span> },
      ]} />
      {sel && <OrderModal o={sel} can={can} onClose={() => setSel(null)} />}
    </>
  );
}

function AssetsTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const assets = useGet<Asset[]>('mnt-assets', '/api/v1/mnt/assets'); const plans = useGet<Plan[]>('mnt-plans', '/api/v1/mnt/plans'); const { bad, act } = useAct();
  const [f, setF] = useState({ code: '', name: '', rate: '' }); const [p, setP] = useState({ assetId: '', name: '', days: '30', firstDue: '' });
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <DataTable rows={assets.data ?? []} rowKey={(r) => r.id} exportName="assets" columns={[
        { id: 'c', header: t('qa.code'), value: (r) => r.code }, { id: 'n', header: t('qa.name'), value: (r) => r.name }, { id: 'w', header: t('mfg.workCenter'), value: (r) => r.work_center ?? '' }, { id: 'o', header: t('mnt.openOrders'), value: (r) => r.open_orders, align: 'right' },
        { id: 'nd', header: t('mnt.nextPm'), value: (r) => r.next_due ?? '', format: (r) => (r.next_due ? d10(r.next_due) : '') }, { id: 's', header: t('hcm.status'), value: (r) => r.status, render: (r) => <span style={{ color: r.down ? '#a1262b' : undefined }}>{r.down ? t('mnt.down') : t(k(`mnt.as.${r.status}`))}</span> },
      ]} />
      {can('mnt.assets.manage') && <div style={{ display: 'flex', gap: 8, alignItems: 'end', margin: '12px 0', flexWrap: 'wrap' }}>
        <TextField label={t('qa.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} /><TextField label={t('qa.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} /><TextField label={t('mnt.rate')} value={f.rate} onChange={(v) => setF({ ...f, rate: v })} />
        <button className="btn btn-primary" disabled={!f.code || !f.name} onClick={() => void act(async () => { await request('POST', '/api/v1/mnt/assets', { code: f.code, name: f.name, ...(f.rate ? { laborRateHour: f.rate } : {}) }); setF({ code: '', name: '', rate: '' }); })}>{t('mnt.addAsset')}</button></div>}
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('mnt.plans')}</h2></div>
        <DataTable rows={plans.data ?? []} rowKey={(r) => r.id} exportName="pm-plans" columns={[
          { id: 'a', header: t('mnt.asset'), value: (r) => r.asset_code }, { id: 'n', header: t('qa.name'), value: (r) => r.name }, { id: 'i', header: t('mnt.every'), value: (r) => r.interval_days, format: (r) => `${r.interval_days} ${t('tl.days')}`, align: 'right' },
          { id: 'l', header: t('mnt.lastDone'), value: (r) => r.last_done ?? '', format: (r) => (r.last_done ? d10(r.last_done) : '') }, { id: 'd', header: t('mnt.nextPm'), value: (r) => r.next_due, format: (r) => d10(r.next_due) },
          { id: 'x', header: '', value: (r) => (r.active ? 1 : 0), render: (r) => can('mnt.assets.manage') ? <button className="btn-link" onClick={() => void act(() => request('PATCH', `/api/v1/mnt/plans/${r.id}`, { active: !r.active }))}>{r.active ? t('mnt.pause') : t('mnt.resume')}</button> : null },
        ]} />
        {can('mnt.assets.manage') && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8, flexWrap: 'wrap' }}>
          <SelectField label={t('mnt.asset')} value={p.assetId} onChange={(v) => setP({ ...p, assetId: v })} options={[{ value: '', label: '—' }, ...(assets.data ?? []).filter((a) => a.status === 'active').map((a) => ({ value: a.id, label: a.code }))]} />
          <TextField label={t('qa.name')} value={p.name} onChange={(v) => setP({ ...p, name: v })} /><TextField label={t('mnt.every')} value={p.days} onChange={(v) => setP({ ...p, days: v })} /><TextField label={t('mnt.nextPm')} value={p.firstDue} onChange={(v) => setP({ ...p, firstDue: v })} />
          <button className="btn btn-primary" disabled={!p.assetId || !p.name || !p.firstDue} onClick={() => void act(async () => { await request('POST', '/api/v1/mnt/plans', { assetId: p.assetId, name: p.name, intervalDays: Number(p.days), firstDue: p.firstDue }); setP({ assetId: '', name: '', days: '30', firstDue: '' }); })}>{t('mnt.addPlan')}</button></div>}
      </section>
    </>
  );
}

function ReliabilityTab() {
  const { t } = useI18n(); const m = useGet<Metric[]>('mnt-metrics', '/api/v1/mnt/metrics?days=90');
  return (
    <section className="panel" style={{ padding: 16 }}>
      <div className="panel-head"><h2>{t('mnt.reliability')} · 90 {t('tl.days')}</h2></div>
      <DataTable rows={m.data ?? []} rowKey={(r) => r.assetId} exportName="reliability" columns={[
        { id: 'a', header: t('mnt.asset'), value: (r) => r.code, format: (r) => `${r.code} · ${r.name}` }, { id: 'f', header: t('mnt.failures'), value: (r) => r.failures, align: 'right' },
        { id: 'av', header: t('mnt.availability'), value: (r) => Number(r.availability), format: (r) => `${r.availability}%`, align: 'right' }, { id: 'dt', header: t('mnt.downMin'), value: (r) => r.downtimeMinutes, align: 'right' },
        { id: 'mt', header: 'MTTR (min)', value: (r) => Number(r.mttrMinutes ?? 0), format: (r) => r.mttrMinutes ?? '—', align: 'right' }, { id: 'mb', header: 'MTBF (h)', value: (r) => Number(r.mtbfHours ?? 0), format: (r) => r.mtbfHours ?? '—', align: 'right' },
        { id: 'pm', header: t('mnt.pmOrders'), value: (r) => r.preventiveOrders, format: (r) => `${r.preventiveOrders}/${r.orders}`, align: 'right' }, { id: 'c', header: t('mnt.cost'), value: (r) => Number(r.laborCost) + Number(r.partsCost), format: (r) => money(String(Number(r.laborCost) + Number(r.partsCost))), align: 'right' },
      ]} />
    </section>
  );
}

export function Maintenance() {
  const { t } = useI18n(); const { me } = useSession(); const can = (p: string) => !!me?.permissions.includes(p); const [tab, setTab] = useState<'orders' | 'assets' | 'rel'>('orders');
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.maintenance')}</h1></div></div>
      <div className="tabs">
        {can('mnt.orders.read') && <button className={`tab${tab === 'orders' ? ' active' : ''}`} onClick={() => setTab('orders')}>{t('mnt.orders')}</button>}
        <button className={`tab${tab === 'assets' ? ' active' : ''}`} onClick={() => setTab('assets')}>{t('mnt.assets')}</button>
        <button className={`tab${tab === 'rel' ? ' active' : ''}`} onClick={() => setTab('rel')}>{t('mnt.reliability')}</button>
      </div>
      {tab === 'orders' && <OrdersTab can={can} />}{tab === 'assets' && <AssetsTab can={can} />}{tab === 'rel' && <ReliabilityTab />}
    </div>
  );
}
