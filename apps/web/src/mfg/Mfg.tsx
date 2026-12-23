import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal, money } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const err = (e: unknown) => (e as Error).message;
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };

interface Product { id: string; sku: string; name: string; type: string }
interface Bom { id: string; sku: string; product_name: string; product_id: string; version_no: number; status: string; line_count: number; effective_from: string | null; description: string | null; base_quantity: string; routing_id: string | null; version: number; lines?: { id: string; component_id: string; component_sku: string; component_name: string; quantity: string; scrap_pct: string; phantom: boolean }[] }
interface Node { productId: string; sku?: string; name?: string; quantity: string; level: number; phantom: boolean; children: Node[] }
interface Explosion { tree: Node; requirements: { productId: string; sku?: string; name?: string; quantity: string }[]; routing: { totalMinutes: string; conversionCost: string } | null }
interface WorkCenter { id: string; code: string; name: string; capacity_hours_day: string; efficiency_pct: string; labor_rate_hour: string; overhead_rate_hour: string; status: string; version: number }
interface Routing { id: string; sku: string; product_name: string; product_id: string; version_no: number; status: string; op_count: number; ops?: { id: string; seq: number; name: string; work_center_id: string; work_center_code: string; setup_minutes: string; run_minutes: string }[] }

function Tree({ n }: { n: Node }) {
  return <li style={{ listStyle: 'none', marginLeft: n.level ? 18 : 0 }}><span>{n.level ? '└ ' : ''}<strong>{n.sku ?? n.productId}</strong> {n.name} <span className="muted">× {n.quantity}{n.phantom ? ' ⟲' : ''}</span></span>{n.children.length > 0 && <ul style={{ margin: 0, padding: 0 }}>{n.children.map((c, i) => <Tree key={i} n={c} />)}</ul>}</li>;
}

function BomForm({ products, existing, onClose }: { products: Product[]; existing?: Bom; onClose: () => void }) {
  const { t } = useI18n(); const qc = useQueryClient(); const goods = products.filter((p) => p.type === 'goods'); const [bad, setBad] = useState<string | null>(null);
  const [productId, setProductId] = useState(existing?.product_id ?? goods[0]?.id ?? ''); const [base, setBase] = useState(existing?.base_quantity.replace(/\.?0+$/, '') ?? '1'); const [desc, setDesc] = useState(existing?.description ?? '');
  const [lines, setLines] = useState<{ componentId: string; quantity: string; scrapPct: string; phantom: boolean }[]>(existing?.lines?.map((l) => ({ componentId: l.component_id, quantity: l.quantity.replace(/\.?0+$/, ''), scrapPct: l.scrap_pct.replace(/\.?0+$/, '') || '0', phantom: l.phantom })) ?? [{ componentId: goods[1]?.id ?? '', quantity: '1', scrapPct: '0', phantom: false }]);
  const set = (i: number, patch: Partial<(typeof lines)[number]>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const save = async () => {
    setBad(null);
    try {
      const body = { description: desc || null, baseQuantity: base, lines: lines.map((l) => ({ ...l, scrapPct: l.scrapPct || '0' })) };
      if (existing) await request('PUT', `/api/v1/mfg/boms/${existing.id}`, { ...body, version: existing.version }); else await request('POST', '/api/v1/mfg/boms', { ...body, productId });
      void qc.invalidateQueries({ queryKey: ['mfg-boms'] }); onClose();
    } catch (e) { setBad(err(e)); }
  };
  const opts = goods.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }));
  return (
    <Modal title={existing ? `${existing.sku} v${existing.version_no}` : t('mfg.newBom')} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      {!existing && <SelectField label={t('mfg.product')} value={productId} onChange={setProductId} options={opts} />}
      <div style={{ display: 'flex', gap: 8 }}><TextField label={t('mfg.baseQty')} value={base} onChange={setBase} /><TextField label={t('ex.description')} value={desc} onChange={setDesc} /></div>
      <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('mfg.component')}</th><th>{t('mfg.qtyPer')}</th><th>{t('mfg.scrap')}</th><th>{t('mfg.phantom')}</th><th /></tr></thead>
        <tbody>{lines.map((l, i) => <tr key={i}><td><select value={l.componentId} onChange={(e) => set(i, { componentId: e.target.value })}><option value="" />{opts.filter((o) => o.value !== productId).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></td>
          <td><input style={{ width: 90 }} value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} /></td><td><input style={{ width: 60 }} value={l.scrapPct} onChange={(e) => set(i, { scrapPct: e.target.value })} /></td>
          <td><input type="checkbox" checked={l.phantom} onChange={(e) => set(i, { phantom: e.target.checked })} /></td><td><button className="btn-link" onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button></td></tr>)}</tbody></table>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><button className="btn" onClick={() => setLines([...lines, { componentId: '', quantity: '1', scrapPct: '0', phantom: false }])}>{t('ex.addLine')}</button><button className="btn btn-primary" onClick={() => void save()}>{t('inv.save')}</button></div>
    </Modal>
  );
}

function BomsTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const qc = useQueryClient(); const boms = useGet<Bom[]>('mfg-boms', '/api/v1/mfg/boms'); const products = useGet<Product[]>('mfg-products', '/api/v1/catalog/products');
  const [form, setForm] = useState<Bom | 'new' | null>(null); const [open, setOpen] = useState<Bom | null>(null); const [qty, setQty] = useState('1'); const [bad, setBad] = useState<string | null>(null);
  const detail = useGet<Bom>('mfg-bom', `/api/v1/mfg/boms/${open?.id}`, !!open); const ex = useGet<Explosion>('mfg-explode', `/api/v1/mfg/boms/explode?productId=${open?.product_id}&quantity=${qty || 1}`, open?.status === 'active');
  const act = async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); setOpen(null); } catch (e) { setBad(err(e)); } };
  const d = detail.data;
  return (
    <>
      {can('mfg.bom.manage') && <div style={{ marginBottom: 8 }}><button className="btn btn-primary" onClick={() => setForm('new')}>{t('mfg.newBom')}</button></div>}
      <section className="panel" style={{ padding: 16 }}>
        <DataTable rows={boms.data ?? []} rowKey={(b) => b.id} exportName="boms" columns={[
          { id: 'sku', header: 'SKU', value: (b) => b.sku, render: (b) => <button className="btn-link" onClick={() => setOpen(b)}>{b.sku}</button> }, { id: 'n', header: t('hcm.name'), value: (b) => b.product_name }, { id: 'v', header: t('mfg.version'), value: (b) => b.version_no, format: (b) => `v${b.version_no}` },
          { id: 'l', header: t('mfg.components'), value: (b) => b.line_count, align: 'right' }, { id: 'f', header: t('mfg.effective'), value: (b) => b.effective_from ?? '' }, { id: 's', header: t('hcm.status'), value: (b) => b.status, render: (b) => <span className={`badge${b.status === 'active' ? ' badge-active' : ''}`}>{t(k(`mfg.st.${b.status}`))}</span> },
        ]} />
      </section>
      {form && products.data && <BomForm products={products.data} existing={form === 'new' ? undefined : (d ?? undefined)} onClose={() => setForm(null)} />}
      {open && d && !form && <Modal title={`${d.sku} · ${d.product_name} · v${d.version_no}`} onClose={() => setOpen(null)} wide>
        {bad && <div className="alert alert-error">{bad}</div>}
        <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('mfg.component')}</th><th style={{ textAlign: 'right' }}>{t('mfg.qtyPer')}</th><th style={{ textAlign: 'right' }}>{t('mfg.scrap')}</th></tr></thead>
          <tbody>{(d.lines ?? []).map((l) => <tr key={l.id}><td>{l.component_sku} · {l.component_name}{l.phantom ? ' ⟲' : ''}</td><td style={{ textAlign: 'right' }}>{Number(l.quantity)}</td><td style={{ textAlign: 'right' }}>{Number(l.scrap_pct)}%</td></tr>)}</tbody></table>
        {open.status === 'active' && ex.data && <div style={{ marginTop: 12 }}>
          <TextField label={t('mfg.explodeQty')} value={qty} onChange={setQty} />
          <h3>{t('mfg.structure')}</h3><ul style={{ padding: 0 }}><Tree n={ex.data.tree} /></ul>
          <h3>{t('mfg.requirements')}</h3><table className="data-table" style={{ width: '100%' }}><tbody>{ex.data.requirements.map((r) => <tr key={r.productId}><td>{r.sku} · {r.name}</td><td style={{ textAlign: 'right' }}>{Number(r.quantity)}</td></tr>)}</tbody></table>
          {ex.data.routing && <p className="muted">{t('mfg.routingLoad')}: {ex.data.routing.totalMinutes} min · ${money(ex.data.routing.conversionCost)}</p>}
        </div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          {d.status === 'draft' && can('mfg.bom.manage') && <><button className="btn" onClick={() => setForm(d)}>{t('ex.edit')}</button><button className="btn" onClick={() => void act(() => request('DELETE', `/api/v1/mfg/boms/${d.id}`))}>{t('mfg.discard')}</button></>}
          {d.status === 'draft' && can('mfg.bom.release') && <button className="btn btn-primary" onClick={() => void act(() => request('POST', `/api/v1/mfg/boms/${d.id}/release`, { version: d.version }))}>{t('mfg.release')}</button>}
          {d.status !== 'draft' && can('mfg.bom.manage') && <button className="btn" onClick={() => void act(() => request('POST', `/api/v1/mfg/boms/${d.id}/new-version`))}>{t('mfg.newVersion')}</button>}
          {d.status === 'active' && can('mfg.bom.release') && <button className="btn" onClick={() => void act(() => request('POST', `/api/v1/mfg/boms/${d.id}/retire`))}>{t('mfg.retire')}</button>}
        </div>
      </Modal>}
    </>
  );
}

function RoutingsTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const qc = useQueryClient(); const rs = useGet<Routing[]>('mfg-routings', '/api/v1/mfg/routings'); const products = useGet<Product[]>('mfg-products', '/api/v1/catalog/products'); const wcs = useGet<WorkCenter[]>('mfg-wcs', '/api/v1/mfg/work-centers');
  const [open, setOpen] = useState<string | null>(null); const d = useGet<Routing>('mfg-routing', `/api/v1/mfg/routings/${open}`, !!open);
  const [adding, setAdding] = useState(false); const [productId, setProductId] = useState(''); const [ops, setOps] = useState([{ seq: 10, name: '', workCenterId: '', setupMinutes: '0', runMinutes: '1' }]); const [bad, setBad] = useState<string | null>(null);
  const save = async () => { setBad(null); try { await request('POST', '/api/v1/mfg/routings', { productId, ops: ops.map((o) => ({ ...o, workCenterId: o.workCenterId })) }); setAdding(false); void qc.invalidateQueries({ queryKey: ['mfg-routings'] }); } catch (e) { setBad(err(e)); } };
  const goods = (products.data ?? []).filter((p) => p.type === 'goods'); const setOp = (i: number, patch: Partial<(typeof ops)[number]>) => setOps(ops.map((o, j) => (j === i ? { ...o, ...patch } : o)));
  return (
    <>
      {can('mfg.routing.manage') && <div style={{ marginBottom: 8 }}><button className="btn btn-primary" onClick={() => { setAdding(true); setProductId(goods[0]?.id ?? ''); }}>{t('mfg.newRouting')}</button></div>}
      <section className="panel" style={{ padding: 16 }}>
        <DataTable rows={rs.data ?? []} rowKey={(r) => r.id} exportName="routings" columns={[
          { id: 'sku', header: 'SKU', value: (r) => r.sku, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.sku}</button> }, { id: 'n', header: t('hcm.name'), value: (r) => r.product_name }, { id: 'v', header: t('mfg.version'), value: (r) => r.version_no, format: (r) => `v${r.version_no}` },
          { id: 'o', header: t('mfg.operations'), value: (r) => r.op_count, align: 'right' }, { id: 's', header: t('hcm.status'), value: (r) => r.status, render: (r) => <span className={`badge${r.status === 'active' ? ' badge-active' : ''}`}>{t(k(`mfg.st.${r.status}`))}</span> },
        ]} />
      </section>
      {open && d.data && <Modal title={`${d.data.sku} · v${d.data.version_no}`} onClose={() => setOpen(null)} wide>
        <table className="data-table" style={{ width: '100%' }}><thead><tr><th>#</th><th>{t('mfg.operation')}</th><th>{t('mfg.workCenter')}</th><th style={{ textAlign: 'right' }}>{t('mfg.setup')}</th><th style={{ textAlign: 'right' }}>{t('mfg.run')}</th></tr></thead>
          <tbody>{(d.data.ops ?? []).map((o) => <tr key={o.id}><td>{o.seq}</td><td>{o.name}</td><td>{o.work_center_code}</td><td style={{ textAlign: 'right' }}>{Number(o.setup_minutes)}</td><td style={{ textAlign: 'right' }}>{Number(o.run_minutes)}</td></tr>)}</tbody></table>
        {d.data.status === 'draft' && can('mfg.bom.release') && <button className="btn btn-primary" style={{ marginTop: 12 }} onClick={() => { void request('POST', `/api/v1/mfg/routings/${d.data!.id}/release`).then(() => { void qc.invalidateQueries(); setOpen(null); }); }}>{t('mfg.release')}</button>}
      </Modal>}
      {adding && <Modal title={t('mfg.newRouting')} onClose={() => setAdding(false)} wide>
        {bad && <div className="alert alert-error">{bad}</div>}
        <SelectField label={t('mfg.product')} value={productId} onChange={setProductId} options={goods.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))} />
        <table className="data-table" style={{ width: '100%' }}><thead><tr><th>#</th><th>{t('mfg.operation')}</th><th>{t('mfg.workCenter')}</th><th>{t('mfg.setup')}</th><th>{t('mfg.run')}</th></tr></thead>
          <tbody>{ops.map((o, i) => <tr key={i}><td><input style={{ width: 50 }} value={o.seq} onChange={(e) => setOp(i, { seq: Number(e.target.value) })} /></td><td><input value={o.name} onChange={(e) => setOp(i, { name: e.target.value })} /></td>
            <td><select value={o.workCenterId} onChange={(e) => setOp(i, { workCenterId: e.target.value })}><option value="" />{(wcs.data ?? []).filter((w) => w.status === 'active').map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}</select></td>
            <td><input style={{ width: 70 }} value={o.setupMinutes} onChange={(e) => setOp(i, { setupMinutes: e.target.value })} /></td><td><input style={{ width: 70 }} value={o.runMinutes} onChange={(e) => setOp(i, { runMinutes: e.target.value })} /></td></tr>)}</tbody></table>
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><button className="btn" onClick={() => setOps([...ops, { seq: (ops.at(-1)?.seq ?? 0) + 10, name: '', workCenterId: '', setupMinutes: '0', runMinutes: '1' }])}>{t('ex.addLine')}</button><button className="btn btn-primary" onClick={() => void save()}>{t('inv.save')}</button></div>
      </Modal>}
    </>
  );
}

function WorkCentersTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const qc = useQueryClient(); const wcs = useGet<WorkCenter[]>('mfg-wcs', '/api/v1/mfg/work-centers'); const [bad, setBad] = useState<string | null>(null);
  const [f, setF] = useState({ code: '', name: '', capacityHoursDay: '8', efficiencyPct: '100', laborRateHour: '0', overheadRateHour: '0' });
  const add = async () => { setBad(null); try { await request('POST', '/api/v1/mfg/work-centers', f); setF({ ...f, code: '', name: '' }); void qc.invalidateQueries({ queryKey: ['mfg-wcs'] }); } catch (e) { setBad(err(e)); } };
  return (
    <section className="panel" style={{ padding: 16 }}>
      {bad && <div className="alert alert-error">{bad}</div>}
      <DataTable rows={wcs.data ?? []} rowKey={(w) => w.id} exportName="work-centers" columns={[
        { id: 'c', header: t('hcm.code'), value: (w) => w.code }, { id: 'n', header: t('hcm.name'), value: (w) => w.name }, { id: 'cap', header: t('mfg.capacity'), value: (w) => Number(w.capacity_hours_day), align: 'right' }, { id: 'e', header: t('mfg.efficiency'), value: (w) => Number(w.efficiency_pct), format: (w) => `${Number(w.efficiency_pct)}%`, align: 'right' },
        { id: 'l', header: t('mfg.laborRate'), value: (w) => Number(w.labor_rate_hour), format: (w) => money(w.labor_rate_hour), align: 'right' }, { id: 'o', header: t('mfg.overheadRate'), value: (w) => Number(w.overhead_rate_hour), format: (w) => money(w.overhead_rate_hour), align: 'right' },
      ]} />
      {can('mfg.workcenters.manage') && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginTop: 12 }}>
        <TextField label={t('hcm.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} /><TextField label={t('hcm.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} /><TextField label={t('mfg.capacity')} value={f.capacityHoursDay} onChange={(v) => setF({ ...f, capacityHoursDay: v })} /><TextField label={t('mfg.efficiency')} value={f.efficiencyPct} onChange={(v) => setF({ ...f, efficiencyPct: v })} /><TextField label={t('mfg.laborRate')} value={f.laborRateHour} onChange={(v) => setF({ ...f, laborRateHour: v })} /><TextField label={t('mfg.overheadRate')} value={f.overheadRateHour} onChange={(v) => setF({ ...f, overheadRateHour: v })} />
        <button className="btn btn-primary" disabled={!f.code || !f.name} onClick={() => void add()}>{t('inv.save')}</button></div>}
    </section>
  );
}

export function Mfg() {
  const { t } = useI18n(); const { me } = useSession(); const can = (p: string) => !!me?.permissions.includes(p); const [tab, setTab] = useState<'boms' | 'routings' | 'wc'>('boms');
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.mfg')}</h1></div></div>
      <div className="tabs"><button className={`tab${tab === 'boms' ? ' active' : ''}`} onClick={() => setTab('boms')}>{t('mfg.boms')}</button><button className={`tab${tab === 'routings' ? ' active' : ''}`} onClick={() => setTab('routings')}>{t('mfg.routings')}</button><button className={`tab${tab === 'wc' ? ' active' : ''}`} onClick={() => setTab('wc')}>{t('mfg.workCenters')}</button></div>
      {tab === 'boms' && <BomsTab can={can} />}{tab === 'routings' && <RoutingsTab can={can} />}{tab === 'wc' && <WorkCentersTab can={can} />}
    </>
  );
}
