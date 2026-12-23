import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const err = (e: unknown) => (e as Error).message;
const n6 = (v: string) => Number(v);
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };

interface Wh { id: string; code: string; name: string }
interface Loc { id: string; code: string; warehouse_id: string; warehouse_code: string; is_storable: boolean }
interface WaveRow { id: string; number: string; warehouse_code: string; status: string; orders: number; tasks: number; done: number }
interface Task { id: string; order_id: string; order_number: string; sku: string; name: string; from_code: string; qty: string; qty_picked: string; qty_packed: string; status: string }
interface WaveDetail { id: string; number: string; status: string; tasks: Task[]; packages: { id: string; number: string; order_number: string; weight_kg: string | null; lines: { sku: string; qty: string }[] | null }[] }
interface SoRow { id: string; number: string; status: string; warehouse_id: string | null; customer_name?: string }

function useAct() {
  const qc = useQueryClient(); const [bad, setBad] = useState<string | null>(null);
  return { bad, setBad, act: async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); return true; } catch (e) { setBad(err(e)); return false; } } };
}

function WaveModal({ id, can, onClose }: { id: string; can: (p: string) => boolean; onClose: () => void }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const w = useGet<WaveDetail>('wms-wave', `/api/v1/wms/waves/${id}`);
  const [scan, setScan] = useState<Record<string, { loc: string; prod: string; qty: string }>>({});
  const f = (tk: Task) => scan[tk.id] ?? { loc: '', prod: '', qty: String(n6(tk.qty)) };
  return (
    <Modal title={`${t('wms.wave')} ${w.data?.number ?? ''}`} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      <p className="muted">{t(k(`wms.ws.${w.data?.status ?? 'open'}`))} · {t('wms.routeNote')}</p>
      <table className="data-table" style={{ width: '100%' }}><thead><tr><th>#</th><th>{t('wms.bin')}</th><th>{t('mfg.product')}</th><th>{t('qa.order')}</th><th style={{ textAlign: 'right' }}>{t('qa.qty')}</th><th>{t('wms.scanBin')}</th><th>{t('wms.scanProduct')}</th><th /></tr></thead>
        <tbody>{(w.data?.tasks ?? []).map((tk, i) => <tr key={tk.id}><td>{i + 1}</td><td><strong>{tk.from_code}</strong></td><td>{tk.sku} · {tk.name}</td><td>{tk.order_number}</td>
          <td style={{ textAlign: 'right' }}>{tk.status === 'pending' ? n6(tk.qty) : `${n6(tk.qty_picked)}/${n6(tk.qty)}`}</td>
          {tk.status === 'pending' && can('wms.floor.operate') ? <>
            <td><input style={{ width: 90 }} value={f(tk).loc} onChange={(e) => setScan({ ...scan, [tk.id]: { ...f(tk), loc: e.target.value } })} /></td>
            <td><input style={{ width: 120 }} value={f(tk).prod} onChange={(e) => setScan({ ...scan, [tk.id]: { ...f(tk), prod: e.target.value } })} /></td>
            <td><input style={{ width: 60 }} value={f(tk).qty} onChange={(e) => setScan({ ...scan, [tk.id]: { ...f(tk), qty: e.target.value } })} /> <button className="btn btn-small" onClick={() => void act(() => request('POST', `/api/v1/wms/tasks/${tk.id}/pick`, { qty: f(tk).qty, ...(f(tk).loc ? { scanLocation: f(tk).loc } : {}), ...(f(tk).prod ? { scanProduct: f(tk).prod } : {}) }))}>{t('wms.confirm')}</button></td></>
            : <><td colSpan={2} /><td><span className={tk.status === 'short' ? '' : 'muted'} style={{ color: tk.status === 'short' ? '#a1262b' : undefined }}>{t(k(`wms.ts.${tk.status}`))}</span>{n6(tk.qty_packed) > 0 ? ` · ${t('wms.packed')} ${n6(tk.qty_packed)}` : ''}</td></>}</tr>)}</tbody></table>
      {can('wms.floor.operate') && w.data && ['picking', 'picked'].includes(w.data.status) && <PackForm wave={w.data} act={act} />}
      {(w.data?.packages.length ?? 0) > 0 && <><h3>{t('wms.packages')}</h3><ul>{w.data!.packages.map((p) => <li key={p.id}><strong>{p.number}</strong> · {p.order_number}{p.weight_kg ? ` · ${n6(p.weight_kg)} kg` : ''} — {(p.lines ?? []).map((l) => `${l.sku} × ${n6(l.qty)}`).join(', ')}</li>)}</ul></>}
      {can('wms.waves.manage') && w.data && ['open', 'picking', 'picked'].includes(w.data.status) && <button className="btn" onClick={() => void act(() => request('POST', `/api/v1/wms/waves/${id}/cancel`))}>{t('wms.cancelWave')}</button>}
    </Modal>
  );
}

