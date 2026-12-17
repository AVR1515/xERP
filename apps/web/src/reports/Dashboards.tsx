import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { money } from '../procurement/common';

interface Col { key: string; label: string; type: string }
interface Kpi { value: string; previous: string | null; deltaPct: string | null; trend: 'good' | 'bad' | 'neutral'; format: 'money' | 'number'; period: { from: string; to: string } | null }
interface Widget { id: string; type: 'kpi' | 'chart' | 'table'; title: string; span: number; forbidden?: boolean; error?: string; kpi?: Kpi; chart?: 'bar' | 'line' | 'pie'; columns?: Col[]; rows?: Record<string, string | null>[]; truncated?: boolean }
interface Data { id: string; name: string; generatedAt: string; widgets: Widget[] }
interface Dash { id: string; name: string; description: string | null; version: number; shared: boolean; role_ids?: string[] }
interface Preset { id: string; name: string; description: string }
interface Role { id: string; code: string; name: string }

const PALETTE = ['#1f4e8c', '#5b7fae', '#94a8c4', '#6b7280', '#b8c0cc', '#3b4252'];
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };
const fmt = (type: string, v: string | null) => (v === null ? '' : type === 'money' ? money(v) : type === 'number' ? Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 }) : String(v));

function series(w: Widget) {
  const cols = w.columns ?? []; const label = cols.find((c) => c.type !== 'number' && c.type !== 'money') ?? cols[0]; const val = cols.find((c) => (c.type === 'number' || c.type === 'money') && c !== label) ?? cols[1];
  if (!label || !val) return { pts: [] as { l: string; v: number }[], type: 'number' };
  return { pts: (w.rows ?? []).map((r) => ({ l: String(r[label.key] ?? '—'), v: Number(r[val.key] ?? 0) })), type: val.type };
}

function Chart({ w }: { w: Widget }) {
  const { pts, type } = series(w); const W = 420; const H = 190;
  if (!pts.length) return <p className="muted">—</p>;
  const max = Math.max(...pts.map((p) => p.v), 1);
  if (w.chart === 'pie') {
    const total = pts.reduce((a, p) => a + Math.max(p.v, 0), 0) || 1; let acc = 0;
    return (
      <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
        <svg width={150} height={150} viewBox="-1 -1 2 2" role="img" aria-label={w.title}>
          {pts.map((p, i) => { const a0 = (acc / total) * 2 * Math.PI; acc += Math.max(p.v, 0); const a1 = (acc / total) * 2 * Math.PI; const big = a1 - a0 > Math.PI ? 1 : 0;
            if (pts.length === 1) return <circle key={i} r={1} fill={PALETTE[0]} />;
            return <path key={i} d={`M${Math.sin(a0)} ${-Math.cos(a0)} A1 1 0 ${big} 1 ${Math.sin(a1)} ${-Math.cos(a1)} L0 0Z`} fill={PALETTE[i % PALETTE.length]} stroke="#fff" strokeWidth={0.02} />; })}
        </svg>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, fontSize: 12 }}>{pts.map((p, i) => <li key={i}><span style={{ display: 'inline-block', width: 9, height: 9, background: PALETTE[i % PALETTE.length], marginRight: 6 }} />{p.l} · {fmt(type, String(p.v))}</li>)}</ul>
      </div>
    );
  }
  const pad = 28; const bw = (W - pad) / pts.length;
  const y = (v: number) => H - 24 - (v / max) * (H - 44);
  return (
    <svg width="100%" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={w.title}>
      <line x1={pad} y1={H - 24} x2={W} y2={H - 24} stroke="#d4d8de" />
      <text x={0} y={14} fontSize={10} fill="#6b7280">{fmt(type, String(max))}</text>
      {w.chart === 'line'
        ? <>
          <polyline fill="none" stroke={PALETTE[0]} strokeWidth={2} points={pts.map((p, i) => `${pad + bw * i + bw / 2},${y(p.v)}`).join(' ')} />
          {pts.map((p, i) => <circle key={i} cx={pad + bw * i + bw / 2} cy={y(p.v)} r={3} fill={PALETTE[0]}><title>{`${p.l}: ${fmt(type, String(p.v))}`}</title></circle>)}
        </>
        : pts.map((p, i) => <rect key={i} x={pad + bw * i + bw * 0.15} y={y(p.v)} width={bw * 0.7} height={H - 24 - y(p.v)} fill={PALETTE[0]}><title>{`${p.l}: ${fmt(type, String(p.v))}`}</title></rect>)}
      {pts.map((p, i) => (pts.length <= 12 || i % Math.ceil(pts.length / 12) === 0) && <text key={i} x={pad + bw * i + bw / 2} y={H - 8} fontSize={9} textAnchor="middle" fill="#6b7280">{p.l.length > 10 ? `${p.l.slice(0, 9)}.` : p.l}</text>)}
    </svg>
  );
}

