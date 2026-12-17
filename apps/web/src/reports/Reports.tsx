import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, requestDownload, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { money } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';

interface Field { name: string; label: string; type: 'text' | 'number' | 'money' | 'date' | 'enum'; values?: string[]; groupable: boolean; measurable: boolean }
interface Dataset { id: string; label: string; description: string; defaultColumns: string[]; fields: Field[] }
interface Def { _mode?: string; dataset: string; columns?: string[]; groupBy?: { field: string; grain?: string }[]; measures?: { field: string; agg: string }[]; filters?: { field: string; op: string; value?: string | string[]; value2?: string }[]; sort?: { field: string; dir: 'asc' | 'desc' }[]; limit?: number }
interface Saved { id: string; name: string; description: string | null; definition: Def; version: number; shared: boolean; owner_email?: string }
interface Result { columns: { key: string; label: string; type: string }[]; rows: Record<string, string | null>[]; totals: Record<string, string | null> | null; rowCount: number; truncated: boolean; limit: number; generatedAt: string }
const OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'in', 'between', 'isnull', 'notnull'];
const useGet = <T,>(key: string, path: string) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) }); };

export function Reports() {
  const { t } = useI18n(); const qc = useQueryClient();
  const datasets = useGet<Dataset[]>('rpt-datasets', '/api/v1/reports/datasets');
  const presets = useGet<{ id: string; name: string; definition: Def }[]>('rpt-presets', '/api/v1/reports/presets');
  const saved = useGet<Saved[]>('rpt-saved', '/api/v1/reports/saved');
  const [def, setDef] = useState<Def | null>(null); const [title, setTitle] = useState(''); const [savedId, setSavedId] = useState<string | null>(null);
  const [res, setRes] = useState<Result | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [saveName, setSaveName] = useState('');
  const ds = datasets.data?.find((d) => d.id === def?.dataset);
  const grouped = !!(def?.groupBy?.length || def?.measures?.length) || def?._mode === 'grouped';
  const upd = (p: Partial<Def>) => setDef({ ...(def as Def), ...p });
  const open = (d: Def, name: string, id: string | null = null) => { setDef(structuredClone(d)); setTitle(name); setSavedId(id); setRes(null); setErr(null); setSaveName(id ? '' : name); };
  const newReport = (id: string) => { const d = datasets.data?.find((x) => x.id === id); if (d) open({ dataset: id, columns: d.defaultColumns }, d.label); };
  const clean = (): Def => ({ ...(def as Def), _mode: undefined, filters: (def?.filters ?? []).filter((f) => f.field && (['isnull', 'notnull'].includes(f.op) || (f.value !== undefined && f.value !== ''))), ...(grouped ? { columns: undefined } : { groupBy: undefined, measures: undefined }) });
  const run = async () => { setErr(null); setBusy(true); try { setRes(await request<Result>('POST', '/api/v1/reports/run', JSON.parse(JSON.stringify(clean())))); } catch (e) { setErr((e as Error).message); setRes(null); } finally { setBusy(false); } };
  const download = async (format: 'csv' | 'xlsx' | 'pdf') => {
    setErr(null);
    try { const f = await requestDownload('/api/v1/reports/export', { format, title: title || 'Report', definition: JSON.parse(JSON.stringify(clean())) }); const a = document.createElement('a'); a.href = URL.createObjectURL(f.blob); a.download = f.filename; a.click(); URL.revokeObjectURL(a.href); }
    catch (e) { setErr((e as Error).message); }
  };
  const save = async () => {
    setErr(null);
    try { const body = { name: saveName, definition: JSON.parse(JSON.stringify(clean())) }; const r = savedId ? await request<Saved>('PUT', `/api/v1/reports/saved/${savedId}`, { ...body, version: saved.data?.find((x) => x.id === savedId)?.version }) : await request<Saved>('POST', '/api/v1/reports/saved', body); setSavedId(r.id); setTitle(r.name); void qc.invalidateQueries({ queryKey: ['rpt-saved'] }); }
    catch (e) { setErr((e as Error).message); }
  };
  const cols: Column<Record<string, string | null>>[] = (res?.columns ?? []).map((c) => ({ id: c.key, header: c.label, value: (r) => (c.type === 'money' || c.type === 'number' ? Number(r[c.key] ?? 0) : r[c.key] ?? ''), format: (r) => (r[c.key] === null ? '' : c.type === 'money' ? money(r[c.key] as string) : String(r[c.key])), align: c.type === 'money' || c.type === 'number' ? 'right' : undefined }));
  const fieldOpts = (pred: (f: Field) => boolean) => [{ value: '', label: '—' }, ...(ds?.fields ?? []).filter(pred).map((f) => ({ value: f.name, label: f.label }))];
  const toggleCol = (n: string) => { const cur = def?.columns ?? []; upd({ columns: cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n] }); };

  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.finance')}</div><h1>{t('nav.reports')}</h1></div></div>
      {err && <div className="alert alert-error">{err}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,3fr)', gap: 16 }}>
        <section className="panel" style={{ padding: 16 }}>
          <div className="panel-head"><h2>{t('rpt.saved')}</h2></div>
          {(saved.data ?? []).map((r) => <div key={r.id}><button className="btn-link" onClick={() => open(r.definition, r.name, r.id)}>{r.name}</button></div>)}
          {!saved.data?.length && <p className="muted">{t('sales.none')}</p>}
          <div className="panel-head" style={{ marginTop: 16 }}><h2>{t('rpt.presets')}</h2></div>
          {(presets.data ?? []).map((p) => <div key={p.id}><button className="btn-link" onClick={() => open(p.definition, p.name)}>{p.name}</button></div>)}
          <SelectField label={t('rpt.newReport')} value="" onChange={newReport} options={[{ value: '', label: '—' }, ...(datasets.data ?? []).map((d) => ({ value: d.id, label: d.label }))]} />
        </section>
        <div>
          {!def && <section className="panel" style={{ padding: 16 }}><p className="muted">{t('rpt.pick')}</p></section>}
          {def && ds && (
            <section className="panel" style={{ padding: 16 }}>
              <div className="panel-head"><h2>{title || ds.label}</h2><span className="muted">{ds.description}</span></div>
              <div className="row" style={{ gap: 8, margin: '8px 0' }}>
                <button className={`btn${!grouped ? ' btn-primary' : ''}`} onClick={() => setDef({ ...def, groupBy: undefined, measures: undefined, columns: def.columns?.length ? def.columns : ds.defaultColumns, _mode: 'detail' })}>{t('rpt.detail')}</button>
                <button className={`btn${grouped ? ' btn-primary' : ''}`} onClick={() => setDef({ ...def, columns: undefined, groupBy: def.groupBy ?? [], measures: def.measures?.length ? def.measures : [{ field: '*', agg: 'count' }], _mode: 'grouped' })}>{t('rpt.grouped')}</button>
              </div>
              {!grouped && <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>{ds.fields.map((f) => <label key={f.name} className="row" style={{ gap: 4 }}><input type="checkbox" checked={(def.columns ?? []).includes(f.name)} onChange={() => toggleCol(f.name)} />{f.label}</label>)}</div>}
              {grouped && <>
                <div className="muted" style={{ marginTop: 8 }}>{t('rpt.groupBy')}</div>
                {(def.groupBy ?? []).map((g, i) => (
                  <div key={i} className="row" style={{ gap: 8, alignItems: 'end' }}>
                    <SelectField label="" value={g.field} onChange={(v) => upd({ groupBy: def.groupBy!.map((x, k) => (k === i ? { field: v } : x)) })} options={fieldOpts((f) => f.groupable)} />
                    {ds.fields.find((f) => f.name === g.field)?.type === 'date' && <SelectField label="" value={g.grain ?? 'day'} onChange={(v) => upd({ groupBy: def.groupBy!.map((x, k) => (k === i ? { ...x, grain: v } : x)) })} options={['day', 'month', 'quarter', 'year'].map((v) => ({ value: v, label: t(`rpt.grain.${v}` as never) }))} />}
                    <button className="btn" onClick={() => upd({ groupBy: def.groupBy!.filter((_, k) => k !== i) })}>×</button>
                  </div>))}
                <button className="btn" onClick={() => upd({ groupBy: [...(def.groupBy ?? []), { field: ds.fields.find((f) => f.groupable)!.name }] })}>+ {t('rpt.groupBy')}</button>
                <div className="muted" style={{ marginTop: 8 }}>{t('rpt.measures')}</div>
                {(def.measures ?? []).map((m, i) => (
                  <div key={i} className="row" style={{ gap: 8, alignItems: 'end' }}>
                    <SelectField label="" value={m.agg} onChange={(v) => upd({ measures: def.measures!.map((x, k) => (k === i ? { ...x, agg: v } : x)) })} options={['sum', 'count', 'avg', 'min', 'max'].map((v) => ({ value: v, label: t(`rpt.agg.${v}` as never) }))} />
                    <SelectField label="" value={m.field} onChange={(v) => upd({ measures: def.measures!.map((x, k) => (k === i ? { ...x, field: v } : x)) })} options={[...(m.agg === 'count' ? [{ value: '*', label: t('rpt.rows') }] : []), ...ds.fields.filter((f) => m.agg === 'count' || m.agg === 'min' || m.agg === 'max' || f.measurable).map((f) => ({ value: f.name, label: f.label }))]} />
                    <button className="btn" onClick={() => upd({ measures: def.measures!.filter((_, k) => k !== i) })}>×</button>
                  </div>))}
                <button className="btn" onClick={() => upd({ measures: [...(def.measures ?? []), { field: '*', agg: 'count' }] })}>+ {t('rpt.measures')}</button>
              </>}
              <div className="muted" style={{ marginTop: 12 }}>{t('rpt.filters')}</div>
              {(def.filters ?? []).map((f, i) => {
                const fd = ds.fields.find((x) => x.name === f.field);
                const setF = (p: Partial<NonNullable<Def['filters']>[number]>) => upd({ filters: def.filters!.map((x, k) => (k === i ? { ...x, ...p } : x)) });
                return (
                  <div key={i} className="row" style={{ gap: 8, alignItems: 'end' }}>
                    <SelectField label="" value={f.field} onChange={(v) => setF({ field: v })} options={fieldOpts(() => true)} />
                    <SelectField label="" value={f.op} onChange={(v) => setF({ op: v })} options={OPS.map((o) => ({ value: o, label: t(`rpt.op.${o}` as never) }))} />
                    {!['isnull', 'notnull'].includes(f.op) && (fd?.type === 'enum' && f.op !== 'in' ? <SelectField label="" value={String(f.value ?? '')} onChange={(v) => setF({ value: v })} options={[{ value: '', label: '—' }, ...fd.values!.map((v) => ({ value: v, label: v }))]} />
                      : <TextField label="" value={Array.isArray(f.value) ? f.value.join(',') : String(f.value ?? '')} onChange={(v) => setF({ value: f.op === 'in' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v })} hint={fd?.type === 'date' ? '2026-01-31 · @today · @month_start · @year_start' : undefined} />)}
                    {f.op === 'between' && <TextField label="" value={f.value2 ?? ''} onChange={(v) => setF({ value2: v })} />}
                    <button className="btn" onClick={() => upd({ filters: def.filters!.filter((_, k) => k !== i) })}>×</button>
                  </div>);
              })}
              <button className="btn" onClick={() => upd({ filters: [...(def.filters ?? []), { field: ds.fields[0]!.name, op: 'eq', value: '' }] })}>+ {t('rpt.filters')}</button>
              <FormActions>
                <button className="btn btn-primary" disabled={busy} onClick={() => void run()}>{t('rpt.run')}</button>
                {(['csv', 'xlsx', 'pdf'] as const).map((f) => <button key={f} className="btn" onClick={() => void download(f)}>{f === 'xlsx' ? 'Excel' : f.toUpperCase()}</button>)}
              </FormActions>
              <div className="row" style={{ gap: 8, alignItems: 'end' }}><TextField label={t('rpt.name')} value={saveName} onChange={setSaveName} /><button className="btn" disabled={!saveName} onClick={() => void save()}>{savedId ? t('proc.save') : t('rpt.saveAs')}</button></div>
            </section>)}
          {res && (
            <section className="panel" style={{ marginTop: 16 }}>
              <div className="panel-head"><h2>{t('rpt.result')} · {res.rowCount}</h2><span className="muted">{res.generatedAt}</span></div>
              {res.truncated && <div className="alert">{t('rpt.truncated')} ({res.limit})</div>}
              <DataTable rows={res.rows} columns={cols} rowKey={(r) => JSON.stringify(r)} exportName={title || 'report'} pageSize={25} empty={t('sales.none')} />
              {res.totals && <div className="row" style={{ gap: 24, padding: 16, flexWrap: 'wrap' }}><strong>{t('rpt.totals')}</strong>{res.columns.filter((c) => res.totals![c.key] !== undefined).map((c) => <span key={c.key}>{c.label}: <strong>{c.type === 'money' ? money(res.totals![c.key] as string) : res.totals![c.key]}</strong></span>)}</div>}
            </section>)}
        </div>
      </div>
    </>
  );
}
