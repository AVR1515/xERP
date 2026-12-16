import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { CheckField, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';

interface Warehouse { id: string; code: string; name: string; allow_negative: boolean; is_transit: boolean; status: string; location_count: number; version: number }
interface Location { id: string; warehouse_id: string; warehouse_code: string; code: string; name: string; kind: string; status: string }
interface Level { lot_no: string | null; expiry_date: string | null; product_id: string; sku: string; product_name: string; location_id: string; location_code: string; warehouse_code: string; is_transit: boolean; qty: string; uom: string }
interface Move { lot_no: string | null; id: string; move_no: string; move_date: string; movement_type: string; sku: string; product_name: string; warehouse_code: string; location_code: string; qty: string; memo: string | null }
interface MovementType { code: string; name: string; direction: string; status: string }
interface Transfer { id: string; number: string; status: string; from_warehouse: string; to_warehouse: string; memo: string | null; line_count: number; created_at: string }
interface TransferDetail extends Transfer { lines: { id: string; sku: string; product_name: string; qty: string; received_qty: string; from_location: string; to_location: string }[] }
interface Product { id: string; sku: string; name: string; type: string }
interface Lot { id: string; product_id: string; sku: string; product_name: string; lot_no: string; mfg_date: string | null; expiry_date: string | null; status: string; on_hand: string; days_to_expiry: number | null }
interface Tracking { product_id: string; sku: string; name: string; tracking: string; requires_expiry: boolean; shelf_life_days: number | null }
interface TraceMove { id: string; move_no: string; move_date: string; movement_type: string; qty: string; warehouse_code: string; location_code: string; memo: string | null }
interface Trace { lot: Lot; stock: { warehouse_code: string; location_code: string; qty: string }[]; serials: { id: string; serial_no: string; status: string; location_code: string | null }[]; receivedFrom: TraceMove[]; sentTo: TraceMove[]; moves: TraceMove[] }
const d10 = (v: string | null) => (v ? v.slice(0, 10) : '—');

const qty = (v: string | number) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 6 });
const today = () => new Date().toISOString().slice(0, 10);

export function Inventory() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'stock' | 'availability' | 'counts' | 'valuation' | 'accounting' | 'lots' | 'moves' | 'transfers' | 'warehouses'>('stock');
  const tabs = [['stock', 'inv.tab.stock'], ['availability', 'inv.tab.availability'], ['counts', 'inv.tab.counts'], ['valuation', 'inv.tab.valuation'], ['accounting', 'inv.tab.accounting'], ['lots', 'inv.tab.lots'], ['moves', 'inv.tab.moves'], ['transfers', 'inv.tab.transfers'], ['warehouses', 'inv.tab.warehouses']] as const;
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.inv')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, k]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(k)}</button>)}</div>
      {tab === 'stock' && <Stock />}
      {tab === 'availability' && <Availability />}
      {tab === 'counts' && <Counts />}
      {tab === 'valuation' && <Valuation />}
      {tab === 'accounting' && <Accounting />}
      {tab === 'lots' && <Lots />}
      {tab === 'moves' && <Moves />}
      {tab === 'transfers' && <Transfers />}
      {tab === 'warehouses' && <Warehouses />}
    </>
  );
}

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return <div className="modal-backdrop" role="dialog" aria-label={title}><div className="modal" style={wide ? { width: 'min(960px, 96vw)', maxWidth: 'none' } : undefined}><div className="panel-head"><h2>{title}</h2><button className="btn-link" onClick={onClose} aria-label="close">✕</button></div><div style={{ padding: 16 }}>{children}</div></div></div>;
}

function useInv<T>(key: string, path: string) {
  const { companyId } = useSession();
  return useQuery({ queryKey: [key, companyId], enabled: !!companyId, queryFn: () => request<T>('GET', path) });
}
const useRefresh = () => { const qc = useQueryClient(); return () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('inv-') }); };

function Stock() {
  const { t } = useI18n();
  const levels = useInv<Level[]>('inv-stock', '/api/v1/inv/stock');
  const rows = levels.data ?? [];
  const onHand = rows.filter((r) => !r.is_transit).reduce((a, r) => a + Number(r.qty), 0);
  const transit = rows.filter((r) => r.is_transit).reduce((a, r) => a + Number(r.qty), 0);
  const cols: Column<Level>[] = [
    { id: 'sku', header: 'SKU', value: (r) => r.sku },
    { id: 'name', header: t('inv.col.product'), value: (r) => r.product_name },
    { id: 'lot', header: t('inv.col.lot'), value: (r) => r.lot_no ?? '', render: (r) => (r.lot_no ? <>{r.lot_no}{r.expiry_date && <span className="muted small"> · {d10(r.expiry_date)}</span>}</> : <span className="muted">—</span>) },
    { id: 'wh', header: t('inv.col.warehouse'), value: (r) => r.warehouse_code, render: (r) => <>{r.warehouse_code}{r.is_transit && <span className="badge"> {t('inv.inTransit')}</span>}</> },
    { id: 'loc', header: t('inv.col.location'), value: (r) => r.location_code },
    { id: 'qty', header: t('inv.col.qty'), value: (r) => Number(r.qty), format: (r) => `${qty(r.qty)} ${r.uom}`, align: 'right', render: (r) => <span className={Number(r.qty) < 0 ? 'neg' : ''}>{qty(r.qty)} {r.uom}</span> },
  ];
  return (
    <>
      <div className="cards">
        <div className="card"><div className="card-label">{t('inv.card.skus')}</div><div className="card-value">{new Set(rows.map((r) => r.product_id)).size}</div></div>
        <div className="card"><div className="card-label">{t('inv.card.onHand')}</div><div className="card-value">{qty(onHand)}</div></div>
        <div className="card"><div className="card-label">{t('inv.card.transit')}</div><div className="card-value">{qty(transit)}</div></div>
      </div>
      <section className="panel"><DataTable rows={rows} columns={cols} rowKey={(r) => `${r.product_id}-${r.location_id}`} exportName="stock" pageSize={15} empty={t('inv.noStock')} /></section>
    </>
  );
}

