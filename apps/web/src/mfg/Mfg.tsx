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


interface Order { id: string; number: string; sku: string; product_name: string; product_id: string; quantity: string; qty_good: string; qty_scrap: string; status: string; planned_end: string | null; version: number }
interface OrderDetail extends Order { labor_value: string; overhead_value: string; material_value: string; received_value: string; materials: { id: string; sku: string; name: string; qty_required: string; qty_issued: string; qty_scrapped: string }[]; ops: { id: string; seq: number; name: string; work_center: string; qty_good: string; actual_minutes: string; status: string }[]; outputs: { id: string; sku: string; qty_planned: string; qty_received: string }[]; events: { id: string; kind: string; event_date: string; sku: string | null; qty: string | null; value: string | null; memo: string | null }[] }
interface Loc { id: string; code: string; name: string; warehouse_code: string; is_storable: boolean }
const n6 = (v: string) => Number(v);

function OrderForm({ onClose }: { onClose: () => void }) {
  const { t } = useI18n(); const qc = useQueryClient(); const products = useGet<Product[]>('mfg-products', '/api/v1/catalog/products'); const locs = useGet<Loc[]>('mfg-locs', '/api/v1/inv/locations');
  const boms = useGet<Bom[]>('mfg-active', '/api/v1/mfg/boms?status=active');
  const [f, setF] = useState({ productId: '', quantity: '10', plannedEnd: '', sourceLocationId: '', outputLocationId: '' }); const [bad, setBad] = useState<string | null>(null);
  const making = (boms.data ?? []).map((b) => ({ value: b.product_id, label: `${b.sku} · ${b.product_name}` })); const lopts = [{ value: '', label: '—' }, ...(locs.data ?? []).filter((l) => l.is_storable).map((l) => ({ value: l.id, label: `${l.warehouse_code} · ${l.code}` }))];
  const save = async () => { setBad(null); try { await request('POST', '/api/v1/mfg/orders', { ...f, plannedEnd: f.plannedEnd || null }); void qc.invalidateQueries({ queryKey: ['mfg-orders'] }); onClose(); } catch (e) { setBad(err(e)); } };
  void products;
  return (
    <Modal title={t('mfg.newOrder')} onClose={onClose}>
      {bad && <div className="alert alert-error">{bad}</div>}
      <SelectField label={t('mfg.product')} value={f.productId} onChange={(v) => setF({ ...f, productId: v })} options={[{ value: '', label: '—' }, ...making]} />
      <TextField label={t('mfg.orderQty')} value={f.quantity} onChange={(v) => setF({ ...f, quantity: v })} />
      <TextField label={t('mfg.plannedEnd')} value={f.plannedEnd} onChange={(v) => setF({ ...f, plannedEnd: v })} />
      <SelectField label={t('mfg.sourceLoc')} value={f.sourceLocationId} onChange={(v) => setF({ ...f, sourceLocationId: v })} options={lopts} />
      <SelectField label={t('mfg.outputLoc')} value={f.outputLocationId} onChange={(v) => setF({ ...f, outputLocationId: v })} options={lopts} />
      <button className="btn btn-primary" disabled={!f.productId || !f.sourceLocationId || !f.outputLocationId} onClick={() => void save()}>{t('inv.save')}</button>
    </Modal>
  );
}

function OrdersTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const qc = useQueryClient(); const orders = useGet<Order[]>('mfg-orders', '/api/v1/mfg/orders'); const [form, setForm] = useState(false); const [open, setOpen] = useState<string | null>(null);
  const d = useGet<OrderDetail>('mfg-order', `/api/v1/mfg/orders/${open}`, !!open); const [bad, setBad] = useState<string | null>(null); const [good, setGood] = useState(''); const [scrap, setScrap] = useState(''); const [back, setBack] = useState(true);
  const o = d.data; const base = `/api/v1/mfg/orders/${open}`;
  const act = async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries({ queryKey: ['mfg-orders'] }); await qc.invalidateQueries({ queryKey: ['mfg-order'] }); } catch (e) { setBad(err(e)); } };
  const live = o && (o.status === 'released' || o.status === 'in_progress'); const exec = can('mfg.orders.execute');
  return (
    <>
      {can('mfg.orders.manage') && <div style={{ marginBottom: 8 }}><button className="btn btn-primary" onClick={() => setForm(true)}>{t('mfg.newOrder')}</button></div>}
      <section className="panel" style={{ padding: 16 }}>
        <DataTable rows={orders.data ?? []} rowKey={(r) => r.id} exportName="production-orders" columns={[
          { id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> }, { id: 'p', header: t('mfg.product'), value: (r) => r.sku, format: (r) => `${r.sku} · ${r.product_name}` },
          { id: 'q', header: t('mfg.orderQty'), value: (r) => n6(r.quantity), align: 'right' }, { id: 'g', header: t('mfg.good'), value: (r) => n6(r.qty_good), align: 'right' }, { id: 'e', header: t('mfg.plannedEnd'), value: (r) => r.planned_end ?? '' },
          { id: 's', header: t('hcm.status'), value: (r) => r.status, render: (r) => <span className={`badge${r.status === 'completed' ? ' badge-active' : ''}`}>{t(k(`mfg.os.${r.status}`))}</span> },
        ]} />
      </section>
      {form && <OrderForm onClose={() => setForm(false)} />}
      {open && o && <Modal title={`${o.number} · ${o.sku} × ${n6(o.quantity)}`} onClose={() => setOpen(null)} wide>
        {bad && <div className="alert alert-error">{bad}</div>}
        <p className="muted">{t(k(`mfg.os.${o.status}`))} · {t('mfg.good')} {n6(o.qty_good)} · {t('mfg.scrapQty')} {n6(o.qty_scrap)} · {t('mfg.matValue')} ${money(o.material_value)} · {t('mfg.recValue')} ${money(o.received_value)} · {t('mfg.labor')} ${money(o.labor_value)} · {t('mfg.overhead')} ${money(o.overhead_value)}</p>
        {o.materials.length > 0 && <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('mfg.component')}</th><th style={{ textAlign: 'right' }}>{t('mfg.required')}</th><th style={{ textAlign: 'right' }}>{t('mfg.issued')}</th><th style={{ textAlign: 'right' }}>{t('mfg.scrapQty')}</th><th /></tr></thead>
          <tbody>{o.materials.map((m) => { const left = n6(m.qty_required) - n6(m.qty_issued); return <tr key={m.id}><td>{m.sku} · {m.name}</td><td style={{ textAlign: 'right' }}>{n6(m.qty_required)}</td><td style={{ textAlign: 'right' }}>{n6(m.qty_issued)}</td><td style={{ textAlign: 'right' }}>{n6(m.qty_scrapped)}</td>
            <td>{live && exec && left > 0 && <button className="btn btn-small" onClick={() => void act(() => request('POST', `${base}/issue`, { lines: [{ materialId: m.id, quantity: String(Number(left.toFixed(6))) }] }))}>{t('mfg.issueRest')}</button>}</td></tr>; })}</tbody></table>}
        {o.ops.length > 0 && <><h3>{t('mfg.operations')}</h3><table className="data-table" style={{ width: '100%' }}><tbody>{o.ops.map((x) => <tr key={x.id}><td>{x.seq}</td><td>{x.name}</td><td>{x.work_center}</td><td style={{ textAlign: 'right' }}>{n6(x.qty_good)} / {n6(o.quantity)}</td><td style={{ textAlign: 'right' }}>{n6(x.actual_minutes)} min</td>
          <td>{live && exec && x.status !== 'done' && <button className="btn btn-small" onClick={() => void act(() => request('POST', `${base}/ops/${x.id}/progress`, { goodQuantity: String(n6(o.quantity) - n6(x.qty_good)) }))}>{t('mfg.finishOp')}</button>}</td></tr>)}</tbody></table></>}
        {o.outputs.length > 0 && <p className="muted">{t('mfg.byproducts')}: {o.outputs.map((x) => `${x.sku} ${n6(x.qty_received)}/${n6(x.qty_planned)}`).join(' · ')}</p>}
        {live && exec && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginTop: 8 }}>
          <TextField label={t('mfg.good')} value={good} onChange={setGood} /><TextField label={t('mfg.scrapQty')} value={scrap} onChange={setScrap} />
          <label style={{ display: 'flex', gap: 4 }}><input type="checkbox" checked={back} onChange={(e) => setBack(e.target.checked)} />{t('mfg.backflush')}</label>
          <button className="btn btn-primary" disabled={!good} onClick={() => void act(async () => { await request('POST', `${base}/report`, { goodQuantity: good, ...(scrap ? { scrapQuantity: scrap } : {}), backflush: back }); setGood(''); setScrap(''); })}>{t('mfg.reportOutput')}</button>
          {o.status === 'in_progress' && <button className="btn" onClick={() => void act(() => request('POST', `${base}/complete`))}>{t('mfg.complete')}</button>}
        </div>}
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          {o.status === 'draft' && can('mfg.orders.manage') && <button className="btn btn-primary" onClick={() => void act(() => request('POST', `${base}/release`))}>{t('mfg.release')}</button>}
          {(o.status === 'draft' || o.status === 'released') && can('mfg.orders.manage') && <button className="btn" onClick={() => void act(() => request('POST', `${base}/cancel`))}>{t('mfg.cancelOrder')}</button>}
        </div>
        <h3>{t('mfg.history')}</h3><table className="data-table" style={{ width: '100%' }}><tbody>{o.events.map((e) => <tr key={e.id}><td>{d10(e.event_date)}</td><td>{t(k(`mfg.ev.${e.kind}`))}</td><td>{e.sku ?? ''}</td><td style={{ textAlign: 'right' }}>{e.qty ? n6(e.qty) : ''}</td><td style={{ textAlign: 'right' }}>{e.value ? money(e.value) : ''}</td><td className="muted">{e.memo ?? ''}</td></tr>)}</tbody></table>
      </Modal>}
    </>
  );
}

