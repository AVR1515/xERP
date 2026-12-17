import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal, d10, money } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';
import { applySync, changeFor, enqueue, isNetworkError, readQueue, totals, type CartLine, type QueuedSale } from './offline';

interface Register { id: string; code: string; name: string; warehouse_id: string; open_shift_id: string | null; active: boolean }
interface CatProduct { id: string; sku: string; name: string; type: string; price: string; onHand: string | null }
interface Catalog { taxRate: string; products: CatProduct[]; generatedAt: string }
interface Shift { id: string; number: string; status: string; register_code: string; opened_at: string; closed_at: string | null; opening_cash: string; counted_cash: string | null; expected_cash: string | null; variance: string | null; opened_by_email?: string;
  summary?: { sales: number; voided: number; total: string; tax: string; byMethod: Record<string, string>; netCash: string; payIn: string; payOut: string; expectedCash: string } }
interface SaleRow { id: string; number: string; sold_at: string; total: string; status: string; offline: boolean; late: boolean; register_code: string; shift_id: string; gl_posted: boolean }
interface Receipt { number: string; total: string; change: string; offline: boolean }
const store = typeof localStorage === 'undefined' ? { getItem: () => null, setItem: () => undefined } : localStorage;
const newId = () => crypto.randomUUID();
const useGet = <T,>(key: string, path: string, enabled = true) => {
  const { companyId } = useSession();
  return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) });
};

export function Pos() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'terminal' | 'shifts' | 'sales' | 'setup'>('terminal');
  const tabs = [['terminal', 'pos.tab.terminal'], ['shifts', 'pos.tab.shifts'], ['sales', 'pos.tab.sales'], ['setup', 'pos.tab.setup']] as const;
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.pos')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, k]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(k)}</button>)}</div>
      {tab === 'terminal' && <Terminal />}
      {tab === 'shifts' && <Shifts />}
      {tab === 'sales' && <Sales />}
      {tab === 'setup' && <Setup />}
    </>
  );
}