function Moves() {
  const { t } = useI18n();
  const moves = useInv<Move[]>('inv-moves', '/api/v1/inv/moves?limit=300');
  const [posting, setPosting] = useState(false);
  const refresh = useRefresh();
  const cols: Column<Move>[] = [
    { id: 'no', header: '#', value: (m) => Number(m.move_no) },
    { id: 'date', header: t('gl.col.date'), value: (m) => m.move_date.slice(0, 10) },
    { id: 'type', header: t('inv.col.type'), value: (m) => m.movement_type, render: (m) => <span className="badge">{m.movement_type}</span> },
    { id: 'sku', header: t('inv.col.product'), value: (m) => `${m.sku} · ${m.product_name}` },
    { id: 'lot', header: t('inv.col.lot'), value: (m) => m.lot_no ?? '' },
    { id: 'loc', header: t('inv.col.location'), value: (m) => `${m.warehouse_code}/${m.location_code}` },
    { id: 'qty', header: t('inv.col.qty'), value: (m) => Number(m.qty), format: (m) => qty(m.qty), align: 'right', render: (m) => <span className={Number(m.qty) < 0 ? 'neg' : ''}>{Number(m.qty) > 0 ? '+' : ''}{qty(m.qty)}</span> },
    { id: 'memo', header: t('gl.col.description'), value: (m) => m.memo ?? '' },
  ];
  return (
    <>
      <div className="data-toolbar"><button className="btn btn-primary" onClick={() => setPosting(true)}>{t('inv.postMove')}</button></div>
      <section className="panel"><DataTable rows={moves.data ?? []} columns={cols} rowKey={(m) => m.id} exportName="stock-moves" pageSize={15} empty={t('inv.noMoves')} /></section>
      {posting && <MoveDialog onClose={() => setPosting(false)} onDone={() => { setPosting(false); void refresh(); }} />}
    </>
  );
}

function ProductSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useI18n();
  const products = useInv<Product[]>('inv-products', '/api/v1/catalog/products');
  const goods = (products.data ?? []).filter((p) => p.type === 'goods');
  return <SelectField label={t('inv.col.product')} value={value} onChange={onChange} options={[{ value: '', label: '—' }, ...goods.map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))]} />;
}

function MoveDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const types = useInv<MovementType[]>('inv-types', '/api/v1/inv/movement-types');
  const locs = useInv<Location[]>('inv-locations', '/api/v1/inv/locations');
  const [f, setF] = useState({ type: 'RECEIPT', product: '', location: '', qty: '', date: today(), memo: '', lot: '', expiry: '', serials: '', cost: '' });
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const usable = (types.data ?? []).filter((x) => x.direction !== 'transfer' && x.status === 'active');
  const submit = async () => {
    setErr(null);
    try { await request('POST', '/api/v1/inv/moves', { movementType: f.type, date: f.date, memo: f.memo || null, lines: [{ productId: f.product, locationId: f.location, qty: f.qty, lotNo: f.lot || undefined, expiryDate: f.expiry || undefined, unitCost: f.cost || undefined, serials: f.serials.trim() ? f.serials.split(/[\s,;]+/).filter(Boolean) : undefined }] }); onDone(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={t('inv.postMove')} onClose={onClose}>
      <SelectField label={t('inv.col.type')} value={f.type} onChange={set('type')} options={usable.map((x) => ({ value: x.code, label: `${x.code} · ${x.name}` }))} />
      <ProductSelect value={f.product} onChange={set('product')} />
      <SelectField label={t('inv.col.location')} value={f.location} onChange={set('location')} options={[{ value: '', label: '—' }, ...(locs.data ?? []).filter((l) => l.kind !== 'transit').map((l) => ({ value: l.id, label: `${l.warehouse_code} / ${l.code} · ${l.name}` }))]} />
      <TextField label={t('inv.col.qty')} value={f.qty} onChange={set('qty')} hint={t('inv.qtyHint')} />
      <TextField label={t('inv.unitCost')} value={f.cost} onChange={set('cost')} hint={t('inv.unitCostHint')} />
      <TextField label={t('inv.col.lot')} value={f.lot} onChange={set('lot')} hint={t('inv.lotHint')} />
      <TextField label={t('inv.col.expiry')} type="date" value={f.expiry} onChange={set('expiry')} />
      <TextField label={t('inv.col.serials')} value={f.serials} onChange={set('serials')} hint={t('inv.serialsHint')} />
      <TextField label={t('gl.col.date')} type="date" value={f.date} onChange={set('date')} />
      <TextField label={t('gl.col.description')} value={f.memo} onChange={set('memo')} />
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!f.product || !f.location || !f.qty} onClick={submit}>{t('inv.post')}</button></div>
    </Modal>
  );
}

function Transfers() {
  const { t } = useI18n();
  const list = useInv<Transfer[]>('inv-transfers', '/api/v1/inv/transfers');
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useRefresh();
  const detail = useQuery({ queryKey: ['inv-transfer', open], enabled: !!open, queryFn: () => request<TransferDetail>('GET', `/api/v1/inv/transfers/${open}`) });
  const act = async (action: 'ship' | 'receive' | 'cancel', id: string) => { setError(null); try { await request('POST', `/api/v1/inv/transfers/${id}/${action}`, {}); await refresh(); } catch (e) { setError((e as Error).message); } };
  const cols: Column<Transfer>[] = [
    { id: 'no', header: t('gl.col.number'), value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> },
    { id: 'from', header: t('inv.from'), value: (r) => r.from_warehouse },
    { id: 'to', header: t('inv.to'), value: (r) => r.to_warehouse },
    { id: 'lines', header: t('inv.lines'), value: (r) => r.line_count, align: 'right' },
    { id: 'status', header: t('users.col.status'), value: (r) => r.status, render: (r) => <span className={`badge${r.status === 'received' ? ' badge-active' : ''}`}>{t(`inv.status.${r.status}` as never)}</span> },
    { id: 'act', header: '', value: () => '', render: (r) => (
      <span className="row-actions">
        {r.status === 'draft' && <button className="btn btn-small" onClick={() => act('ship', r.id)}>{t('inv.ship')}</button>}
        {r.status === 'in_transit' && <button className="btn btn-small" onClick={() => act('receive', r.id)}>{t('inv.receive')}</button>}
        {(r.status === 'draft' || r.status === 'in_transit') && <button className="btn-link" onClick={() => act('cancel', r.id)}>{t('inv.cancel')}</button>}
      </span>) },
  ];
  const d = detail.data;
  return (
    <>
      <div className="data-toolbar"><button className="btn btn-primary" onClick={() => setCreating(true)}>{t('inv.newTransfer')}</button></div>
      {error && <p className="field-error" role="alert">{error}</p>}
      <section className="panel"><DataTable rows={list.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="transfers" pageSize={15} empty={t('inv.noTransfers')} /></section>
      {open && d && (
        <Modal title={`${d.number} · ${d.from_warehouse} → ${d.to_warehouse}`} onClose={() => setOpen(null)}>
          <table className="table"><thead><tr><th>SKU</th><th>{t('inv.col.product')}</th><th>{t('inv.from')}</th><th>{t('inv.to')}</th><th style={{ textAlign: 'right' }}>{t('inv.col.qty')}</th><th style={{ textAlign: 'right' }}>{t('inv.received')}</th></tr></thead>
            <tbody>{d.lines.map((l) => <tr key={l.id}><td>{l.sku}</td><td>{l.product_name}</td><td>{l.from_location}</td><td>{l.to_location}</td><td style={{ textAlign: 'right' }}>{qty(l.qty)}</td><td style={{ textAlign: 'right' }}>{qty(l.received_qty)}</td></tr>)}</tbody></table>
        </Modal>
      )}
      {creating && <TransferDialog onClose={() => setCreating(false)} onDone={() => { setCreating(false); void refresh(); }} />}
    </>
  );
}

function TransferDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const whs = useInv<Warehouse[]>('inv-warehouses', '/api/v1/inv/warehouses');
  const list = (whs.data ?? []).filter((w) => !w.is_transit && w.status === 'active');
  const [f, setF] = useState({ from: '', to: '', product: '', qty: '', memo: '' });
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const opts = [{ value: '', label: '—' }, ...list.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))];
  const submit = async () => { setErr(null); try { await request('POST', '/api/v1/inv/transfers', { fromWarehouseId: f.from, toWarehouseId: f.to, memo: f.memo || null, lines: [{ productId: f.product, qty: f.qty }] }); onDone(); } catch (e) { setErr((e as Error).message); } };
  return (
    <Modal title={t('inv.newTransfer')} onClose={onClose}>
      <SelectField label={t('inv.from')} value={f.from} onChange={set('from')} options={opts} />
      <SelectField label={t('inv.to')} value={f.to} onChange={set('to')} options={opts} />
      <ProductSelect value={f.product} onChange={set('product')} />
      <TextField label={t('inv.col.qty')} value={f.qty} onChange={set('qty')} />
      <TextField label={t('gl.col.description')} value={f.memo} onChange={set('memo')} />
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!f.from || !f.to || !f.product || !f.qty} onClick={submit}>{t('inv.create')}</button></div>
    </Modal>
  );
}