function PackForm({ wave, act }: { wave: WaveDetail; act: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const { t } = useI18n(); const orders = [...new Map(wave.tasks.map((x) => [x.order_id, x.order_number])).entries()]; const [oid, setOid] = useState(orders[0]?.[0] ?? ''); const [kg, setKg] = useState('');
  const lines = wave.tasks.filter((x) => x.order_id === oid && n6(x.qty_picked) - n6(x.qty_packed) > 0);
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'end', margin: '12px 0', flexWrap: 'wrap' }}>
      <SelectField label={t('wms.packOrder')} value={oid} onChange={setOid} options={orders.map(([id, n]) => ({ value: id, label: n }))} />
      <TextField label="kg" value={kg} onChange={setKg} />
      <button className="btn btn-primary" disabled={!lines.length} onClick={() => void act(() => request('POST', `/api/v1/wms/waves/${wave.id}/pack`, { orderId: oid, lines: lines.map((x) => ({ taskId: x.id, qty: String(n6(x.qty_picked) - n6(x.qty_packed)) })), ...(kg ? { weightKg: kg } : {}) }))}>{t('wms.closePackage')} ({lines.length})</button>
    </div>
  );
}

function WavesTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const waves = useGet<WaveRow[]>('wms-waves', '/api/v1/wms/waves'); const whs = useGet<Wh[]>('wms-whs', '/api/v1/inv/warehouses');
  const orders = useGet<SoRow[]>('wms-orders', '/api/v1/sales/orders'); const [wh, setWh] = useState(''); const [pick, setPick] = useState<string[]>([]); const [open, setOpen] = useState<string | null>(null);
  const ready = (orders.data ?? []).filter((o) => ['approved', 'partially_delivered'].includes(o.status) && (!wh || o.warehouse_id === wh));
  const stats = useGet<{ picks: number; unitsPicked: string; shortPicks: number; openTasks: number; scanRate: string | null }>('wms-stats', '/api/v1/wms/stats?days=7');
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      {stats.data && <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        {[[t('wms.picks7'), String(stats.data.picks)], [t('wms.units'), String(n6(stats.data.unitsPicked))], [t('wms.openTasks'), String(stats.data.openTasks)], [t('wms.shortPicks'), String(stats.data.shortPicks)], [t('wms.scanRate'), stats.data.scanRate ? `${stats.data.scanRate}%` : '—']].map(([l, v]) => <div key={l} className="panel" style={{ padding: '10px 16px', minWidth: 140 }}><div className="muted" style={{ fontSize: 12 }}>{l}</div><div style={{ fontSize: 22, fontWeight: 600 }}>{v}</div></div>)}</div>}
      {can('wms.waves.manage') && <section className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <div className="panel-head"><h2>{t('wms.newWave')}</h2></div>
        <SelectField label={t('wms.warehouse')} value={wh} onChange={(v) => { setWh(v); setPick([]); }} options={[{ value: '', label: '—' }, ...(whs.data ?? []).map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))]} />
        <div style={{ margin: '8px 0' }}>{ready.map((o) => <label key={o.id} style={{ display: 'inline-flex', gap: 4, marginRight: 14 }}><input type="checkbox" checked={pick.includes(o.id)} onChange={(e) => setPick(e.target.checked ? [...pick, o.id] : pick.filter((x) => x !== o.id))} />{o.number}</label>)}{!ready.length && <span className="muted">{t('wms.noOrders')}</span>}</div>
        <button className="btn btn-primary" disabled={!wh || !pick.length} onClick={() => void act(async () => { const w = await request<{ id: string }>('POST', '/api/v1/wms/waves', { warehouseId: wh, orderIds: pick }); setPick([]); setOpen(w.id); })}>{t('wms.createWave')}</button>
      </section>}
      <DataTable rows={waves.data ?? []} rowKey={(r) => r.id} exportName="waves" columns={[
        { id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> }, { id: 'w', header: t('wms.warehouse'), value: (r) => r.warehouse_code }, { id: 'o', header: t('qa.order'), value: (r) => r.orders, align: 'right' },
        { id: 'p', header: t('wms.progress'), value: (r) => r.done, format: (r) => `${r.done}/${r.tasks}`, align: 'right' }, { id: 's', header: t('hcm.status'), value: (r) => r.status, format: (r) => t(k(`wms.ws.${r.status}`)) },
      ]} />
      {open && <WaveModal id={open} can={can} onClose={() => setOpen(null)} />}
    </>
  );
}

