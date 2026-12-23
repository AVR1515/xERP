import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const m2 = (v: string) => Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const useGet = <T,>(key: string, path: string) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) }); };
function useAct() {
  const qc = useQueryClient(); const [bad, setBad] = useState<string | null>(null);
  return { bad, act: async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); return true; } catch (e) { setBad((e as Error).message); return false; } } };
}

interface Row { id: string; number: string; incoterm: string; mode: string; origin_country: string; status: string; value: string; supplier: string | null; entry_no: string | null }
interface Detail { id: string; number: string; status: string; incoterm: string; mode: string; risk: string; originCountry: string; entryNo: string | null;
  lines: { id: string; sku: string; hts_code: string; qty: string; value: string; duty_percent: string | null; duty: string }[]; costs: { id: string; kind: string; description: string; amount: string; borne_by: string }[]; docs: { doc_type: string; reference: string | null; received: boolean }[];
  landed: { goodsValue: string; duty: string; mpf: string; hmf: string; buyerCosts: string; sellerCosts: string; totalLanded: string; lines: { id: string; allocated: string; unitLanded: string }[] } }
interface Tariff { id: string; hts_code: string; description: string; origin_country: string | null; duty_percent: string; valid_from: string }
interface Product { id: string; sku: string; name: string; type: string }

function ImportModal({ id, can, onClose }: { id: string; can: { manage: boolean; land: boolean }; onClose: () => void }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const d = useGet<Detail>('trade-imp', `/api/v1/trade/imports/${id}`); const g = d.data;
  const [cost, setCost] = useState({ kind: 'freight', description: '', amount: '' }); const [moves, setMoves] = useState(''); const [entry, setEntry] = useState('');
  const post = (path: string, body?: object) => void act(() => request('POST', `/api/v1/trade/imports/${id}/${path}`, body ?? {}));
  const open = g && !['landed', 'cancelled'].includes(g.status);
  return (
    <Modal title={`${t('trade.import')} ${g?.number ?? ''}`} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      {g && <p className="muted">{g.incoterm} ({g.risk}) · {g.mode} · {g.originCountry} · {t(k(`trade.st.${g.status}`))}{g.entryNo ? ` · ${g.entryNo}` : ''}</p>}
      <table className="data-table" style={{ width: '100%' }}><thead><tr><th>SKU</th><th>HTS</th><th style={{ textAlign: 'right' }}>{t('qa.qty')}</th><th style={{ textAlign: 'right' }}>{t('trade.value')}</th><th style={{ textAlign: 'right' }}>{t('trade.dutyPct')}</th><th style={{ textAlign: 'right' }}>{t('trade.duty')}</th><th style={{ textAlign: 'right' }}>{t('trade.unitLanded')}</th></tr></thead>
        <tbody>{(g?.lines ?? []).map((l) => <tr key={l.id}><td>{l.sku}</td><td>{l.hts_code}</td><td style={{ textAlign: 'right' }}>{Number(l.qty)}</td><td style={{ textAlign: 'right' }}>{m2(l.value)}</td><td style={{ textAlign: 'right' }}>{l.duty_percent ? Number(l.duty_percent) : '—'}</td><td style={{ textAlign: 'right' }}>{m2(l.duty)}</td><td style={{ textAlign: 'right' }}><strong>{m2(g!.landed.lines.find((x) => x.id === l.id)?.unitLanded ?? '0')}</strong></td></tr>)}</tbody></table>
      {g && <div style={{ display: 'flex', gap: 12, margin: '12px 0', flexWrap: 'wrap' }}>{([['trade.goods', g.landed.goodsValue], ['trade.duty', g.landed.duty], ['MPF + HMF', String(Number(g.landed.mpf) + Number(g.landed.hmf))], ['trade.buyerCosts', g.landed.buyerCosts], ['trade.sellerCosts', g.landed.sellerCosts], ['trade.totalLanded', g.landed.totalLanded]] as const).map(([l, v]) => <div key={l} className="panel" style={{ padding: '8px 14px' }}><div className="muted" style={{ fontSize: 12 }}>{l.startsWith('trade.') ? t(k(l)) : l}</div><div style={{ fontWeight: 600 }}>{m2(v)}</div></div>)}</div>}
      <h3>{t('trade.costs')}</h3><ul>{(g?.costs ?? []).map((c) => <li key={c.id}>{t(k(`trade.kind.${c.kind}`))} — {c.description}: <strong>{m2(c.amount)}</strong> <span className="muted">({t(k(`trade.by.${c.borne_by}`))})</span></li>)}</ul>
      {can.manage && open && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}><SelectField label={t('trade.kind')} value={cost.kind} onChange={(v) => setCost({ ...cost, kind: v })} options={['origin', 'freight', 'insurance', 'destination', 'brokerage', 'other'].map((x) => ({ value: x, label: t(k(`trade.kind.${x}`)) }))} /><TextField label={t('trade.description')} value={cost.description} onChange={(v) => setCost({ ...cost, description: v })} /><TextField label={t('trade.amount')} value={cost.amount} onChange={(v) => setCost({ ...cost, amount: v })} /><button className="btn" disabled={!cost.description || !cost.amount} onClick={() => void act(async () => { await request('POST', `/api/v1/trade/imports/${id}/costs`, cost); setCost({ ...cost, description: '', amount: '' }); })}>{t('tms.add')}</button></div>}
      <h3>{t('trade.documents')}</h3><div>{(g?.docs ?? []).map((x) => <label key={x.doc_type} style={{ marginRight: 16 }}><input type="checkbox" disabled={!can.manage || !open} checked={x.received} onChange={(e) => void act(() => request('PUT', `/api/v1/trade/imports/${id}/documents`, { docType: x.doc_type, received: e.target.checked, reference: x.reference }))} /> {x.doc_type}</label>)}</div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 12, flexWrap: 'wrap' }}>
        {can.manage && g?.status === 'draft' && <><TextField label={t('trade.entryNo')} value={entry} onChange={setEntry} /><button className="btn btn-primary" onClick={() => post('file', entry ? { entryNo: entry } : {})}>{t('trade.file')}</button></>}
        {can.manage && g?.status === 'filed' && <button className="btn btn-primary" onClick={() => post('clear')}>{t('trade.clear')}</button>}
        {can.land && g?.status === 'cleared' && <><TextField label={t('trade.moveIds')} value={moves} onChange={setMoves} /><button className="btn btn-primary" disabled={!moves} onClick={() => post('land', { moveIds: moves.split(/[\s,]+/).filter(Boolean) })}>{t('trade.land')}</button></>}
        {can.manage && g && ['draft', 'filed'].includes(g.status) && <button className="btn" onClick={() => post('cancel')}>{t('wms.ts.cancelled')}</button>}</div>
    </Modal>
  );
}