function Terminal() {
  const { t } = useI18n();
  const { companyId } = useSession();
  const qc = useQueryClient();
  const registers = useGet<Register[]>('pos-registers', '/api/v1/pos/registers');
  const [registerId, setRegisterId] = useState('');
  const reg = registerId || registers.data?.find((r) => r.active)?.id || '';
  const shift = useGet<Shift | { open: false }>('pos-shift', `/api/v1/pos/registers/${reg}/shift`, !!reg);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [forceOffline, setForceOffline] = useState(false); const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [queue, setQueue] = useState<QueuedSale[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]); const [search, setSearch] = useState('');
  const [tender, setTender] = useState(''); const [method, setMethod] = useState<'cash' | 'card'>('cash');
  const [err, setErr] = useState<string | null>(null); const [receipt, setReceipt] = useState<Receipt | null>(null); const [dialog, setDialog] = useState<'open' | 'close' | 'cash' | null>(null);
  const offline = forceOffline || !online;
  const cacheKey = `xerp.pos.catalog.${companyId}.${reg}`;
  useEffect(() => { if (companyId) setQueue(readQueue(store, companyId)); }, [companyId]);
  useEffect(() => { const on = () => setOnline(true), off = () => setOnline(false); window.addEventListener('online', on); window.addEventListener('offline', off); return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); }; }, []);
  useEffect(() => {
    if (!reg) return;
    let alive = true;
    const cached = store.getItem(cacheKey); if (cached) setCatalog(JSON.parse(cached) as Catalog);
    if (offline) return;
    request<Catalog>('GET', `/api/v1/pos/registers/${reg}/catalog`).then((c) => { if (alive) { setCatalog(c); store.setItem(cacheKey, JSON.stringify(c)); } }).catch(() => undefined);
    return () => { alive = false; };
  }, [reg, offline, cacheKey]);
  const sync = useCallback(async () => {
    if (!companyId) return;
    const q = readQueue(store, companyId); if (!q.length) return;
    try {
      const r = await request<{ results: { clientId: string; status: 'synced' | 'duplicate' | 'rejected'; error?: string }[] }>('POST', '/api/v1/pos/sales/sync', { sales: q.map((s) => ({ clientId: s.clientId, registerId: s.registerId, soldAt: s.soldAt, customerId: s.customerId, expectedTotal: s.expectedTotal, lines: s.lines, payments: s.payments })) });
      setQueue(applySync(store, companyId, r.results)); void qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('pos-') });
    } catch (e) { if (!isNetworkError(e)) setErr((e as Error).message); }
  }, [companyId, qc]);
  useEffect(() => { if (!offline && queue.length) void sync(); }, [offline, queue.length, sync]);

  const taxRate = catalog?.taxRate ?? '0';
  const tot = useMemo(() => totals(cart, taxRate), [cart, taxRate]);
  const products = (catalog?.products ?? []).filter((p) => !search || `${p.sku} ${p.name}`.toLowerCase().includes(search.toLowerCase())).slice(0, 24);
  const add = (p: CatProduct) => setCart((c) => { const i = c.findIndex((l) => l.productId === p.id); return i >= 0 ? c.map((l, k) => (k === i ? { ...l, qty: String(Number(l.qty) + 1) } : l)) : [...c, { productId: p.id, qty: '1', unitPrice: p.price }]; });
  const prod = (id: string) => catalog?.products.find((p) => p.id === id);
  const tendered = method === 'card' ? tot.total : tender;
  const change = changeFor(tot.total, tendered || '0');
  const shiftOpen = shift.data && 'id' in shift.data ? (shift.data as Shift) : null;

  const pay = async () => {
    setErr(null);
    const payments = [{ method, amount: method === 'card' ? tot.total : tender }];
    const sale: QueuedSale = { clientId: newId(), registerId: reg, soldAt: new Date().toISOString(), expectedTotal: tot.total, lines: cart, payments };
    const queueIt = () => { setQueue(enqueue(store, companyId!, sale)); setReceipt({ number: t('pos.pendingSync'), total: tot.total, change: method === 'cash' ? (change ?? '0.00') : '0.00', offline: true }); setCart([]); setTender(''); };
    if (offline) return queueIt();
    try {
      const r = await request<{ number: string; total: string; change_due: string }>('POST', '/api/v1/pos/sales', { clientId: sale.clientId, registerId: sale.registerId, expectedTotal: sale.expectedTotal, lines: sale.lines, payments: sale.payments });
      setReceipt({ number: r.number, total: r.total, change: r.change_due, offline: false }); setCart([]); setTender('');
      void qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('pos-') });
    } catch (e) { if (isNetworkError(e)) { setOnline(false); queueIt(); } else setErr((e as Error).message); }
  };
  const canPay = cart.length > 0 && !!shiftOpen && (method === 'card' || change !== null);

  return (
    <>
      {err && <div className="alert alert-error">{err}</div>}
      <section className="panel" style={{ padding: 16 }}>
        <div className="row" style={{ gap: 16, alignItems: 'end', flexWrap: 'wrap' }}>
          <SelectField label={t('pos.register')} value={reg} onChange={(v) => { setRegisterId(v); setCart([]); }} options={(registers.data ?? []).filter((r) => r.active).map((r) => ({ value: r.id, label: `${r.code} · ${r.name}` }))} />
          <div><span className="muted">{t('pos.shift')}</span><div>{shiftOpen ? <span className="badge">{shiftOpen.number}</span> : <span className="badge">{t('pos.noShift')}</span>}</div></div>
          <div><span className="muted">{t('pos.connection')}</span><div><span className="badge" style={offline ? { background: '#fdecea', color: '#a12622' } : undefined}>{offline ? t('pos.offline') : t('pos.online')}</span></div></div>
          <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={forceOffline} onChange={(e) => setForceOffline(e.target.checked)} />{t('pos.workOffline')}</label>
          <div><span className="muted">{t('pos.queued')}</span><div><strong>{queue.length}</strong> {queue.some((q) => q.error) && <span className="muted">· {t('pos.rejected')}: {queue.filter((q) => q.error).length}</span>}</div></div>
          {queue.length > 0 && <button className="btn" disabled={offline} onClick={() => void sync()}>{t('pos.syncNow')}</button>}
          <span style={{ flex: 1 }} />
          {!shiftOpen && reg && <button className="btn btn-primary" onClick={() => setDialog('open')}>{t('pos.openShift')}</button>}
          {shiftOpen && <button className="btn" onClick={() => setDialog('cash')}>{t('pos.cashMovement')}</button>}
          {shiftOpen && <button className="btn" onClick={() => setDialog('close')}>{t('pos.closeShift')}</button>}
        </div>
        {queue.some((q) => q.error) && <div className="alert alert-error" style={{ marginTop: 12 }}>{queue.filter((q) => q.error).map((q) => `${q.expectedTotal}: ${q.error}`).join(' · ')}</div>}
      </section>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,3fr) minmax(0,2fr)', gap: 16, marginTop: 16 }}>
        <section className="panel" style={{ padding: 16 }}>
          <TextField label={t('pos.search')} value={search} onChange={setSearch} />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))', gap: 8, marginTop: 12 }}>
            {products.map((p) => (
              <button key={p.id} className="btn" style={{ display: 'block', textAlign: 'left', height: 'auto', padding: 10 }} onClick={() => add(p)}>
                <div className="muted">{p.sku}</div><div>{p.name}</div><strong>{money(p.price)}</strong>{p.onHand !== null && <div className="muted">{t('pos.onHand')}: {Number(p.onHand)}</div>}
              </button>))}
          </div>
        </section>
        <section className="panel" style={{ padding: 16 }}>
          <div className="panel-head"><h2>{t('pos.cart')}</h2></div>
          {cart.length === 0 && <p className="muted">{t('pos.emptyCart')}</p>}
          {cart.map((l) => (
            <div key={l.productId} className="row" style={{ gap: 8, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid #e5e8ee' }}>
              <span style={{ flex: 1 }}>{prod(l.productId)?.name}<div className="muted">{money(l.unitPrice)}</div></span>
              <button className="btn" onClick={() => setCart((c) => c.flatMap((x) => (x.productId !== l.productId ? [x] : Number(x.qty) > 1 ? [{ ...x, qty: String(Number(x.qty) - 1) }] : [])))}>−</button>
              <span>{l.qty}</span><button className="btn" onClick={() => setCart((c) => c.map((x) => (x.productId === l.productId ? { ...x, qty: String(Number(x.qty) + 1) } : x)))}>+</button>
              <strong style={{ minWidth: 70, textAlign: 'right' }}>{money(totals([l], '0').total)}</strong>
            </div>))}
          <div style={{ marginTop: 12 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}><span className="muted">{t('sales.subtotal')}</span><span>{money(tot.subtotal)}</span></div>
            <div className="row" style={{ justifyContent: 'space-between' }}><span className="muted">{t('pos.tax')} {Number(taxRate) * 100}%</span><span>{money(tot.tax)}</span></div>
            <div className="row" style={{ justifyContent: 'space-between', fontSize: 22, marginTop: 4 }}><strong>{t('pos.total')}</strong><strong>{money(tot.total)}</strong></div>
          </div>
          <div className="row" style={{ gap: 8, marginTop: 12 }}>
            <button className={`btn${method === 'cash' ? ' btn-primary' : ''}`} onClick={() => setMethod('cash')}>{t('pos.cash')}</button>
            <button className={`btn${method === 'card' ? ' btn-primary' : ''}`} onClick={() => setMethod('card')}>{t('pos.card')}</button>
          </div>
          {method === 'cash' && <TextField label={t('pos.tendered')} value={tender} onChange={setTender} hint={change !== null && tender ? `${t('pos.change')}: ${money(change)}` : undefined} />}
          <FormActions><button className="btn btn-primary" disabled={!canPay} onClick={() => void pay()}>{t('pos.charge')} {money(tot.total)}</button></FormActions>
          {receipt && <div className="alert" style={{ marginTop: 12 }}><strong>{receipt.number}</strong> · {money(receipt.total)} · {t('pos.change')}: {money(receipt.change)} {receipt.offline && <span className="badge">{t('pos.savedOffline')}</span>}</div>}
        </section>
      </div>
      {dialog === 'open' && <OpenShift registerId={reg} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('pos-') }); }} />}
      {dialog === 'close' && shiftOpen && <CloseShift shift={shiftOpen} pending={queue.length} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('pos-') }); }} />}
      {dialog === 'cash' && shiftOpen && <CashMovement shiftId={shiftOpen.id} onClose={() => setDialog(null)} onDone={() => { setDialog(null); void qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('pos-') }); }} />}
    </>
  );
}