function Warehouses() {
  const { t } = useI18n();
  const whs = useInv<Warehouse[]>('inv-warehouses', '/api/v1/inv/warehouses');
  const locs = useInv<Location[]>('inv-locations', '/api/v1/inv/locations');
  const [dlg, setDlg] = useState<'wh' | 'loc' | null>(null);
  const refresh = useRefresh();
  const wcols: Column<Warehouse>[] = [
    { id: 'code', header: t('inv.col.code'), value: (w) => w.code },
    { id: 'name', header: t('inv.col.name'), value: (w) => w.name },
    { id: 'loc', header: t('inv.locations'), value: (w) => w.location_count, align: 'right' },
    { id: 'neg', header: t('inv.allowNegative'), value: (w) => (w.allow_negative ? t('inv.yes') : t('inv.no')) },
    { id: 'st', header: t('users.col.status'), value: (w) => w.status, render: (w) => <span className="badge badge-active">{w.is_transit ? t('inv.system') : t(`common.status.${w.status}` as never)}</span> },
  ];
  const lcols: Column<Location>[] = [
    { id: 'wh', header: t('inv.col.warehouse'), value: (l) => l.warehouse_code },
    { id: 'code', header: t('inv.col.code'), value: (l) => l.code },
    { id: 'name', header: t('inv.col.name'), value: (l) => l.name },
    { id: 'kind', header: t('inv.col.kind'), value: (l) => l.kind },
  ];
  return (
    <>
      <div className="data-toolbar"><button className="btn btn-primary" onClick={() => setDlg('wh')}>{t('inv.newWarehouse')}</button><button className="btn" onClick={() => setDlg('loc')}>{t('inv.newLocation')}</button></div>
      <section className="panel"><div className="panel-head"><h2>{t('inv.tab.warehouses')}</h2></div><DataTable rows={whs.data ?? []} columns={wcols} rowKey={(w) => w.id} exportName="warehouses" pageSize={10} /></section>
      <section className="panel"><div className="panel-head"><h2>{t('inv.locations')}</h2></div><DataTable rows={locs.data ?? []} columns={lcols} rowKey={(l) => l.id} exportName="locations" pageSize={10} /></section>
      {dlg === 'wh' && <WarehouseDialog onClose={() => setDlg(null)} onDone={() => { setDlg(null); void refresh(); }} />}
      {dlg === 'loc' && <LocationDialog warehouses={(whs.data ?? []).filter((w) => !w.is_transit)} onClose={() => setDlg(null)} onDone={() => { setDlg(null); void refresh(); }} />}
    </>
  );
}

function WarehouseDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ code: '', name: '', neg: false }); const [err, setErr] = useState<string | null>(null);
  const submit = async () => { setErr(null); try { await request('POST', '/api/v1/inv/warehouses', { code: f.code, name: f.name, allowNegative: f.neg }); onDone(); } catch (e) { setErr((e as Error).message); } };
  return (
    <Modal title={t('inv.newWarehouse')} onClose={onClose}>
      <TextField label={t('inv.col.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} autoFocus />
      <TextField label={t('inv.col.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} />
      <CheckField label={t('inv.allowNegative')} checked={f.neg} onChange={(v) => setF({ ...f, neg: v })} />
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!f.code || !f.name} onClick={submit}>{t('inv.create')}</button></div>
    </Modal>
  );
}

function LocationDialog({ warehouses, onClose, onDone }: { warehouses: Warehouse[]; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ wh: warehouses[0]?.id ?? '', code: '', name: '', kind: 'bin' }); const [err, setErr] = useState<string | null>(null);
  const submit = async () => { setErr(null); try { await request('POST', '/api/v1/inv/locations', { warehouseId: f.wh, code: f.code, name: f.name, kind: f.kind }); onDone(); } catch (e) { setErr((e as Error).message); } };
  const kinds = ['zone', 'aisle', 'rack', 'bin', 'receiving', 'shipping', 'quarantine'];
  return (
    <Modal title={t('inv.newLocation')} onClose={onClose}>
      <SelectField label={t('inv.col.warehouse')} value={f.wh} onChange={(v) => setF({ ...f, wh: v })} options={warehouses.map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))} />
      <TextField label={t('inv.col.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} />
      <TextField label={t('inv.col.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} />
      <SelectField label={t('inv.col.kind')} value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={kinds.map((k) => ({ value: k, label: k }))} />
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!f.wh || !f.code || !f.name} onClick={submit}>{t('inv.create')}</button></div>
    </Modal>
  );
}

function Lots() {
  const { t } = useI18n();
  const lots = useInv<Lot[]>('inv-lots', '/api/v1/inv/lots');
  const tracking = useInv<Tracking[]>('inv-tracking', '/api/v1/inv/tracking');
  const [trace, setTrace] = useState<string | null>(null);
  const [cfg, setCfg] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useRefresh();
  const setStatus = async (l: Lot) => { setError(null); try { await request('PATCH', `/api/v1/inv/lots/${l.id}`, { status: l.status === 'active' ? 'quarantine' : 'active' }); await refresh(); } catch (e) { setError((e as Error).message); } };
  const expiryBadge = (l: Lot) => {
    if (l.days_to_expiry == null) return <span className="muted">—</span>;
    const cls = l.days_to_expiry < 0 ? 'badge' : l.days_to_expiry <= 30 ? 'badge' : '';
    return <span className={cls}>{d10(l.expiry_date)} · {l.days_to_expiry < 0 ? t('inv.expired') : t('inv.daysLeft', { n: String(l.days_to_expiry) })}</span>;
  };
  const cols: Column<Lot>[] = [
    { id: 'sku', header: t('inv.col.product'), value: (l) => `${l.sku} · ${l.product_name}` },
    { id: 'lot', header: t('inv.col.lot'), value: (l) => l.lot_no, render: (l) => <button className="btn-link" onClick={() => setTrace(l.id)}>{l.lot_no}</button> },
    { id: 'expiry', header: t('inv.col.expiry'), value: (l) => l.expiry_date ?? '9999', format: (l) => d10(l.expiry_date), render: expiryBadge },
    { id: 'qty', header: t('inv.col.qty'), value: (l) => Number(l.on_hand), format: (l) => qty(l.on_hand), align: 'right' },
    { id: 'status', header: t('users.col.status'), value: (l) => l.status, render: (l) => <span className={`badge${l.status === 'active' ? ' badge-active' : ''}`}>{t(`inv.lotStatus.${l.status}` as never)}</span> },
    { id: 'act', header: '', value: () => '', render: (l) => <span className="row-actions"><button className="btn-link" onClick={() => setTrace(l.id)}>{t('inv.trace')}</button><button className="btn-link" onClick={() => setStatus(l)}>{l.status === 'active' ? t('inv.quarantine') : t('inv.release')}</button></span> },
  ];
  return (
    <>
      <div className="data-toolbar"><button className="btn" onClick={() => setCfg(true)}>{t('inv.trackingConfig')}</button></div>
      {error && <p className="field-error" role="alert">{error}</p>}
      <section className="panel"><DataTable rows={lots.data ?? []} columns={cols} rowKey={(l) => l.id} exportName="lots" pageSize={15} empty={t('inv.noLots')} /></section>
      <section className="panel"><div className="panel-head"><h2>{t('inv.trackedProducts')}</h2></div>
        <DataTable rows={tracking.data ?? []} rowKey={(r) => r.product_id} exportName="tracking" pageSize={10} empty={t('inv.noTracked')} columns={[
          { id: 'sku', header: 'SKU', value: (r: Tracking) => r.sku }, { id: 'name', header: t('inv.col.name'), value: (r: Tracking) => r.name },
          { id: 'mode', header: t('inv.trackingMode'), value: (r: Tracking) => r.tracking, render: (r: Tracking) => <span className="badge">{t(`inv.mode.${r.tracking}` as never)}</span> },
          { id: 'exp', header: t('inv.col.expiry'), value: (r: Tracking) => (r.requires_expiry ? 1 : 0), format: (r: Tracking) => (r.requires_expiry ? `${t('inv.yes')}${r.shelf_life_days ? ` · ${r.shelf_life_days} d` : ''}` : t('inv.no')) },
        ]} /></section>
      {trace && <TraceDialog id={trace} onClose={() => setTrace(null)} />}
      {cfg && <TrackingDialog onClose={() => setCfg(false)} onDone={() => { setCfg(false); void refresh(); }} />}
    </>
  );
}

function TraceDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['inv-trace', id], queryFn: () => request<Trace>('GET', `/api/v1/inv/lots/${id}/trace`) });
  const d = q.data;
  const rows = (list: TraceMove[]) => list.length ? <table className="table"><thead><tr><th>#</th><th>{t('gl.col.date')}</th><th>{t('inv.col.type')}</th><th>{t('inv.col.location')}</th><th style={{ textAlign: 'right' }}>{t('inv.col.qty')}</th><th>{t('gl.col.description')}</th></tr></thead><tbody>{list.map((m) => <tr key={m.id}><td>{m.move_no}</td><td>{d10(m.move_date)}</td><td>{m.movement_type}</td><td>{m.warehouse_code}/{m.location_code}</td><td style={{ textAlign: 'right' }}>{qty(m.qty)}</td><td>{m.memo ?? ''}</td></tr>)}</tbody></table> : <p className="muted small">—</p>;
  return (
    <Modal title={d ? `${t('inv.trace')} · ${d.lot.sku} / ${d.lot.lot_no}` : t('inv.trace')} onClose={onClose}>
      {d && (
        <>
          <p className="muted small">{t('inv.col.expiry')}: {d10(d.lot.expiry_date)} · {t('inv.card.onHand')}: {qty(d.lot.on_hand)} · {t(`inv.lotStatus.${d.lot.status}` as never)}</p>
          <h3>{t('inv.whereNow')}</h3>
          {d.stock.length ? <ul>{d.stock.map((s, i) => <li key={i}>{s.warehouse_code}/{s.location_code}: <strong>{qty(s.qty)}</strong></li>)}</ul> : <p className="muted small">—</p>}
          <h3>{t('inv.cameFrom')}</h3>{rows(d.receivedFrom)}
          <h3>{t('inv.wentTo')}</h3>{rows(d.sentTo)}
          <h3>{t('inv.history')}</h3>{rows(d.moves)}
        </>
      )}
    </Modal>
  );
}

function TrackingDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ product: '', mode: 'lot', exp: false, shelf: '' }); const [err, setErr] = useState<string | null>(null);
  const submit = async () => { setErr(null); try { await request('PUT', `/api/v1/inv/tracking/${f.product}`, { tracking: f.mode, requiresExpiry: f.exp, shelfLifeDays: f.shelf ? Number(f.shelf) : null }); onDone(); } catch (e) { setErr((e as Error).message); } };
  return (
    <Modal title={t('inv.trackingConfig')} onClose={onClose}>
      <ProductSelect value={f.product} onChange={(v) => setF({ ...f, product: v })} />
      <SelectField label={t('inv.trackingMode')} value={f.mode} onChange={(v) => setF({ ...f, mode: v })} options={['none', 'lot', 'serial'].map((m) => ({ value: m, label: t(`inv.mode.${m}` as never) }))} />
      <CheckField label={t('inv.requiresExpiry')} checked={f.exp} onChange={(v) => setF({ ...f, exp: v })} />
      <TextField label={t('inv.shelfLife')} value={f.shelf} onChange={(v) => setF({ ...f, shelf: v })} />
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!f.product} onClick={submit}>{t('inv.save')}</button></div>
    </Modal>
  );
}