function Imports({ can }: { can: { manage: boolean; land: boolean } }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const list = useGet<Row[]>('trade-list', '/api/v1/trade/imports'); const prods = useGet<Product[]>('trade-prods', '/api/v1/catalog/products'); const terms = useGet<{ code: string; seaOnly: boolean }[]>('trade-terms', '/api/v1/trade/incoterms');
  const [f, setF] = useState({ incoterm: 'FOB', mode: 'sea', origin: '', product: '', hts: '', qty: '', price: '' }); const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      {can.manage && <section className="panel" style={{ padding: 16, marginBottom: 16 }}><div className="panel-head"><h2>{t('trade.newImport')}</h2></div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <SelectField label="Incoterm" value={f.incoterm} onChange={(v) => setF({ ...f, incoterm: v })} options={(terms.data ?? []).map((x) => ({ value: x.code, label: x.code }))} />
          <SelectField label={t('tms.mode')} value={f.mode} onChange={(v) => setF({ ...f, mode: v })} options={['sea', 'air', 'road', 'rail'].map((x) => ({ value: x, label: x }))} />
          <TextField label={t('trade.origin')} value={f.origin} onChange={(v) => setF({ ...f, origin: v })} />
          <SelectField label={t('mfg.product')} value={f.product} onChange={(v) => setF({ ...f, product: v })} options={[{ value: '', label: '—' }, ...(prods.data ?? []).filter((p) => p.type === 'goods').map((p) => ({ value: p.id, label: p.sku }))]} />
          <TextField label="HTS" value={f.hts} onChange={(v) => setF({ ...f, hts: v })} /><TextField label={t('qa.qty')} value={f.qty} onChange={(v) => setF({ ...f, qty: v })} /><TextField label={t('trade.unitPrice')} value={f.price} onChange={(v) => setF({ ...f, price: v })} />
          <button className="btn btn-primary" disabled={!f.origin || !f.product || !f.hts || !f.qty || !f.price} onClick={() => void act(async () => { const r = await request<{ id: string }>('POST', '/api/v1/trade/imports', { incoterm: f.incoterm, mode: f.mode, originCountry: f.origin, lines: [{ productId: f.product, htsCode: f.hts, qty: f.qty, unitValue: f.price }] }); setOpen(r.id); })}>{t('tms.create')}</button></div></section>}
      <DataTable rows={list.data ?? []} rowKey={(r) => r.id} exportName="imports" columns={[
        { id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> }, { id: 'i', header: 'Incoterm', value: (r) => r.incoterm }, { id: 'o', header: t('trade.origin'), value: (r) => r.origin_country }, { id: 'm', header: t('tms.mode'), value: (r) => r.mode },
        { id: 'e', header: t('trade.entryNo'), value: (r) => r.entry_no ?? '' }, { id: 'v', header: t('trade.value'), value: (r) => Number(r.value), format: (r) => m2(r.value), align: 'right' }, { id: 's', header: t('hcm.status'), value: (r) => r.status, format: (r) => t(k(`trade.st.${r.status}`)) }]} />
      {open && <ImportModal id={open} can={can} onClose={() => setOpen(null)} />}
    </>
  );
}