function OpenShift({ registerId, onClose, onDone }: { registerId: string; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n(); const [cash, setCash] = useState('100.00'); const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title={t('pos.openShift')} onClose={onClose}>
      {err && <div className="alert alert-error">{err}</div>}
      <TextField label={t('pos.openingCash')} value={cash} onChange={setCash} />
      <FormActions><button className="btn btn-primary" onClick={() => void request('POST', '/api/v1/pos/shifts', { registerId, openingCash: cash }).then(onDone).catch((e: Error) => setErr(e.message))}>{t('pos.openShift')}</button></FormActions>
    </Modal>
  );
}
function CashMovement({ shiftId, onClose, onDone }: { shiftId: string; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n(); const [kind, setKind] = useState('out'); const [amount, setAmount] = useState(''); const [reason, setReason] = useState(''); const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title={t('pos.cashMovement')} onClose={onClose}>
      {err && <div className="alert alert-error">{err}</div>}
      <SelectField label={t('pos.kind')} value={kind} onChange={setKind} options={[{ value: 'in', label: t('pos.payIn') }, { value: 'out', label: t('pos.payOut') }]} />
      <TextField label={t('gl.col.amount')} value={amount} onChange={setAmount} /><TextField label={t('sales.reason')} value={reason} onChange={setReason} />
      <FormActions><button className="btn btn-primary" disabled={!amount || !reason} onClick={() => void request('POST', `/api/v1/pos/shifts/${shiftId}/cash`, { kind, amount, reason }).then(onDone).catch((e: Error) => setErr(e.message))}>{t('proc.save')}</button></FormActions>
    </Modal>
  );
}
function CloseShift({ shift, pending, onClose, onDone }: { shift: Shift; pending: number; onClose: () => void; onDone: () => void }) {
  const { t } = useI18n(); const [counted, setCounted] = useState(''); const [notes, setNotes] = useState(''); const [err, setErr] = useState<string | null>(null); const [done, setDone] = useState<Shift | null>(null);
  const s = shift.summary;
  return (
    <Modal title={`${t('pos.closeShift')} · ${shift.number}`} onClose={done ? onDone : onClose}>
      {err && <div className="alert alert-error">{err}</div>}
      {pending > 0 && <div className="alert alert-error">{t('pos.syncFirst')} ({pending})</div>}
      {s && <div className="row" style={{ gap: 24, marginBottom: 12 }}>
        <div><span className="muted">{t('pos.salesCount')}</span><div>{s.sales}</div></div><div><span className="muted">{t('pos.total')}</span><div>{money(s.total)}</div></div>
        <div><span className="muted">{t('pos.cash')}</span><div>{money(s.netCash)}</div></div><div><span className="muted">{t('pos.card')}</span><div>{money(s.byMethod.card ?? '0')}</div></div>
      </div>}
      {!done && <>
        <TextField label={t('pos.countedCash')} value={counted} onChange={setCounted} /><TextField label={t('proc.comment')} value={notes} onChange={setNotes} />
        <FormActions><button className="btn btn-primary" disabled={!counted} onClick={() => void request<Shift>('POST', `/api/v1/pos/shifts/${shift.id}/close`, { countedCash: counted, notes: notes || null }).then(setDone).catch((e: Error) => setErr(e.message))}>{t('pos.closeShift')}</button></FormActions>
      </>}
      {done && <><div className="alert"><div>{t('pos.expectedCash')}: <strong>{money(done.expected_cash ?? '0')}</strong></div><div>{t('pos.countedCash')}: <strong>{money(done.counted_cash ?? '0')}</strong></div><div>{t('pos.variance')}: <strong>{money(done.variance ?? '0')}</strong></div></div><FormActions><button className="btn btn-primary" onClick={onDone}>OK</button></FormActions></>}
    </Modal>
  );
}