function Tile({ w }: { w: Widget }) {
  const { t } = useI18n(); const k = w.kpi;
  if (!k) return null;
  const color = k.trend === 'good' ? '#1d6b3a' : k.trend === 'bad' ? '#a1262b' : '#6b7280';
  return (
    <>
      <div style={{ fontSize: 28, fontWeight: 600 }}>{k.format === 'money' ? money(k.value) : Number(k.value).toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
      {k.period && <div className="muted" style={{ fontSize: 12 }}>{k.period.from} → {k.period.to}</div>}
      {k.deltaPct !== null && <div style={{ color, fontSize: 13 }}>{Number(k.deltaPct) > 0 ? '▲' : Number(k.deltaPct) < 0 ? '▼' : '■'} {k.deltaPct}% {t('dash.vsPrev')}</div>}
    </>
  );
}

function WidgetCard({ w }: { w: Widget }) {
  const { t } = useI18n();
  return (
    <section className="panel" style={{ padding: 16, gridColumn: `span ${w.span}`, minWidth: 0 }}>
      <div className="muted" style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 6 }}>{w.title}</div>
      {w.forbidden ? <p className="muted">{t('dash.forbidden')}</p> : w.error ? <div className="alert alert-error">{w.error}</div>
        : w.type === 'kpi' ? <Tile w={w} /> : w.type === 'chart' ? <Chart w={w} /> : (
          <table className="data-table"><thead><tr>{(w.columns ?? []).map((c) => <th key={c.key} style={{ textAlign: c.type === 'money' || c.type === 'number' ? 'right' : undefined }}>{c.label}</th>)}</tr></thead>
            <tbody>{(w.rows ?? []).map((r, i) => <tr key={i}>{(w.columns ?? []).map((c) => <td key={c.key} style={{ textAlign: c.type === 'money' || c.type === 'number' ? 'right' : undefined }}>{fmt(c.type, r[c.key] ?? null)}</td>)}</tr>)}</tbody></table>
        )}
    </section>
  );
}

export function Dashboards() {
  const { t } = useI18n(); const qc = useQueryClient(); const { me } = useSession();
  const canManage = !!me?.permissions.includes('rpt.dashboards.manage') || !!me?.permissions.includes('*');
  const list = useGet<Dash[]>('dash-list', '/api/v1/dashboards');
  const presets = useGet<Preset[]>('dash-presets', '/api/v1/dashboards/presets', canManage);
  const roles = useGet<Role[]>('dash-roles', '/api/v1/iam/roles', canManage);
  const [sel, setSel] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null); const [assign, setAssign] = useState<string[] | null>(null);
  useEffect(() => { if (!sel && list.data?.length) setSel(list.data[0]?.id ?? null); }, [list.data, sel]);
  const cur = list.data?.find((d) => d.id === sel);
  const data = useGet<Data>('dash-data', `/api/v1/dashboards/${sel}/data`, !!sel);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['dash-list'] }); void qc.invalidateQueries({ queryKey: ['dash-data'] }); };
  const act = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); refresh(); } catch (e) { setErr((e as Error).message); } };
  const installed = new Set((list.data ?? []).map((d) => d.name));

  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.finance')}</div><h1>{t('nav.dashboards')}</h1></div>
        <div style={{ display: 'flex', gap: 8 }}>{(list.data ?? []).map((d) => <button key={d.id} className={d.id === sel ? 'btn btn-primary' : 'btn'} onClick={() => { setSel(d.id); setAssign(null); }}>{d.name}</button>)}<button className="btn" onClick={refresh}>{t('dash.refresh')}</button></div></div>
      {err && <div className="alert alert-error">{err}</div>}
      {!list.data?.length && <section className="panel" style={{ padding: 16 }}><p className="muted">{t('dash.none')}</p></section>}
      {canManage && (presets.data ?? []).some((p) => ![...installed].some((n) => n.toLowerCase() === p.name.toLowerCase())) && (
        <section className="panel" style={{ padding: 16, marginBottom: 16 }}>
          <div className="panel-head"><h2>{t('dash.install')}</h2></div>
          {(presets.data ?? []).filter((p) => !installed.has(p.name)).map((p) => <div key={p.id} style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 6 }}><button className="btn" onClick={() => void act(async () => { const d = await request<Dash>('POST', `/api/v1/dashboards/presets/${p.id}`, {}); setSel(d.id); })}>{p.name}</button><span className="muted">{p.description}</span></div>)}
        </section>
      )}
      {cur && canManage && (
        <section className="panel" style={{ padding: 12, marginBottom: 16, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="muted">{t('dash.visibleTo')}: {cur.role_ids?.length ? (roles.data ?? []).filter((r) => cur.role_ids?.includes(r.id)).map((r) => r.name).join(', ') : t('dash.everyone')}</span>
          {assign === null ? <button className="btn" onClick={() => setAssign(cur.role_ids ?? [])}>{t('dash.assign')}</button> : (
            <>
              {(roles.data ?? []).map((r) => <label key={r.id}><input type="checkbox" checked={assign.includes(r.id)} onChange={() => setAssign(assign.includes(r.id) ? assign.filter((x) => x !== r.id) : [...assign, r.id])} /> {r.name}</label>)}
              <button className="btn btn-primary" onClick={() => void act(async () => { await request('PUT', `/api/v1/dashboards/${cur.id}`, { roleIds: assign, version: cur.version }); setAssign(null); })}>{t('inv.save')}</button>
            </>
          )}
          <button className="btn" style={{ marginLeft: 'auto' }} onClick={() => void act(async () => { await request('DELETE', `/api/v1/dashboards/${cur.id}`); setSel(null); })}>{t('print.delete')}</button>
        </section>
      )}
      {data.data && cur && (
        <>
          <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>{t('dash.generated')}: {data.data.generatedAt}</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 16 }}>{data.data.widgets.map((w) => <WidgetCard key={w.id} w={w} />)}</div>
        </>
      )}
    </>
  );
}