interface ValItem { product_id: string; sku: string; name: string; method: string; standard_cost: string | null; qty: string; value: string; unit_cost: string | null; uom: string }
interface ValReport { total: string; items: ValItem[] }
interface Landed { id: string; number: string; cost_date: string; basis: string; total: string; memo: string | null }
interface ReceiptRow { move_id: string; move_no: string; move_date: string; sku: string; qty: string; value: string | null; qty_remaining: string }
const money = (v: string | number) => Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function Valuation() {
  const { t } = useI18n();
  const rep = useInv<ValReport>('inv-valuation', '/api/v1/inv/valuation');
  const landed = useInv<Landed[]>('inv-landed', '/api/v1/inv/landed-costs');
  const [dlg, setDlg] = useState<'method' | 'landed' | { revalue: ValItem } | null>(null);
  const refresh = useRefresh();
  const items = rep.data?.items ?? [];
  const cols: Column<ValItem>[] = [
    { id: 'sku', header: 'SKU', value: (r) => r.sku },
    { id: 'name', header: t('inv.col.product'), value: (r) => r.name },
    { id: 'method', header: t('inv.method'), value: (r) => r.method, render: (r) => <span className="badge">{t(`inv.method.${r.method}` as never)}</span> },
    { id: 'qty', header: t('inv.col.qty'), value: (r) => Number(r.qty), format: (r) => `${qty(r.qty)} ${r.uom}`, align: 'right' },
    { id: 'unit', header: t('inv.unitCost'), value: (r) => Number(r.unit_cost ?? 0), format: (r) => (r.unit_cost ? money(r.unit_cost) : '—'), align: 'right' },
    { id: 'value', header: t('inv.value'), value: (r) => Number(r.value), format: (r) => money(r.value), align: 'right' },
    { id: 'act', header: '', value: () => '', render: (r) => <button className="btn-link" onClick={() => setDlg({ revalue: r })}>{t('inv.revalue')}</button> },
  ];
  const lcols: Column<Landed>[] = [
    { id: 'no', header: t('gl.col.number'), value: (l) => l.number }, { id: 'date', header: t('gl.col.date'), value: (l) => d10(l.cost_date) },
    { id: 'basis', header: t('inv.basis'), value: (l) => l.basis, format: (l) => t(`inv.basis.${l.basis}` as never) }, { id: 'memo', header: t('gl.col.description'), value: (l) => l.memo ?? '' },
    { id: 'total', header: t('gl.col.amount'), value: (l) => Number(l.total), format: (l) => money(l.total), align: 'right' },
  ];
  return (
    <>
      <div className="cards">
        <div className="card"><div className="card-label">{t('inv.card.value')}</div><div className="card-value">{money(rep.data?.total ?? 0)}</div></div>
        <div className="card"><div className="card-label">{t('inv.card.skus')}</div><div className="card-value">{items.length}</div></div>
      </div>
      <div className="data-toolbar"><button className="btn" onClick={() => setDlg('method')}>{t('inv.costingMethod')}</button><button className="btn btn-primary" onClick={() => setDlg('landed')}>{t('inv.newLanded')}</button></div>
      <section className="panel"><div className="panel-head"><h2>{t('inv.tab.valuation')}</h2></div><DataTable rows={items} columns={cols} rowKey={(r) => r.product_id} exportName="valuation" pageSize={15} empty={t('inv.noStock')} /></section>
      <section className="panel"><div className="panel-head"><h2>{t('inv.landedCosts')}</h2></div><DataTable rows={landed.data ?? []} columns={lcols} rowKey={(l) => l.id} exportName="landed-costs" pageSize={10} empty={t('inv.noLanded')} /></section>
      {dlg === 'method' && <MethodDialog onClose={() => setDlg(null)} onDone={() => { setDlg(null); void refresh(); }} />}
      {dlg === 'landed' && <LandedDialog onClose={() => setDlg(null)} onDone={() => { setDlg(null); void refresh(); }} />}
      {dlg && typeof dlg === 'object' && <RevalueDialog item={dlg.revalue} onClose={() => setDlg(null)} onDone={() => { setDlg(null); void refresh(); }} />}
    </>
  );
}

interface GlSettings { autoPost: boolean; inventoryAccountId: string | null; cogsAccountId: string | null; grniAccountId: string | null; adjustmentAccountId: string | null; ppvAccountId: string | null; revaluationAccountId: string | null }
interface PendingEntry { id: string; kind: string; entry_date: string; value: string; variance: string; error: string | null }
interface Recon { configured: boolean; subledgerValue: string; postedToGl: string; pendingValue: string; glBalance: string; glOther: string; difference: string; reconciled: boolean; otherJournals: { number: string; entry_date: string; source: string; description: string; amount: string }[] }
interface GlAccount { id: string; code: string; name: string; type: string }