function Shifts() {
  const { t } = useI18n();
  const shifts = useGet<Shift[]>('pos-shifts', '/api/v1/pos/shifts');
  const cols: Column<Shift>[] = [
    { id: 'n', header: '#', value: (r) => r.number }, { id: 'r', header: t('pos.register'), value: (r) => r.register_code }, { id: 'o', header: t('pos.openedAt'), value: (r) => d10(r.opened_at) },
    { id: 'u', header: t('pos.cashier'), value: (r) => r.opened_by_email ?? '' }, { id: 's', header: t('home.col.status'), value: (r) => r.status, render: (r) => <span className="badge">{t(r.status === 'open' ? 'pos.open' : 'pos.closed')}</span> },
    { id: 'op', header: t('pos.openingCash'), value: (r) => Number(r.opening_cash), format: (r) => money(r.opening_cash), align: 'right' },
    { id: 'e', header: t('pos.expectedCash'), value: (r) => Number(r.expected_cash ?? 0), format: (r) => (r.expected_cash === null ? '—' : money(r.expected_cash)), align: 'right' },
    { id: 'c', header: t('pos.countedCash'), value: (r) => Number(r.counted_cash ?? 0), format: (r) => (r.counted_cash === null ? '—' : money(r.counted_cash)), align: 'right' },
    { id: 'v', header: t('pos.variance'), value: (r) => Number(r.variance ?? 0), format: (r) => (r.variance === null ? '—' : money(r.variance)), align: 'right' },
  ];
  return <section className="panel"><div className="panel-head"><h2>{t('pos.tab.shifts')}</h2></div><DataTable rows={shifts.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="pos-shifts" pageSize={15} empty={t('sales.none')} /></section>;
}

function Sales() {
  const { t } = useI18n(); const qc = useQueryClient(); const [err, setErr] = useState<string | null>(null);
  const sales = useGet<SaleRow[]>('pos-sales', '/api/v1/pos/sales');
  const cols: Column<SaleRow>[] = [
    { id: 'n', header: '#', value: (r) => r.number }, { id: 'd', header: t('sales.shipDate'), value: (r) => r.sold_at.slice(0, 16).replace('T', ' ') }, { id: 'r', header: t('pos.register'), value: (r) => r.register_code },
    { id: 'm', header: t('home.col.status'), value: (r) => r.status, render: (r) => <><span className="badge">{t(r.status === 'voided' ? 'pos.voided' : 'pos.completed')}</span>{r.offline && <span className="badge" style={{ marginLeft: 4 }}>{t('pos.offline')}</span>}</> },
    { id: 't', header: t('pos.total'), value: (r) => Number(r.total), format: (r) => money(r.total), align: 'right' },
    { id: 'a', header: '', value: (r) => r.id, render: (r) => r.status === 'completed' ? <button className="btn-link" onClick={() => { const reason = window.prompt(t('sales.reason')); if (reason) void request('POST', `/api/v1/pos/sales/${r.id}/void`, { reason }).then(() => qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('pos-') })).catch((e: ApiError) => setErr(e.message)); }}>{t('pos.void')}</button> : null },
  ];
  return <>{err && <div className="alert alert-error">{err}</div>}<section className="panel"><div className="panel-head"><h2>{t('pos.tab.sales')}</h2></div><DataTable rows={sales.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="pos-sales" pageSize={15} empty={t('sales.none')} /></section></>;
}