function PutawayTab() {
  const { t } = useI18n(); const { bad, act } = useAct(); const whs = useGet<Wh[]>('wms-whs', '/api/v1/inv/warehouses'); const locs = useGet<Loc[]>('wms-locs', '/api/v1/inv/locations'); const products = useGet<{ id: string; sku: string; name: string; type: string }[]>('wms-prods', '/api/v1/catalog/products');
  const [f, setF] = useState({ wh: '', product: '', from: '', qty: '', scan: '' }); const [to, setTo] = useState(''); const [code, setCode] = useState(''); const [found, setFound] = useState<string | null>(null);
  const sug = useGet<{ locationId: string; code: string | null; reason: string; room: string | null }[]>('wms-sug', `/api/v1/wms/putaway/suggest?warehouseId=${f.wh}&productId=${f.product}&qty=${f.qty || '1'}`, !!f.wh && !!f.product);
  const mine = (locs.data ?? []).filter((l) => l.warehouse_id === f.wh && l.is_storable);
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <section className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <div className="panel-head"><h2>{t('wms.scanner')}</h2></div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}><TextField label={t('wms.scanCode')} value={code} onChange={setCode} /><button className="btn" disabled={!code} onClick={() => void act(async () => { const r = await request<{ kind: string; sku?: string; name?: string; code?: string }>('GET', `/api/v1/wms/scan?code=${encodeURIComponent(code)}`); setFound(`${t(k(`wms.kind.${r.kind}`))}: ${r.sku ?? r.code} — ${r.name ?? ''}`); })}>{t('wms.lookup')}</button></div>
        {found && <p><strong>{found}</strong></p>}
      </section>
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('wms.putaway')}</h2></div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <SelectField label={t('wms.warehouse')} value={f.wh} onChange={(v) => setF({ ...f, wh: v, from: '' })} options={[{ value: '', label: '—' }, ...(whs.data ?? []).map((w) => ({ value: w.id, label: w.code }))]} />
          <SelectField label={t('mfg.product')} value={f.product} onChange={(v) => setF({ ...f, product: v })} options={[{ value: '', label: '—' }, ...(products.data ?? []).filter((p) => p.type === 'goods').map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))]} />
          <SelectField label={t('wms.fromBin')} value={f.from} onChange={(v) => setF({ ...f, from: v })} options={[{ value: '', label: '—' }, ...mine.map((l) => ({ value: l.id, label: l.code }))]} />
          <TextField label={t('qa.qty')} value={f.qty} onChange={(v) => setF({ ...f, qty: v })} />
        </div>
        {sug.data && <p>{t('wms.suggested')}: {sug.data.length ? sug.data.map((s) => <button key={s.locationId} className="btn btn-small" style={{ marginRight: 6 }} onClick={() => setTo(s.locationId)}>{s.code} · {t(k(`wms.why.${s.reason}`))}</button>) : '—'}</p>}
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <SelectField label={t('wms.toBin')} value={to} onChange={setTo} options={[{ value: '', label: '—' }, ...mine.map((l) => ({ value: l.id, label: l.code }))]} /><TextField label={t('wms.scanBin')} value={f.scan} onChange={(v) => setF({ ...f, scan: v })} />
          <button className="btn btn-primary" disabled={!f.product || !f.from || !to || !f.qty} onClick={() => void act(async () => { await request('POST', '/api/v1/wms/putaway', { productId: f.product, fromLocationId: f.from, toLocationId: to, qty: f.qty, ...(f.scan ? { scanLocation: f.scan } : {}) }); setF({ ...f, qty: '', scan: '' }); })}>{t('wms.moveStock')}</button></div>
      </section>
    </>
  );
}

function SetupTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const whs = useGet<Wh[]>('wms-whs', '/api/v1/inv/warehouses'); const locs = useGet<Loc[]>('wms-locs', '/api/v1/inv/locations');
  const settings = useGet<{ warehouse_id: string; warehouse_code: string; staging_code: string }[]>('wms-set', '/api/v1/wms/settings'); const rules = useGet<{ id: string; warehouse_code: string; sku: string | null; location_code: string; priority: number; max_qty: string | null }[]>('wms-rules', '/api/v1/wms/putaway-rules');
  const products = useGet<{ id: string; sku: string; type: string }[]>('wms-prods', '/api/v1/catalog/products');
  const [s, setS] = useState({ wh: '', loc: '' }); const [r, setR] = useState({ wh: '', product: '', loc: '', priority: '100', max: '' });
  const lo = (w: string) => [{ value: '', label: '—' }, ...(locs.data ?? []).filter((l) => l.warehouse_id === w && l.is_storable).map((l) => ({ value: l.id, label: l.code }))];
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <section className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <div className="panel-head"><h2>{t('wms.staging')}</h2></div>
        <ul>{(settings.data ?? []).map((x) => <li key={x.warehouse_id}>{x.warehouse_code} → <strong>{x.staging_code}</strong></li>)}</ul>
        {can('wms.setup.manage') && <div style={{ display: 'flex', gap: 8, alignItems: 'end' }}><SelectField label={t('wms.warehouse')} value={s.wh} onChange={(v) => setS({ wh: v, loc: '' })} options={[{ value: '', label: '—' }, ...(whs.data ?? []).map((w) => ({ value: w.id, label: w.code }))]} /><SelectField label={t('wms.stagingBin')} value={s.loc} onChange={(v) => setS({ ...s, loc: v })} options={lo(s.wh)} /><button className="btn btn-primary" disabled={!s.wh || !s.loc} onClick={() => void act(() => request('PUT', '/api/v1/wms/settings', { warehouseId: s.wh, stagingLocationId: s.loc }))}>{t('inv.save')}</button></div>}
      </section>
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('wms.rules')}</h2></div>
        <DataTable rows={rules.data ?? []} rowKey={(x) => x.id} exportName="putaway-rules" columns={[
          { id: 'w', header: t('wms.warehouse'), value: (x) => x.warehouse_code }, { id: 'p', header: t('mfg.product'), value: (x) => x.sku ?? '', format: (x) => x.sku ?? t('wms.anyProduct') }, { id: 'l', header: t('wms.bin'), value: (x) => x.location_code }, { id: 'pr', header: t('mnt.priority'), value: (x) => x.priority, align: 'right' }, { id: 'm', header: t('wms.maxQty'), value: (x) => (x.max_qty ? n6(x.max_qty) : 0), format: (x) => (x.max_qty ? String(n6(x.max_qty)) : ''), align: 'right' },
          { id: 'x', header: '', value: () => '', render: (x) => can('wms.setup.manage') ? <button className="btn-link" onClick={() => void act(() => request('DELETE', `/api/v1/wms/putaway-rules/${x.id}`))}>×</button> : null }]} />
        {can('wms.setup.manage') && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8, flexWrap: 'wrap' }}>
          <SelectField label={t('wms.warehouse')} value={r.wh} onChange={(v) => setR({ ...r, wh: v, loc: '' })} options={[{ value: '', label: '—' }, ...(whs.data ?? []).map((w) => ({ value: w.id, label: w.code }))]} />
          <SelectField label={t('mfg.product')} value={r.product} onChange={(v) => setR({ ...r, product: v })} options={[{ value: '', label: t('wms.anyProduct') }, ...(products.data ?? []).filter((p) => p.type === 'goods').map((p) => ({ value: p.id, label: p.sku }))]} />
          <SelectField label={t('wms.bin')} value={r.loc} onChange={(v) => setR({ ...r, loc: v })} options={lo(r.wh)} /><TextField label={t('mnt.priority')} value={r.priority} onChange={(v) => setR({ ...r, priority: v })} /><TextField label={t('wms.maxQty')} value={r.max} onChange={(v) => setR({ ...r, max: v })} />
          <button className="btn btn-primary" disabled={!r.wh || !r.loc} onClick={() => void act(() => request('POST', '/api/v1/wms/putaway-rules', { warehouseId: r.wh, productId: r.product || null, locationId: r.loc, priority: Number(r.priority), maxQty: r.max || null }))}>{t('wms.addRule')}</button></div>}
      </section>
    </>
  );
}

export function Wms() {
  const { t } = useI18n(); const { me } = useSession(); const can = (p: string) => !!me?.permissions.includes(p); const [tab, setTab] = useState<'waves' | 'putaway' | 'setup'>('waves');
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.wms')}</h1></div></div>
      <div className="tabs">
        <button className={`tab${tab === 'waves' ? ' active' : ''}`} onClick={() => setTab('waves')}>{t('wms.waves')}</button>
        {can('wms.floor.operate') && <button className={`tab${tab === 'putaway' ? ' active' : ''}`} onClick={() => setTab('putaway')}>{t('wms.putaway')}</button>}
        {can('wms.setup.read') && <button className={`tab${tab === 'setup' ? ' active' : ''}`} onClick={() => setTab('setup')}>{t('wms.setup')}</button>}
      </div>
      {tab === 'waves' && <WavesTab can={can} />}{tab === 'putaway' && <PutawayTab />}{tab === 'setup' && <SetupTab can={can} />}
    </div>
  );
}
