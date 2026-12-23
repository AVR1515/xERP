import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { d10, Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const err = (e: unknown) => (e as Error).message;
const n6 = (v: string) => Number(v);
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };

interface Plan { id: string; code: string; name: string; sku: string; product_id: string; blocking: boolean; status: string; characteristics: number }
interface PlanDetail { id: string; chars: { id: string; name: string; kind: string; unit: string | null; min_value: string | null; max_value: string | null; critical: boolean }[] }
interface Inspection { id: string; number: string; plan_code: string; sku: string; order_number: string | null; lot_ref: string | null; qty_inspected: string; qty_rejected: string; status: string }
interface Ncr { id: string; number: string; sku: string; description: string; severity: string; quantity: string; disposition: string | null; status: string; capas: number }
interface Capa { id: string; number: string; kind: string; title: string; status: string; due_date: string | null; ncr_number: string | null; actions: number; done: number }
interface Summary { inspections: number; failed: number; passRate: string | null; defectRate: string | null; openNcrs: number; openCapas: number; overdueCapas: number; pendingInspections: number }
const sevColor = (s: string) => (s === 'critical' ? '#a1262b' : s === 'major' ? '#9a5b00' : undefined);

function useAct() {
  const qc = useQueryClient(); const [bad, setBad] = useState<string | null>(null);
  return { bad, act: async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); return true; } catch (e) { setBad(err(e)); return false; } } };
}

function ResultsForm({ ins, onClose }: { ins: Inspection; onClose: () => void }) {
  const { t } = useI18n(); const { bad, act } = useAct(); const plans = useGet<Plan[]>('qa-plans', '/api/v1/qa/plans'); const plan = plans.data?.find((p) => p.code === ins.plan_code);
  const det = useGet<PlanDetail>('qa-plan', `/api/v1/qa/plans/${plan?.id}`, !!plan); const [v, setV] = useState<Record<string, string>>({}); const [rej, setRej] = useState('');
  const submit = () => act(async () => { await request('POST', `/api/v1/qa/inspections/${ins.id}/results`, { results: (det.data?.chars ?? []).map((c) => (c.kind === 'measure' ? { charId: c.id, value: v[c.id] ?? '' } : { charId: c.id, passed: (v[c.id] ?? 'pass') === 'pass' })), ...(rej ? { rejectedQuantity: rej } : {}) }); onClose(); });
  return (
    <Modal title={`${t('qa.record')} · ${ins.number}`} onClose={onClose}>
      {bad && <div className="alert alert-error">{bad}</div>}
      {(det.data?.chars ?? []).map((c) => c.kind === 'measure'
        ? <TextField key={c.id} label={`${c.name} (${c.min_value ?? '…'} – ${c.max_value ?? '…'} ${c.unit ?? ''})`} value={v[c.id] ?? ''} onChange={(x) => setV({ ...v, [c.id]: x })} />
        : <SelectField key={c.id} label={`${c.name}${c.critical ? ' *' : ''}`} value={v[c.id] ?? 'pass'} onChange={(x) => setV({ ...v, [c.id]: x })} options={[{ value: 'pass', label: t('qa.pass') }, { value: 'fail', label: t('qa.fail') }]} />)}
      <TextField label={t('qa.rejected')} value={rej} onChange={setRej} />
      <button className="btn btn-primary" onClick={() => void submit()}>{t('inv.save')}</button>
    </Modal>
  );
}

function InspectionsTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const rows = useGet<Inspection[]>('qa-ins', '/api/v1/qa/inspections'); const plans = useGet<Plan[]>('qa-plans', '/api/v1/qa/plans'); const { bad, act } = useAct();
  const [f, setF] = useState({ planId: '', quantity: '', lotRef: '' }); const [rec, setRec] = useState<Inspection | null>(null);
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      {can('qa.inspections.execute') && <div style={{ display: 'flex', gap: 8, alignItems: 'end', marginBottom: 12, flexWrap: 'wrap' }}>
        <SelectField label={t('qa.plan')} value={f.planId} onChange={(v) => setF({ ...f, planId: v })} options={[{ value: '', label: '—' }, ...(plans.data ?? []).filter((p) => p.status === 'active').map((p) => ({ value: p.id, label: `${p.code} · ${p.sku}` }))]} />
        <TextField label={t('qa.qty')} value={f.quantity} onChange={(v) => setF({ ...f, quantity: v })} /><TextField label={t('qa.lot')} value={f.lotRef} onChange={(v) => setF({ ...f, lotRef: v })} />
        <button className="btn btn-primary" disabled={!f.planId || !f.quantity} onClick={() => void act(async () => { await request('POST', '/api/v1/qa/inspections', { planId: f.planId, quantity: f.quantity, lotRef: f.lotRef || null }); setF({ planId: '', quantity: '', lotRef: '' }); })}>{t('qa.newInspection')}</button></div>}
      <DataTable rows={rows.data ?? []} rowKey={(r) => r.id} exportName="inspections" columns={[
        { id: 'n', header: '#', value: (r) => r.number }, { id: 'p', header: t('qa.plan'), value: (r) => r.plan_code }, { id: 's', header: 'SKU', value: (r) => r.sku }, { id: 'o', header: t('qa.order'), value: (r) => r.order_number ?? '' }, { id: 'l', header: t('qa.lot'), value: (r) => r.lot_ref ?? '' },
        { id: 'q', header: t('qa.qty'), value: (r) => n6(r.qty_inspected), align: 'right' }, { id: 'r', header: t('qa.rejected'), value: (r) => n6(r.qty_rejected), align: 'right' },
        { id: 'st', header: t('hcm.status'), value: (r) => r.status, render: (r) => r.status === 'open' && can('qa.inspections.execute') ? <button className="btn btn-small" onClick={() => setRec(r)}>{t('qa.record')}</button> : <span style={{ color: r.status === 'failed' ? '#a1262b' : undefined }}>{t(k(`qa.is.${r.status}`))}</span> },
      ]} />
      {rec && <ResultsForm ins={rec} onClose={() => setRec(null)} />}
    </>
  );
}

function NcrTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const rows = useGet<Ncr[]>('qa-ncr', '/api/v1/qa/ncrs'); const { bad, act } = useAct(); const [d, setD] = useState<Record<string, string>>({});
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <DataTable rows={rows.data ?? []} rowKey={(r) => r.id} exportName="ncrs" columns={[
        { id: 'n', header: '#', value: (r) => r.number }, { id: 's', header: 'SKU', value: (r) => r.sku }, { id: 'd', header: t('qa.description'), value: (r) => r.description },
        { id: 'v', header: t('qa.severity'), value: (r) => r.severity, render: (r) => <span style={{ color: sevColor(r.severity), fontWeight: r.severity === 'critical' ? 600 : undefined }}>{t(k(`qa.sev.${r.severity}`))}</span> }, { id: 'q', header: t('qa.qty'), value: (r) => n6(r.quantity), align: 'right' },
        { id: 'st', header: t('hcm.status'), value: (r) => r.status, render: (r) => !can('qa.ncr.manage') ? <span>{t(k(`qa.ns.${r.status}`))}</span> : r.status === 'open'
          ? <span><select value={d[r.id] ?? 'rework'} onChange={(e) => setD({ ...d, [r.id]: e.target.value })}>{['use_as_is', 'rework', 'scrap', 'return_to_vendor'].map((x) => <option key={x} value={x}>{t(k(`qa.disp.${x}`))}</option>)}</select> <button className="btn btn-small" onClick={() => void act(() => request('POST', `/api/v1/qa/ncrs/${r.id}/disposition`, { disposition: d[r.id] ?? 'rework' }))}>{t('qa.dispose')}</button></span>
          : r.status === 'dispositioned' ? <span>{t(k(`qa.disp.${r.disposition}`))} <button className="btn btn-small" onClick={() => void act(() => request('POST', `/api/v1/qa/ncrs/${r.id}/close`))}>{t('qa.close')}</button> {r.capas === 0 && <button className="btn-link" onClick={() => void act(() => request('POST', '/api/v1/qa/capas', { ncrId: r.id, kind: 'corrective', title: `${r.number}: ${r.description.slice(0, 80)}` }))}>{t('qa.openCapa')}</button>}</span> : <span className="muted">{t('qa.ns.closed')}</span> },
      ]} />
    </>
  );
}

function CapaTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const rows = useGet<Capa[]>('qa-capa', '/api/v1/qa/capas'); const { bad, act } = useAct(); const [open, setOpen] = useState<string | null>(null); const [txt, setTxt] = useState('');
  const det = useGet<{ id: string; status: string; actions: { id: string; description: string; assignee: string | null; done_at: string | null }[] }>('qa-capa-d', `/api/v1/qa/capas/${open}`, !!open);
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <DataTable rows={rows.data ?? []} rowKey={(r) => r.id} exportName="capas" columns={[
        { id: 'n', header: '#', value: (r) => r.number }, { id: 't', header: t('qa.title'), value: (r) => r.title }, { id: 'k', header: t('qa.type'), value: (r) => r.kind, format: (r) => t(k(`qa.kind.${r.kind}`)) }, { id: 'c', header: 'NCR', value: (r) => r.ncr_number ?? '' },
        { id: 'a', header: t('qa.actions'), value: (r) => r.done, format: (r) => `${r.done}/${r.actions}`, align: 'right' }, { id: 'd', header: t('qa.due'), value: (r) => r.due_date ?? '', format: (r) => (r.due_date ? d10(r.due_date) : '') },
        { id: 's', header: t('hcm.status'), value: (r) => r.status, render: (r) => <button className="btn-link" onClick={() => setOpen(open === r.id ? null : r.id)}>{t(k(`qa.cs.${r.status}`))}</button> },
      ]} />
      {open && det.data && <section className="panel" style={{ padding: 16, marginTop: 12 }}>
        <div className="panel-head"><h2>{t('qa.actions')}</h2></div>
        <ul>{det.data.actions.map((a) => <li key={a.id}>{a.done_at ? '✔ ' : ''}{a.description}{a.assignee ? ` · ${a.assignee}` : ''} {!a.done_at && can('qa.capa.manage') && <button className="btn-link" onClick={() => void act(() => request('POST', `/api/v1/qa/capas/${open}/actions/${a.id}/done`))}>{t('qa.markDone')}</button>}</li>)}</ul>
        {can('qa.capa.manage') && det.data.status !== 'closed' && <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          {det.data.status !== 'verified' && <><TextField label={t('qa.newAction')} value={txt} onChange={setTxt} /><button className="btn" disabled={!txt} onClick={() => void act(async () => { await request('POST', `/api/v1/qa/capas/${open}/actions`, { description: txt }); setTxt(''); })}>{t('qa.addAction')}</button>
            <button className="btn" onClick={() => { const e = window.prompt(t('qa.effectiveness')); if (e) void act(() => request('POST', `/api/v1/qa/capas/${open}/verify`, { effectiveness: e })); }}>{t('qa.verify')}</button></>}
          {det.data.status === 'verified' && <button className="btn btn-primary" onClick={() => void act(() => request('POST', `/api/v1/qa/capas/${open}/close`))}>{t('qa.close')}</button>}
        </div>}
      </section>}
    </>
  );
}