function Setup() {
  const { t } = useI18n(); const qc = useQueryClient(); const [err, setErr] = useState<string | null>(null); const [info, setInfo] = useState<string | null>(null);
  const settings = useGet<Record<string, string | null>>('pos-settings', '/api/v1/pos/settings');
  const accounts = useGet<{ id: string; code: string; name: string; type: string; is_postable: boolean }[]>('pos-accounts', '/api/v1/gl/accounts');
  const registers = useGet<Register[]>('pos-registers', '/api/v1/pos/registers');
  const warehouses = useGet<{ id: string; code: string; name: string }[]>('pos-wh', '/api/v1/inv/warehouses');
  const [reg, setReg] = useState({ code: '', name: '', warehouseId: '' }); const [rate, setRate] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('pos-') });
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); await refresh(); } catch (e) { setErr((e as Error).message); } };
  const fields: [string, string, string][] = [['cashAccountId', 'pos.acc.cash', 'asset'], ['cardAccountId', 'pos.acc.card', 'asset'], ['revenueAccountId', 'pos.acc.revenue', 'revenue'], ['taxAccountId', 'pos.acc.tax', 'liability'], ['overShortAccountId', 'pos.acc.overShort', 'expense']];
  const rcols: Column<Register>[] = [{ id: 'c', header: t('pos.register'), value: (r) => r.code }, { id: 'n', header: t('org.col.name'), value: (r) => r.name }, { id: 'a', header: t('home.col.status'), value: (r) => String(r.active), render: (r) => <button className="btn-link" onClick={() => void run(() => request('PATCH', `/api/v1/pos/registers/${r.id}`, { active: !r.active }))}>{r.active ? t('sales.deactivate') : t('sales.activate')}</button> }];
  return (
    <>
      {err && <div className="alert alert-error">{err}</div>}{info && <div className="alert">{info}</div>}
      <section className="panel" style={{ padding: 16 }}>
        <div className="panel-head"><h2>{t('pos.accounts')}</h2></div>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
          {fields.map(([k, label, type]) => <SelectField key={k} label={t(label as never)} value={settings.data?.[k] ?? ''} onChange={(v) => void run(() => request('PUT', '/api/v1/pos/settings', { [k]: v || null }))} options={[{ value: '', label: '—' }, ...(accounts.data ?? []).filter((a) => a.type === type && a.is_postable).map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))]} />)}
          <TextField label={t('pos.taxRate')} value={rate ?? settings.data?.taxRate ?? '0'} onChange={setRate} hint="0.115 = 11.5%" />
          <button className="btn btn-primary" disabled={rate === null} onClick={() => void run(async () => { await request('PUT', '/api/v1/pos/settings', { taxRate: rate }); setRate(null); })}>{t('proc.save')}</button>
          <button className="btn" onClick={() => void run(async () => { const r = await request<{ posted: number; pendingSales: number }>('POST', '/api/v1/pos/gl/post-pending', {}); setInfo(`${r.posted}/${r.pendingSales}`); })}>{t('pos.postPending')}</button>
        </div>
      </section>
      <section className="panel"><div className="panel-head"><h2>{t('pos.registers')}</h2></div>
        <DataTable rows={registers.data ?? []} columns={rcols} rowKey={(r) => r.id} exportName="pos-registers" pageSize={10} empty={t('sales.none')} />
        <div className="row" style={{ gap: 12, alignItems: 'end', padding: 16 }}>
          <TextField label={t('pos.register')} value={reg.code} onChange={(v) => setReg({ ...reg, code: v })} /><TextField label={t('org.col.name')} value={reg.name} onChange={(v) => setReg({ ...reg, name: v })} />
          <SelectField label={t('inv.col.warehouse')} value={reg.warehouseId} onChange={(v) => setReg({ ...reg, warehouseId: v })} options={[{ value: '', label: '—' }, ...(warehouses.data ?? []).map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` }))]} />
          <button className="btn btn-primary" disabled={!reg.code || !reg.name || !reg.warehouseId} onClick={() => void run(async () => { await request('POST', '/api/v1/pos/registers', reg); setReg({ code: '', name: '', warehouseId: '' }); })}>{t('sales.add')}</button>
        </div>
      </section>
    </>
  );
}