function Accounting() {
  const { t } = useI18n();
  const settings = useInv<GlSettings>('inv-gl-settings', '/api/v1/inv/gl/settings');
  const rec = useInv<Recon>('inv-gl-recon', '/api/v1/inv/gl/reconciliation');
  const pending = useInv<PendingEntry[]>('inv-gl-pending', '/api/v1/inv/gl/pending');
  const accounts = useInv<GlAccount[]>('inv-gl-accounts', '/api/v1/gl/accounts');
  const refresh = useRefresh();
  const [err, setErr] = useState<string | null>(null);
  const run = async (m: 'POST' | 'PUT', path: string, body?: unknown) => { setErr(null); try { await request(m, `/api/v1/inv/gl/${path}`, body); void refresh(); } catch (e) { setErr((e as Error).message); } };
  const s = settings.data; const r = rec.data;
  const configured = !!s && [s.inventoryAccountId, s.cogsAccountId, s.grniAccountId, s.adjustmentAccountId, s.ppvAccountId, s.revaluationAccountId].every(Boolean);
  const accName = (id: string | null) => { const a = (accounts.data ?? []).find((x) => x.id === id); return a ? `${a.code} · ${a.name}` : '—'; };
  const mapping: [string, string | null][] = [['inv.gl.inventory', s?.inventoryAccountId ?? null], ['inv.gl.cogs', s?.cogsAccountId ?? null], ['inv.gl.grni', s?.grniAccountId ?? null], ['inv.gl.adjustment', s?.adjustmentAccountId ?? null], ['inv.gl.ppv', s?.ppvAccountId ?? null], ['inv.gl.revaluation', s?.revaluationAccountId ?? null]];
  const pcols: Column<PendingEntry>[] = [
    { id: 'date', header: t('gl.col.date'), value: (p) => d10(p.entry_date) },
    { id: 'kind', header: t('inv.gl.kind'), value: (p) => p.kind },
    { id: 'value', header: t('gl.col.amount'), value: (p) => Number(p.value), format: (p) => money(p.value), align: 'right' },
    { id: 'err', header: t('inv.gl.error'), value: (p) => p.error ?? '' },
  ];
  const ocols: Column<Recon['otherJournals'][number]>[] = [
    { id: 'no', header: t('gl.col.number'), value: (j) => j.number }, { id: 'date', header: t('gl.col.date'), value: (j) => d10(j.entry_date) },
    { id: 'desc', header: t('gl.col.description'), value: (j) => j.description ?? '' }, { id: 'amt', header: t('gl.col.amount'), value: (j) => Number(j.amount), format: (j) => money(j.amount), align: 'right' },
  ];
  return (
    <>
      {err && <div className="alert alert-error">{err}</div>}
      {s && !configured && <section className="panel"><div className="panel-head"><h2>{t('inv.gl.setupTitle')}</h2></div><div style={{ padding: 16 }}><p>{t('inv.gl.setupHelp')}</p><button className="btn btn-primary" onClick={() => void run('POST', 'setup')}>{t('inv.gl.setup')}</button></div></section>}
      {s && configured && r && (
        <>
          <div className="cards">
            <div className="card"><div className="card-label">{t('inv.gl.subledger')}</div><div className="card-value">{money(r.subledgerValue)}</div></div>
            <div className="card"><div className="card-label">{t('inv.gl.balance')}</div><div className="card-value">{money(r.glBalance)}</div></div>
            <div className="card"><div className="card-label">{t('inv.gl.difference')}</div><div className="card-value">{money(r.difference)}</div><span className={`badge${r.reconciled ? '' : ' badge-warn'}`}>{t(r.reconciled ? 'inv.gl.ok' : 'inv.gl.off')}</span></div>
          </div>
          <div className="data-toolbar">
            <button className="btn btn-primary" onClick={() => void run('POST', 'post-pending')}>{t('inv.gl.postPending')}</button>
            <button className="btn" onClick={() => void run('PUT', 'settings', { autoPost: !s.autoPost })}>{t(s.autoPost ? 'inv.gl.autoOn' : 'inv.gl.autoOff')}</button>
          </div>
          <section className="panel"><div className="panel-head"><h2>{t('inv.gl.mapping')}</h2></div><div style={{ padding: 16, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>{mapping.map(([k, id]) => <div key={k}><span className="muted">{t(k as never)}</span><div>{accName(id)}</div></div>)}</div></section>
          <section className="panel"><div className="panel-head"><h2>{t('inv.gl.pending')}</h2></div><DataTable rows={pending.data ?? []} columns={pcols} rowKey={(p) => p.id} exportName="inv-pending-gl" pageSize={10} empty={t('inv.gl.noPending')} /></section>
          <section className="panel"><div className="panel-head"><h2>{t('inv.gl.other')}</h2></div><DataTable rows={r.otherJournals} columns={ocols} rowKey={(j) => j.number} exportName="inv-other-journals" pageSize={10} empty={t('inv.gl.noOther')} /></section>
        </>
      )}
    </>
  );
}

function MethodDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ product: '', method: 'avg', std: '' }); const [err, setErr] = useState<string | null>(null);
  const submit = async () => { setErr(null); try { await request('PUT', `/api/v1/inv/valuation/${f.product}`, { method: f.method, standardCost: f.method === 'standard' ? f.std : null }); onDone(); } catch (e) { setErr((e as Error).message); } };
  return (
    <Modal title={t('inv.costingMethod')} onClose={onClose}>
      <ProductSelect value={f.product} onChange={(v) => setF({ ...f, product: v })} />
      <SelectField label={t('inv.method')} value={f.method} onChange={(v) => setF({ ...f, method: v })} options={['fifo', 'avg', 'standard'].map((m) => ({ value: m, label: t(`inv.method.${m}` as never) }))} />
      {f.method === 'standard' && <TextField label={t('inv.standardCost')} value={f.std} onChange={(v) => setF({ ...f, std: v })} />}
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!f.product} onClick={submit}>{t('inv.save')}</button></div>
    </Modal>
  );
}

function RevalueDialog({ item, onClose, onDone }: { item: ValItem; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const std = item.method === 'standard';
  const [v, setV] = useState(''); const [memo, setMemo] = useState(''); const [err, setErr] = useState<string | null>(null);
  const submit = async () => { setErr(null); try { await request('POST', `/api/v1/inv/valuation/${item.product_id}/revalue`, { date: today(), memo: memo || null, ...(std ? { newStandardCost: v } : { valueAdjustment: v }) }); onDone(); } catch (e) { setErr((e as Error).message); } };
  return (
    <Modal title={`${t('inv.revalue')} · ${item.sku}`} onClose={onClose}>
      <p className="muted small">{t('inv.value')}: {money(item.value)} · {t('inv.col.qty')}: {qty(item.qty)}</p>
      <TextField label={std ? t('inv.newStandard') : t('inv.valueAdjustment')} value={v} onChange={setV} hint={std ? undefined : t('inv.adjustHint')} autoFocus />
      <TextField label={t('gl.col.description')} value={memo} onChange={setMemo} />
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!v} onClick={submit}>{t('inv.save')}</button></div>
    </Modal>
  );
}

function LandedDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const receipts = useInv<ReceiptRow[]>('inv-receipts', '/api/v1/inv/landed-costs/receipts');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [f, setF] = useState({ desc: 'Freight', amount: '', basis: 'qty', memo: '' }); const [err, setErr] = useState<string | null>(null);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const submit = async () => { setErr(null); try { await request('POST', '/api/v1/inv/landed-costs', { date: today(), basis: f.basis, memo: f.memo || null, charges: [{ description: f.desc, amount: f.amount }], moveIds: [...sel] }); onDone(); } catch (e) { setErr((e as Error).message); } };
  return (
    <Modal title={t('inv.newLanded')} onClose={onClose}>
      <TextField label={t('gl.col.description')} value={f.desc} onChange={(v) => setF({ ...f, desc: v })} />
      <TextField label={t('gl.col.amount')} value={f.amount} onChange={(v) => setF({ ...f, amount: v })} />
      <SelectField label={t('inv.basis')} value={f.basis} onChange={(v) => setF({ ...f, basis: v })} options={['qty', 'value'].map((b) => ({ value: b, label: t(`inv.basis.${b}` as never) }))} />
      <p className="muted small">{t('inv.pickReceipts')}</p>
      <div style={{ maxHeight: 220, overflow: 'auto' }}>
        {(receipts.data ?? []).map((r) => <label key={r.move_id} className="check" style={{ display: 'flex', gap: 8 }}><input type="checkbox" checked={sel.has(r.move_id)} onChange={() => toggle(r.move_id)} /> #{r.move_no} · {d10(r.move_date)} · {r.sku} · {qty(r.qty)} {r.value ? `· ${money(r.value)}` : ''}</label>)}
      </div>
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!sel.size || !f.amount} onClick={submit}>{t('inv.create')}</button></div>
    </Modal>
  );
}