function PlansTab({ can }: { can: (p: string) => boolean }) {
  const { t } = useI18n(); const rows = useGet<Plan[]>('qa-plans', '/api/v1/qa/plans'); const products = useGet<{ id: string; sku: string; name: string; type: string }[]>('qa-products', '/api/v1/catalog/products'); const { bad, act } = useAct();
  const [f, setF] = useState({ code: '', name: '', productId: '', blocking: false, cname: '', min: '', max: '' });
  return (
    <>
      {bad && <div className="alert alert-error">{bad}</div>}
      <DataTable rows={rows.data ?? []} rowKey={(r) => r.id} exportName="qa-plans" columns={[
        { id: 'c', header: t('qa.code'), value: (r) => r.code }, { id: 'n', header: t('qa.name'), value: (r) => r.name }, { id: 's', header: 'SKU', value: (r) => r.sku }, { id: 'h', header: t('qa.chars'), value: (r) => r.characteristics, align: 'right' },
        { id: 'b', header: t('qa.blocking'), value: (r) => (r.blocking ? 1 : 0), format: (r) => (r.blocking ? t('qa.yes') : '') }, { id: 'st', header: t('hcm.status'), value: (r) => r.status },
      ]} />
      {can('qa.plans.manage') && <section className="panel" style={{ padding: 16, marginTop: 12 }}>
        <div className="panel-head"><h2>{t('qa.newPlan')}</h2></div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap' }}>
          <TextField label={t('qa.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} /><TextField label={t('qa.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} />
          <SelectField label={t('mfg.product')} value={f.productId} onChange={(v) => setF({ ...f, productId: v })} options={[{ value: '', label: '—' }, ...(products.data ?? []).filter((p) => p.type === 'goods').map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}` }))]} />
          <TextField label={t('qa.firstChar')} value={f.cname} onChange={(v) => setF({ ...f, cname: v })} /><TextField label="Min" value={f.min} onChange={(v) => setF({ ...f, min: v })} /><TextField label="Max" value={f.max} onChange={(v) => setF({ ...f, max: v })} />
          <label style={{ display: 'flex', gap: 4 }}><input type="checkbox" checked={f.blocking} onChange={(e) => setF({ ...f, blocking: e.target.checked })} />{t('qa.blocking')}</label>
          <button className="btn btn-primary" disabled={!f.code || !f.name || !f.productId || !f.cname} onClick={() => void act(async () => { await request('POST', '/api/v1/qa/plans', { code: f.code, name: f.name, productId: f.productId, blocking: f.blocking, chars: [f.min || f.max ? { name: f.cname, kind: 'measure', minValue: f.min || null, maxValue: f.max || null } : { name: f.cname, kind: 'pass_fail' }] }); setF({ code: '', name: '', productId: '', blocking: false, cname: '', min: '', max: '' }); })}>{t('inv.save')}</button></div>
      </section>}
    </>
  );
}

export function Quality() {
  const { t } = useI18n(); const { me } = useSession(); const can = (p: string) => !!me?.permissions.includes(p); const [tab, setTab] = useState<'ins' | 'ncr' | 'capa' | 'plans'>('ins');
  const s = useGet<Summary>('qa-sum', '/api/v1/qa/summary', can('qa.inspections.read'));
  const tile = (label: string, v: string, warn = false) => <div className="panel" style={{ padding: '10px 16px', minWidth: 150 }}><div className="muted" style={{ fontSize: 12 }}>{label}</div><div style={{ fontSize: 22, fontWeight: 600, color: warn ? '#a1262b' : undefined }}>{v}</div></div>;
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.operations')}</div><h1>{t('nav.quality')}</h1></div></div>
      {s.data && <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
        {tile(t('qa.passRate'), s.data.passRate ? `${s.data.passRate}%` : '—')}{tile(t('qa.defectRate'), s.data.defectRate ? `${s.data.defectRate}%` : '—')}{tile(t('qa.openNcrs'), String(s.data.openNcrs), s.data.openNcrs > 0)}{tile(t('qa.openCapas'), String(s.data.openCapas))}{tile(t('qa.overdueCapas'), String(s.data.overdueCapas), s.data.overdueCapas > 0)}</div>}
      <div className="tabs">
        {can('qa.inspections.read') && <button className={`tab${tab === 'ins' ? ' active' : ''}`} onClick={() => setTab('ins')}>{t('qa.inspections')}</button>}
        {can('qa.ncr.read') && <button className={`tab${tab === 'ncr' ? ' active' : ''}`} onClick={() => setTab('ncr')}>{t('qa.ncrs')}</button>}
        {can('qa.capa.read') && <button className={`tab${tab === 'capa' ? ' active' : ''}`} onClick={() => setTab('capa')}>CAPA</button>}
        {can('qa.plans.read') && <button className={`tab${tab === 'plans' ? ' active' : ''}`} onClick={() => setTab('plans')}>{t('qa.plans')}</button>}
      </div>
      {tab === 'ins' && <InspectionsTab can={can} />}{tab === 'ncr' && <NcrTab can={can} />}{tab === 'capa' && <CapaTab can={can} />}{tab === 'plans' && <PlansTab can={can} />}
    </div>
  );
}