interface PlanParam { product_id: string; sku: string; name: string; procurement: string; lead_time_days: number; safety_stock: string; lot_min: string; lot_multiple: string; configured: boolean }
interface MpsRow { id: string; sku: string; name: string; due_date: string; quantity: string; note: string | null }
interface RunSummary { id: string; number: string; start_date: string; horizon_days: number; summary: { make: number; buy: number; messages: number } }
interface RunDetail extends RunSummary { items: { id: string; sku: string; name: string; kind: string; quantity: string; due_date: string; release_date: string; status: string; converted_ref: string | null }[]; messages: { id: string; sku: string | null; code: string; message: string }[] }

function ParamsEditor({ onClose }: { onClose: () => void }) {
  const { t } = useI18n(); const qc = useQueryClient(); const rows = useGet<PlanParam[]>('mfg-params', '/api/v1/mfg/mrp/params'); const [bad, setBad] = useState<string | null>(null);
  const save = async (r: PlanParam, patch: Record<string, unknown>) => { setBad(null); try { await request('PUT', `/api/v1/mfg/mrp/params/${r.product_id}`, patch); void qc.invalidateQueries({ queryKey: ['mfg-params'] }); } catch (e) { setBad(err(e)); } };
  return (
    <Modal title={t('mfg.params')} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      <table className="data-table" style={{ width: '100%' }}><thead><tr><th>SKU</th><th>{t('mfg.procurement')}</th><th>{t('mfg.leadTime')}</th><th>{t('mfg.safety')}</th><th>{t('mfg.lotMin')}</th><th>{t('mfg.lotMultiple')}</th></tr></thead>
        <tbody>{(rows.data ?? []).map((r) => <tr key={r.product_id}><td>{r.sku} · {r.name}</td>
          <td><select value={r.procurement} onChange={(e) => void save(r, { procurement: e.target.value })}><option value="make">{t('mfg.make')}</option><option value="buy">{t('mfg.buy')}</option></select></td>
          {(['lead_time_days', 'safety_stock', 'lot_min', 'lot_multiple'] as const).map((f) => <td key={f}><input style={{ width: 80 }} defaultValue={String(Number(r[f]))} onBlur={(e) => { if (e.target.value !== String(Number(r[f]))) void save(r, f === 'lead_time_days' ? { leadTimeDays: Number(e.target.value) } : { [f === 'safety_stock' ? 'safetyStock' : f === 'lot_min' ? 'lotMin' : 'lotMultiple']: e.target.value }); }} /></td>)}</tr>)}</tbody></table>
    </Modal>
  );
}

function PlanningTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const qc = useQueryClient(); const runs = useGet<RunSummary[]>('mfg-runs', '/api/v1/mfg/mrp/runs'); const mps = useGet<MpsRow[]>('mfg-mps', '/api/v1/mfg/mrp/mps'); const products = useGet<Product[]>('mfg-products', '/api/v1/catalog/products'); const locs = useGet<Loc[]>('mfg-locs', '/api/v1/inv/locations');
  const [sel, setSel] = useState<string | null>(null); const id = sel ?? runs.data?.[0]?.id ?? null; const run = useGet<RunDetail>('mfg-run', `/api/v1/mfg/mrp/runs/${id}`, !!id);
  const [horizon, setHorizon] = useState('60'); const [bad, setBad] = useState<string | null>(null); const [params, setParams] = useState(false); const [m, setM] = useState({ productId: '', dueDate: '', quantity: '' }); const [loc, setLoc] = useState('');
  const act = async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); } catch (e) { setBad(err(e)); } };
  const storable = (locs.data ?? []).filter((l) => l.is_storable); const goods = (products.data ?? []).filter((p) => p.type === 'goods');
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginBottom: 12 }}>
        {can('mfg.mrp.run') && <><TextField label={t('mfg.horizon')} value={horizon} onChange={setHorizon} /><button className="btn btn-primary" onClick={() => void act(async () => { const r = await request<RunDetail>('POST', '/api/v1/mfg/mrp/runs', { horizonDays: Number(horizon) }); setSel(r.id); })}>{t('mfg.runMrp')}</button></>}
        {can('mfg.mrp.manage') && <button className="btn" onClick={() => setParams(true)}>{t('mfg.params')}</button>}
        {runs.data && runs.data.length > 1 && <SelectField label={t('mfg.run')} value={id ?? ''} onChange={setSel} options={runs.data.map((r) => ({ value: r.id, label: `${r.number} · ${d10(r.start_date)}` }))} />}
        <SelectField label={t('mfg.convertTo')} value={loc} onChange={setLoc} options={[{ value: '', label: '—' }, ...storable.map((l) => ({ value: l.id, label: `${l.warehouse_code} · ${l.code}` }))]} />
      </div>
      <section className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <div className="panel-head"><h2>{t('mfg.suggestions')}{run.data ? ` · ${run.data.number}` : ''}</h2></div>
        <DataTable rows={run.data?.items ?? []} rowKey={(r) => r.id} exportName="mrp-suggestions" columns={[
          { id: 'k', header: t('mfg.type'), value: (r) => r.kind, format: (r) => t(r.kind === 'make' ? 'mfg.make' : 'mfg.buy') }, { id: 'p', header: t('mfg.product'), value: (r) => r.sku, format: (r) => `${r.sku} · ${r.name}` },
          { id: 'q', header: t('mfg.orderQty'), value: (r) => n6(r.quantity), align: 'right' }, { id: 'r', header: t('mfg.releaseOn'), value: (r) => r.release_date, format: (r) => d10(r.release_date) }, { id: 'd', header: t('mfg.dueOn'), value: (r) => r.due_date, format: (r) => d10(r.due_date) },
          { id: 's', header: t('hcm.status'), value: (r) => r.status, render: (r) => r.status === 'proposed' && can('mfg.mrp.manage') ? <span><button className="btn btn-small" disabled={r.kind === 'make' && !loc} onClick={() => void act(() => request('POST', `/api/v1/mfg/mrp/items/${r.id}/convert`, r.kind === 'make' ? { sourceLocationId: loc, outputLocationId: loc } : {}))}>{r.kind === 'make' ? t('mfg.createOrder') : t('mfg.createReq')}</button> <button className="btn-link" onClick={() => void act(() => request('POST', `/api/v1/mfg/mrp/items/${r.id}/dismiss`))}>{t('mfg.dismiss')}</button></span> : <span className="muted">{r.converted_ref ?? t(k(`mfg.is.${r.status}`))}</span> },
        ]} />
        {run.data && run.data.messages.length > 0 && <><h3>{t('mfg.messages')}</h3><ul>{run.data.messages.map((m2) => <li key={m2.id}><strong>{m2.sku}</strong> · {t(k(`mfg.msg.${m2.code}`))} — <span className="muted">{m2.message}</span></li>)}</ul></>}
      </section>
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('mfg.mps')}</h2></div>
        <DataTable rows={mps.data ?? []} rowKey={(r) => r.id} exportName="mps" columns={[
          { id: 'd', header: t('mfg.dueOn'), value: (r) => r.due_date, format: (r) => d10(r.due_date) }, { id: 'p', header: t('mfg.product'), value: (r) => r.sku, format: (r) => `${r.sku} · ${r.name}` }, { id: 'q', header: t('mfg.orderQty'), value: (r) => n6(r.quantity), align: 'right' },
          { id: 'x', header: '', value: () => '', render: (r) => can('mfg.mrp.manage') ? <button className="btn-link" onClick={() => void act(() => request('DELETE', `/api/v1/mfg/mrp/mps/${r.id}`))}>×</button> : null },
        ]} />
        {can('mfg.mrp.manage') && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8, flexWrap: 'wrap' }}>
          <SelectField label={t('mfg.product')} value={m.productId} onChange={(v) => setM({ ...m, productId: v })} options={[{ value: '', label: '—' }, ...goods.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))]} /><TextField label={t('mfg.dueOn')} value={m.dueDate} onChange={(v) => setM({ ...m, dueDate: v })} /><TextField label={t('mfg.orderQty')} value={m.quantity} onChange={(v) => setM({ ...m, quantity: v })} />
          <button className="btn btn-primary" disabled={!m.productId || !m.dueDate || !m.quantity} onClick={() => void act(async () => { await request('POST', '/api/v1/mfg/mrp/mps', m); setM({ productId: '', dueDate: '', quantity: '' }); })}>{t('mfg.addMps')}</button></div>}
      </section>
      {params && <ParamsEditor onClose={() => setParams(false)} />}
    </>
  );
}