interface Avail { product_id: string; sku: string; name: string; warehouse_id: string; warehouse_code: string; on_hand: string; quarantined_or_expired: string; reserved: string; available: string }
interface Reservation { id: string; sku: string; product_name: string; warehouse_code: string; lot_no: string | null; qty: string; fulfilled_qty: string; remaining: string; status: string; reference: string | null; expires_on: string | null }

function Availability() {
  const { t } = useI18n();
  const av = useInv<Avail[]>('inv-availability', '/api/v1/inv/availability');
  const res = useInv<Reservation[]>('inv-reservations', '/api/v1/inv/reservations');
  const [dlg, setDlg] = useState(false); const [error, setError] = useState<string | null>(null);
  const refresh = useRefresh();
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); await refresh(); } catch (e) { setError((e as Error).message); } };
  const acols: Column<Avail>[] = [
    { id: 'sku', header: 'SKU', value: (r) => r.sku }, { id: 'name', header: t('inv.col.product'), value: (r) => r.name }, { id: 'wh', header: t('inv.col.warehouse'), value: (r) => r.warehouse_code },
    { id: 'oh', header: t('inv.card.onHand'), value: (r) => Number(r.on_hand), format: (r) => qty(r.on_hand), align: 'right' },
    { id: 'blocked', header: t('inv.blocked'), value: (r) => Number(r.quarantined_or_expired), format: (r) => qty(r.quarantined_or_expired), align: 'right' },
    { id: 'rs', header: t('inv.reserved'), value: (r) => Number(r.reserved), format: (r) => qty(r.reserved), align: 'right' },
    { id: 'av', header: t('inv.available'), value: (r) => Number(r.available), format: (r) => qty(r.available), align: 'right', render: (r) => <strong className={Number(r.available) <= 0 ? 'neg' : ''}>{qty(r.available)}</strong> },
  ];
  const rcols: Column<Reservation>[] = [
    { id: 'ref', header: t('inv.reference'), value: (r) => r.reference ?? '' }, { id: 'sku', header: t('inv.col.product'), value: (r) => `${r.sku} · ${r.product_name}` }, { id: 'wh', header: t('inv.col.warehouse'), value: (r) => r.warehouse_code },
    { id: 'rem', header: t('inv.remaining'), value: (r) => Number(r.remaining), format: (r) => `${qty(r.remaining)} / ${qty(r.qty)}`, align: 'right' },
    { id: 'exp', header: t('inv.expiresOn'), value: (r) => r.expires_on ?? '', format: (r) => d10(r.expires_on) },
    { id: 'st', header: t('users.col.status'), value: (r) => r.status, render: (r) => <span className={`badge${r.status === 'active' ? ' badge-active' : ''}`}>{t(`inv.rstatus.${r.status}` as never)}</span> },
    { id: 'act', header: '', value: () => '', render: (r) => (r.status === 'active' ? <button className="btn-link" onClick={() => act(() => request('POST', `/api/v1/inv/reservations/${r.id}/release`, {}))}>{t('inv.release')}</button> : null) },
  ];
  return (
    <>
      <section className="panel"><div className="panel-head"><h2>{t('inv.tab.availability')}</h2></div><DataTable rows={av.data ?? []} columns={acols} rowKey={(r) => `${r.product_id}-${r.warehouse_id}`} exportName="availability" pageSize={10} empty={t('inv.noStock')} /></section>
      <div className="data-toolbar"><button className="btn btn-primary" onClick={() => setDlg(true)}>{t('inv.newReservation')}</button><button className="btn" onClick={() => act(() => request('POST', '/api/v1/inv/reservations/expire', {}))}>{t('inv.expireOld')}</button></div>
      {error && <p className="field-error" role="alert">{error}</p>}
      <section className="panel"><div className="panel-head"><h2>{t('inv.reservations')}</h2></div><DataTable rows={res.data ?? []} columns={rcols} rowKey={(r) => r.id} exportName="reservations" pageSize={10} empty={t('inv.noReservations')} /></section>
      {dlg && <ReserveDialog onClose={() => setDlg(false)} onDone={() => { setDlg(false); void refresh(); }} />}
    </>
  );
}

function ReserveDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useI18n();
  const whs = useInv<Warehouse[]>('inv-warehouses', '/api/v1/inv/warehouses');
  const [f, setF] = useState({ product: '', wh: '', qty: '', ref: '', exp: '' }); const [err, setErr] = useState<string | null>(null);
  const submit = async () => { setErr(null); try { await request('POST', '/api/v1/inv/reservations', { productId: f.product, warehouseId: f.wh, qty: f.qty, reference: f.ref || null, expiresOn: f.exp || null }); onDone(); } catch (e) { setErr((e as Error).message); } };
  return (
    <Modal title={t('inv.newReservation')} onClose={onClose}>
      <ProductSelect value={f.product} onChange={(v) => setF({ ...f, product: v })} />
      <SelectField label={t('inv.col.warehouse')} value={f.wh} onChange={(v) => setF({ ...f, wh: v })} options={[{ value: '', label: '—' }, ...(whs.data ?? []).filter((w) => !w.is_transit).map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))]} />
      <TextField label={t('inv.col.qty')} value={f.qty} onChange={(v) => setF({ ...f, qty: v })} />
      <TextField label={t('inv.reference')} value={f.ref} onChange={(v) => setF({ ...f, ref: v })} />
      <TextField label={t('inv.expiresOn')} type="date" value={f.exp} onChange={(v) => setF({ ...f, exp: v })} />
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!f.product || !f.wh || !f.qty} onClick={submit}>{t('inv.create')}</button></div>
    </Modal>
  );
}

interface CountRow { id: string; number: string; kind: string; status: string; warehouse_code: string; count_date: string; blind: boolean; line_count: number; counted_count: number }
interface CountLine { id: string; sku: string; product_name: string; lot_no: string | null; location_code: string; system_qty: string | null; counted_qty: string | null; variance: string | null; variance_value: string | null }
interface CountDetail extends CountRow { lines: CountLine[]; total_variance_value: string | null }
interface CycleRow { product_id: string; sku: string; name: string; abc: string; value: string; last_counted: string | null; days_since: number | null; due: boolean }

