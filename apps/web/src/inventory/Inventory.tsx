import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { CheckField, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';

interface Warehouse { id: string; code: string; name: string; allow_negative: boolean; is_transit: boolean; status: string; location_count: number; version: number }
interface Location { id: string; warehouse_id: string; warehouse_code: string; code: string; name: string; kind: string; status: string }
interface Level { product_id: string; sku: string; product_name: string; location_id: string; location_code: string; warehouse_code: string; is_transit: boolean; qty: string; uom: string }
interface Move { id: string; move_no: string; move_date: string; movement_type: string; sku: string; product_name: string; warehouse_code: string; location_code: string; qty: string; memo: string | null }
interface MovementType { code: string; name: string; direction: string; status: string }
interface Transfer { id: string; number: string; status: string; from_warehouse: string; to_warehouse: string; memo: string | null; line_count: number; created_at: string }
interface TransferDetail extends Transfer { lines: { id: string; sku: string; product_name: string; qty: string; received_qty: string; from_location: string; to_location: string }[] }
interface Product { id: string; sku: string; name: string; type: string }

const qty = (v: string | number) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 6 });
const today = () => new Date().toISOString().slice(0, 10);

export function Inventory() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'stock' | 'moves' | 'transfers' | 'warehouses'>('stock');
  const tabs = [['stock', 'inv.tab.stock'], ['moves', 'inv.tab.moves'], ['transfers', 'inv.tab.transfers'], ['warehouses', 'inv.tab.warehouses']] as const;
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.inv')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, k]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(k)}</button>)}</div>
      {tab === 'stock' && <Stock />}
      {tab === 'moves' && <Moves />}
      {tab === 'transfers' && <Transfers />}
      {tab === 'warehouses' && <Warehouses />}
    </>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="modal-backdrop" role="dialog" aria-label={title}><div className="modal"><div className="panel-head"><h2>{title}</h2><button className="btn-link" onClick={onClose} aria-label="close">✕</button></div><div style={{ padding: 16 }}>{children}</div></div></div>;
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
  const [f, setF] = useState({ type: 'RECEIPT', product: '', location: '', qty: '', date: today(), memo: '' });
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (v: string) => setF((s) => ({ ...s, [k]: v }));
  const usable = (types.data ?? []).filter((x) => x.direction !== 'transfer' && x.status === 'active');
  const submit = async () => {
    setErr(null);
    try { await request('POST', '/api/v1/inv/moves', { movementType: f.type, date: f.date, memo: f.memo || null, lines: [{ productId: f.product, locationId: f.location, qty: f.qty }] }); onDone(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Modal title={t('inv.postMove')} onClose={onClose}>
      <SelectField label={t('inv.col.type')} value={f.type} onChange={set('type')} options={usable.map((x) => ({ value: x.code, label: `${x.code} · ${x.name}` }))} />
      <ProductSelect value={f.product} onChange={set('product')} />
      <SelectField label={t('inv.col.location')} value={f.location} onChange={set('location')} options={[{ value: '', label: '—' }, ...(locs.data ?? []).filter((l) => l.kind !== 'transit').map((l) => ({ value: l.id, label: `${l.warehouse_code} / ${l.code} · ${l.name}` }))]} />
      <TextField label={t('inv.col.qty')} value={f.qty} onChange={set('qty')} hint={t('inv.qtyHint')} />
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