interface CapResult { jobs: { id: string; label: string; start: string; end: string; dueDate: string; late: boolean; lateDays: number; unscheduled: boolean }[]; load: { workCenter: string; date: string; minutes: number; capacity: number }[]; overloaded: unknown[] }
function CapacityTab() {
  const { t } = useI18n(); const runs = useGet<RunSummary[]>('mfg-runs', '/api/v1/mfg/mrp/runs'); const [mode, setMode] = useState('infinite'); const [withRun, setWithRun] = useState(true);
  const runId = withRun ? runs.data?.[0]?.id : undefined; const cap = useGet<CapResult>('mfg-cap', `/api/v1/mfg/mrp/capacity?mode=${mode}&days=21${runId ? `&runId=${runId}` : ''}`);
  const dates = [...new Set((cap.data?.load ?? []).map((l) => l.date))].sort(); const wcs = [...new Set((cap.data?.load ?? []).map((l) => l.workCenter))];
  const cell = (wc: string, d: string) => (cap.data?.load ?? []).find((l) => l.workCenter === wc && l.date === d);
  return (
    <>
      <div style={{ display: 'flex', gap: 12, alignItems: 'end', marginBottom: 12 }}>
        <SelectField label={t('mfg.capMode')} value={mode} onChange={setMode} options={[{ value: 'infinite', label: t('mfg.infinite') }, { value: 'finite', label: t('mfg.finite') }]} />
        <label style={{ display: 'flex', gap: 4 }}><input type="checkbox" checked={withRun} onChange={(e) => setWithRun(e.target.checked)} />{t('mfg.includeMrp')}</label>
      </div>
      <section className="panel" style={{ padding: 16, marginBottom: 16, overflowX: 'auto' }}>
        <div className="panel-head"><h2>{t('mfg.load')}</h2></div>
        <table className="data-table"><thead><tr><th>{t('mfg.workCenter')}</th>{dates.map((d) => <th key={d} style={{ textAlign: 'right' }}>{d.slice(5)}</th>)}</tr></thead>
          <tbody>{wcs.map((w) => <tr key={w}><td>{w}</td>{dates.map((d) => { const c = cell(w, d); const pct = c ? Math.round((c.minutes / c.capacity) * 100) : 0; return <td key={d} style={{ textAlign: 'right', color: pct > 100 ? '#a1262b' : undefined, fontWeight: pct > 100 ? 600 : undefined }}>{c ? `${pct}%` : ''}</td>; })}</tr>)}</tbody></table>
      </section>
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('mfg.jobs')}</h2></div>
        <DataTable rows={cap.data?.jobs ?? []} rowKey={(j) => j.id} exportName="capacity-jobs" columns={[
          { id: 'l', header: t('mfg.job'), value: (j) => j.label }, { id: 's', header: t('mfg.start'), value: (j) => j.start, format: (j) => d10(j.start) }, { id: 'e', header: t('mfg.end'), value: (j) => j.end, format: (j) => d10(j.end) }, { id: 'd', header: t('mfg.dueOn'), value: (j) => j.dueDate, format: (j) => d10(j.dueDate) },
          { id: 'x', header: t('hcm.status'), value: (j) => j.lateDays, render: (j) => <span className={`badge${j.late || j.unscheduled ? '' : ' badge-active'}`}>{j.unscheduled ? t('mfg.noCapacity') : j.late ? `+${j.lateDays} ${t('tl.days')}` : t('mfg.onTime')}</span> },
        ]} />
      </section>
    </>
  );
}