function Tariffs({ can }: { can: boolean }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const rows = useGet<Tariff[]>('trade-tar', '/api/v1/trade/tariffs'); const [f, setF] = useState({ hts: '', desc: '', origin: '', pct: '' });
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <DataTable rows={rows.data ?? []} rowKey={(r) => r.id} exportName="tariffs" columns={[{ id: 'h', header: 'HTS', value: (r) => r.hts_code }, { id: 'd', header: t('trade.description'), value: (r) => r.description }, { id: 'o', header: t('trade.origin'), value: (r) => r.origin_country ?? '', format: (r) => r.origin_country ?? t('trade.anyOrigin') }, { id: 'p', header: t('trade.dutyPct'), value: (r) => Number(r.duty_percent), align: 'right' }, { id: 'f', header: t('tms.validFrom'), value: (r) => r.valid_from }]} />
      {can && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginTop: 8, flexWrap: 'wrap' }}><TextField label="HTS" value={f.hts} onChange={(v) => setF({ ...f, hts: v })} /><TextField label={t('trade.description')} value={f.desc} onChange={(v) => setF({ ...f, desc: v })} /><TextField label={t('trade.origin')} value={f.origin} onChange={(v) => setF({ ...f, origin: v })} /><TextField label={t('trade.dutyPct')} value={f.pct} onChange={(v) => setF({ ...f, pct: v })} />
        <button className="btn btn-primary" disabled={!f.hts || !f.desc || !f.pct} onClick={() => void act(async () => { await request('POST', '/api/v1/trade/tariffs', { htsCode: f.hts, description: f.desc, originCountry: f.origin || null, dutyPercent: f.pct, validFrom: new Date().toISOString().slice(0, 10) }); setF({ hts: '', desc: '', origin: '', pct: '' }); })}>{t('tms.add')}</button></div>}
    </>
  );
}

function Incoterms() {
  const { t } = useI18n(); const r = useGet<{ code: string; seaOnly: boolean; sellerBears: string[]; riskTransfer: string }[]>('trade-terms', '/api/v1/trade/incoterms');
  return <DataTable rows={r.data ?? []} rowKey={(x) => x.code} exportName="incoterms" columns={[{ id: 'c', header: 'Incoterm 2020', value: (x) => x.code }, { id: 's', header: t('trade.seaOnly'), value: (x) => (x.seaOnly ? 1 : 0), format: (x) => (x.seaOnly ? '✓' : '') }, { id: 'b', header: t('trade.sellerBears'), value: (x) => x.sellerBears.length, format: (x) => x.sellerBears.map((y) => t(k(`trade.kind.${y}`))).join(', ') || '—' }, { id: 'r', header: t('trade.risk'), value: (x) => x.riskTransfer }]} />;
}

export function Trade() {
  const { t } = useI18n(); const { me } = useSession(); const has = (p: string) => !!me?.permissions.includes(p); const [tab, setTab] = useState<'imports' | 'tariffs' | 'terms'>('imports');
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.trade')}</h1></div></div>
      <div className="tabs">{([['imports', 'trade.imports'], ['tariffs', 'trade.tariffs'], ['terms', 'trade.incoterms']] as const).map(([id, l]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(l)}</button>)}</div>
      {tab === 'imports' && <Imports can={{ manage: has('trade.imports.manage'), land: has('trade.imports.land') }} />}{tab === 'tariffs' && <Tariffs can={has('trade.tariffs.manage')} />}{tab === 'terms' && <Incoterms />}
    </div>
  );
}