function Counts() {
  const { t } = useI18n();
  const list = useInv<CountRow[]>('inv-counts', '/api/v1/inv/counts');
  const [open, setOpen] = useState<string | null>(null); const [dlg, setDlg] = useState(false);
  const cols: Column<CountRow>[] = [
    { id: 'no', header: t('gl.col.number'), value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> },
    { id: 'kind', header: t('inv.col.type'), value: (r) => r.kind, format: (r) => t(`inv.ckind.${r.kind}` as never) },
    { id: 'wh', header: t('inv.col.warehouse'), value: (r) => r.warehouse_code }, { id: 'date', header: t('gl.col.date'), value: (r) => d10(r.count_date) },
    { id: 'prog', header: t('inv.progress'), value: (r) => r.counted_count, format: (r) => `${r.counted_count} / ${r.line_count}`, align: 'right' },
    { id: 'st', header: t('users.col.status'), value: (r) => r.status, render: (r) => <span className={`badge${r.status === 'posted' ? ' badge-active' : ''}`}>{t(`inv.cstatus.${r.status}` as never)}</span> },
  ];
  return (
    <>
      <div className="data-toolbar"><button className="btn btn-primary" onClick={() => setDlg(true)}>{t('inv.newCount')}</button></div>
      <section className="panel"><DataTable rows={list.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="counts" pageSize={10} empty={t('inv.noCounts')} /></section>
      {open && <CountDialog id={open} onClose={() => setOpen(null)} />}
      {dlg && <NewCountDialog onClose={() => setDlg(false)} onDone={(id) => { setDlg(false); setOpen(id); }} />}
    </>
  );
}

function NewCountDialog({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const { t } = useI18n();
  const refresh = useRefresh();
  const whs = useInv<Warehouse[]>('inv-warehouses', '/api/v1/inv/warehouses');
  const [wh, setWh] = useState(''); const [kind, setKind] = useState('full'); const [blind, setBlind] = useState(false); const [sel, setSel] = useState<Set<string>>(new Set()); const [err, setErr] = useState<string | null>(null);
  const cyc = useQuery({ queryKey: ['inv-cycle', wh], enabled: !!wh && kind === 'cycle', queryFn: () => request<CycleRow[]>('GET', `/api/v1/inv/counts/cycle-suggestions?warehouseId=${wh}`) });
  const submit = async () => { setErr(null); try { const c = await request<{ id: string }>('POST', '/api/v1/inv/counts', { kind, warehouseId: wh, blind, productIds: kind === 'cycle' ? [...sel] : undefined }); await refresh(); onDone(c.id); } catch (e) { setErr((e as Error).message); } };
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <Modal title={t('inv.newCount')} onClose={onClose}>
      <SelectField label={t('inv.col.warehouse')} value={wh} onChange={setWh} options={[{ value: '', label: '—' }, ...(whs.data ?? []).filter((w) => !w.is_transit).map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))]} />
      <SelectField label={t('inv.col.type')} value={kind} onChange={setKind} options={['full', 'cycle'].map((k) => ({ value: k, label: t(`inv.ckind.${k}` as never) }))} />
      <CheckField label={t('inv.blind')} checked={blind} onChange={setBlind} />
      {kind === 'cycle' && (
        <div style={{ maxHeight: 220, overflow: 'auto' }}>
          {(cyc.data ?? []).map((r) => <label key={r.product_id} className="check" style={{ display: 'flex', gap: 8 }}><input type="checkbox" checked={sel.has(r.product_id)} onChange={() => toggle(r.product_id)} /> <span className="badge">{r.abc}</span> {r.sku} · {r.name} · {r.last_counted ? d10(r.last_counted) : t('inv.neverCounted')} {r.due && <strong>· {t('inv.due')}</strong>}</label>)}
        </div>
      )}
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!wh || (kind === 'cycle' && !sel.size)} onClick={submit}>{t('inv.create')}</button></div>
    </Modal>
  );
}

function CountDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient(); const refresh = useRefresh();
  const q = useQuery({ queryKey: ['inv-count', id], queryFn: () => request<CountDetail>('GET', `/api/v1/inv/counts/${id}`) });
  const [vals, setVals] = useState<Record<string, string>>({}); const [err, setErr] = useState<string | null>(null);
  const d = q.data; const open = d?.status === 'counting';
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); await qc.invalidateQueries({ queryKey: ['inv-count', id] }); await refresh(); } catch (e) { setErr((e as Error).message); } };
  const save = () => run(async () => { const lines = Object.entries(vals).map(([lineId, v]) => ({ lineId, countedQty: v === '' ? null : v })); if (lines.length) await request('PUT', `/api/v1/inv/counts/${id}/lines`, { lines }); setVals({}); });
  return (
    <Modal wide title={d ? `${d.number} · ${d.warehouse_code}` : t('inv.tab.counts')} onClose={onClose}>
      {d && (
        <>
          <table className="table"><thead><tr><th>SKU</th><th>{t('inv.col.lot')}</th><th>{t('inv.col.location')}</th><th style={{ textAlign: 'right' }}>{t('inv.system')}</th><th style={{ textAlign: 'right' }}>{t('inv.counted')}</th><th style={{ textAlign: 'right' }}>{t('inv.variance')}</th><th style={{ textAlign: 'right' }}>{t('inv.value')}</th></tr></thead>
            <tbody>{d.lines.map((l) => (
              <tr key={l.id}><td>{l.sku}</td><td>{l.lot_no ?? '—'}</td><td>{l.location_code}</td><td style={{ textAlign: 'right' }}>{l.system_qty === null ? '•••' : qty(l.system_qty)}</td>
                <td style={{ textAlign: 'right' }}>{open ? <input aria-label={`${l.sku} counted`} style={{ width: 90, textAlign: 'right' }} value={vals[l.id] ?? (l.counted_qty === null ? '' : String(Number(l.counted_qty)))} onChange={(e) => setVals({ ...vals, [l.id]: e.target.value })} /> : l.counted_qty === null ? '—' : qty(l.counted_qty)}</td>
                <td style={{ textAlign: 'right' }} className={Number(l.variance) < 0 ? 'neg' : ''}>{l.variance === null ? '—' : qty(l.variance)}</td><td style={{ textAlign: 'right' }}>{l.variance_value === null ? '—' : money(l.variance_value)}</td></tr>))}</tbody></table>
          {d.total_variance_value !== null && <p><strong>{t('inv.totalVariance')}: {money(d.total_variance_value)}</strong></p>}
          {err && <p className="field-error" role="alert">{err}</p>}
          {open && <div className="row form-actions"><button className="btn" onClick={() => run(() => request('POST', `/api/v1/inv/counts/${id}/cancel`, {}))}>{t('inv.cancel')}</button><button className="btn" onClick={save}>{t('inv.save')}</button><button className="btn btn-primary" onClick={() => run(async () => { await save(); await request('POST', `/api/v1/inv/counts/${id}/post`, { skipUncounted: true }); })}>{t('inv.postCount')}</button></div>}
        </>
      )}
    </Modal>
  );
}