interface CostRep { number: string; goodQuantity: string; standard: { material: string; labor: string; overhead: string; total: string }; actual: { material: string; labor: string; overhead: string; total: string; unit: string | null }; variance: { material: string; usage: string; priceMix: string; labor: string; overhead: string; total: string }; minutes: { actual: string; standard: string }; sku?: string }
interface CostSettings { wipAccountId: string | null; laborAppliedAccountId: string | null; overheadAppliedAccountId: string | null; varianceAccountId: string | null }
const vcls = (v: string) => (Number(v) > 0 ? '#a1262b' : Number(v) < 0 ? '#1d6b3a' : undefined);

function CostSettingsForm({ onClose }: { onClose: () => void }) {
  const { t } = useI18n(); const qc = useQueryClient(); const s = useGet<CostSettings>('mfg-cs', '/api/v1/mfg/orders/settings'); const accts = useGet<{ id: string; code: string; name: string; type: string; is_postable: boolean }[]>('mfg-accts', '/api/v1/gl/accounts');
  const [bad, setBad] = useState<string | null>(null);
  const save = async (patch: Partial<CostSettings>) => { setBad(null); try { await request('PUT', '/api/v1/mfg/orders/settings', patch); void qc.invalidateQueries({ queryKey: ['mfg-cs'] }); } catch (e) { setBad(err(e)); } };
  const opts = (types: string[]) => [{ value: '', label: '—' }, ...(accts.data ?? []).filter((a) => a.is_postable && types.includes(a.type)).map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))];
  const f = (key: keyof CostSettings, label: string, types: string[]) => <SelectField label={label} value={s.data?.[key] ?? ''} onChange={(v) => void save({ [key]: v || null })} options={opts(types)} />;
  return (
    <Modal title={t('mfg.costAccounts')} onClose={onClose}>
      {bad && <div className="alert alert-error">{bad}</div>}
      {f('wipAccountId', t('mfg.acctWip'), ['asset'])}{f('laborAppliedAccountId', t('mfg.acctLabor'), ['expense', 'liability', 'asset'])}{f('overheadAppliedAccountId', t('mfg.acctOverhead'), ['expense', 'liability', 'asset'])}{f('varianceAccountId', t('mfg.acctVariance'), ['expense'])}
    </Modal>
  );
}

function CostingTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const rows = useGet<CostRep[]>('mfg-var', '/api/v1/mfg/costing/variances'); const boms = useGet<Bom[]>('mfg-active', '/api/v1/mfg/boms?status=active'); const [pid, setPid] = useState(''); const [cfg, setCfg] = useState(false);
  const roll = useGet<{ material: string; labor: string; overhead: string; total: string; missing: string[]; lines: { componentId: string; quantity: string; unitCost: string; cost: string; rolled: boolean }[] }>('mfg-roll', `/api/v1/mfg/costing/rollup/${pid}`, !!pid);
  const names = new Map((boms.data ?? []).map((b) => [b.product_id, b.sku]));
  return (
    <>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginBottom: 12 }}>
        <SelectField label={t('mfg.stdCost')} value={pid} onChange={setPid} options={[{ value: '', label: '—' }, ...(boms.data ?? []).map((b) => ({ value: b.product_id, label: `${b.sku} · ${b.product_name}` }))]} />
        {can('mfg.orders.manage') && <button className="btn" onClick={() => setCfg(true)}>{t('mfg.costAccounts')}</button>}
      </div>
      {roll.data && <section className="panel" style={{ padding: 16, marginBottom: 16 }}>
        <div className="panel-head"><h2>{t('mfg.stdCost')} · {names.get(pid)}</h2></div>
        <p>{t('mfg.material')} ${money(roll.data.material)} · {t('mfg.labor')} ${money(roll.data.labor)} · {t('mfg.overhead')} ${money(roll.data.overhead)} · <strong>{t('mfg.total')} ${money(roll.data.total)}</strong></p>
        {roll.data.missing.length > 0 && <div className="alert alert-error">{t('mfg.missingCost')}</div>}
        <DataTable rows={roll.data.lines} rowKey={(l) => l.componentId} exportName="cost-rollup" columns={[{ id: 'c', header: t('mfg.component'), value: (l) => names.get(l.componentId) ?? l.componentId.slice(0, 8) }, { id: 'q', header: t('mfg.orderQty'), value: (l) => n6(l.quantity), align: 'right' }, { id: 'u', header: t('mfg.unitCost'), value: (l) => n6(l.unitCost), format: (l) => money(l.unitCost), align: 'right' }, { id: 'x', header: t('mfg.total'), value: (l) => n6(l.cost), format: (l) => money(l.cost), align: 'right' }]} />
      </section>}
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('mfg.variances')}</h2></div>
        <DataTable rows={rows.data ?? []} rowKey={(r) => r.number} exportName="production-variances" columns={[
          { id: 'n', header: t('mfg.order'), value: (r) => r.number }, { id: 's', header: t('mfg.product'), value: (r) => r.sku ?? '' }, { id: 'g', header: t('mfg.good'), value: (r) => n6(r.goodQuantity), align: 'right' },
          { id: 'st', header: t('mfg.standard'), value: (r) => n6(r.standard.total), format: (r) => money(r.standard.total), align: 'right' }, { id: 'ac', header: t('mfg.actual'), value: (r) => n6(r.actual.total), format: (r) => money(r.actual.total), align: 'right' },
          { id: 'um', header: t('mfg.vUsage'), value: (r) => n6(r.variance.usage), render: (r) => <span style={{ color: vcls(r.variance.usage) }}>{money(r.variance.usage)}</span>, align: 'right' },
          { id: 'pm', header: t('mfg.vPrice'), value: (r) => n6(r.variance.priceMix), render: (r) => <span style={{ color: vcls(r.variance.priceMix) }}>{money(r.variance.priceMix)}</span>, align: 'right' },
          { id: 'lv', header: t('mfg.vLabor'), value: (r) => n6(r.variance.labor), render: (r) => <span style={{ color: vcls(r.variance.labor) }}>{money(r.variance.labor)}</span>, align: 'right' },
          { id: 'ov', header: t('mfg.vOverhead'), value: (r) => n6(r.variance.overhead), render: (r) => <span style={{ color: vcls(r.variance.overhead) }}>{money(r.variance.overhead)}</span>, align: 'right' },
          { id: 'tv', header: t('mfg.vTotal'), value: (r) => n6(r.variance.total), render: (r) => <strong style={{ color: vcls(r.variance.total) }}>{money(r.variance.total)}</strong>, align: 'right' },
        ]} />
        <p className="muted">{t('mfg.varNote')}</p>
      </section>
      {cfg && <CostSettingsForm onClose={() => setCfg(false)} />}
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
  const { t } = useI18n(); const { me } = useSession(); const can = (p: string) => !!me?.permissions.includes(p); const [tab, setTab] = useState<'boms' | 'routings' | 'wc' | 'orders' | 'plan' | 'cap' | 'cost'>(can('mfg.orders.read') ? 'orders' : 'boms');
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.mfg')}</h1></div></div>
      <div className="tabs">{can('mfg.orders.read') && <button className={`tab${tab === 'orders' ? ' active' : ''}`} onClick={() => setTab('orders')}>{t('mfg.orders')}</button>}{can('mfg.mrp.read') && <><button className={`tab${tab === 'plan' ? ' active' : ''}`} onClick={() => setTab('plan')}>{t('mfg.planning')}</button><button className={`tab${tab === 'cap' ? ' active' : ''}`} onClick={() => setTab('cap')}>{t('mfg.capacity2')}</button></>}{can('mfg.costing.read') && <button className={`tab${tab === 'cost' ? ' active' : ''}`} onClick={() => setTab('cost')}>{t('mfg.costing')}</button>}<button className={`tab${tab === 'boms' ? ' active' : ''}`} onClick={() => setTab('boms')}>{t('mfg.boms')}</button><button className={`tab${tab === 'routings' ? ' active' : ''}`} onClick={() => setTab('routings')}>{t('mfg.routings')}</button><button className={`tab${tab === 'wc' ? ' active' : ''}`} onClick={() => setTab('wc')}>{t('mfg.workCenters')}</button></div>
      {tab === 'orders' && <OrdersTab can={can} />}{tab === 'plan' && <PlanningTab can={can} />}{tab === 'cap' && <CapacityTab />}{tab === 'cost' && <CostingTab can={can} />}{tab === 'boms' && <BomsTab can={can} />}{tab === 'routings' && <RoutingsTab can={can} />}{tab === 'wc' && <WorkCentersTab can={can} />}
    </>
  );
}
