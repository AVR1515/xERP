import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const useGet = <T,>(key: string, path: string) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) }); };

interface Pack { code: string; name: string; currency: string; languages: string[]; version: string; description: string; components: string[]; counts: Record<string, number>; installed: boolean; installedVersion: string | null; installedComponents: string[]; upgradeAvailable: boolean }
interface Item { pack_code: string; kind: string; code: string; name: string; data: { implemented?: boolean; handler?: string | null; frequency?: string | null; value?: string; endpoint?: string | null; params?: string[] } }
interface InstallResult { components: string[]; warnings: string[] }


type Json = Record<string, unknown>;
const cell = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
function Table({ rows }: { rows: Json[] }) {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return <DataTable rows={rows} rowKey={(r) => JSON.stringify(r)} exportName="legal-report" columns={cols.map((c) => ({ id: c, header: c, value: (r: Json) => cell(r[c]), align: typeof rows[0]?.[c] === 'string' && /^-?\d+(\.\d+)?$/.test(String(rows[0]?.[c])) ? ('right' as const) : undefined }))} />;
}
function RunReport({ item, onClose }: { item: Item; onClose: () => void }) {
  const { t } = useI18n(); const y = new Date().getUTCFullYear(); const [v, setV] = useState<Record<string, string>>({ year: String(y), quarter: '1', from: `${y}-01-01`, to: `${y}-12-31` });
  const [data, setData] = useState<Json | Json[] | null>(null); const [bad, setBad] = useState<string | null>(null);
  const run = async () => { setBad(null); try { const [path, qs = ''] = (item.data.endpoint ?? '').split('?'); const q = new URLSearchParams(qs); for (const p of item.data.params ?? []) q.set(p, v[p] ?? ''); setData(await request<Json | Json[]>('GET', `${path}?${q.toString()}`)); } catch (e) { setBad((e as Error).message); setData(null); } };
  const obj = data && !Array.isArray(data) ? data : null; const arrays = obj ? Object.entries(obj).filter(([, x]) => Array.isArray(x) && x.length > 0 && typeof x[0] === 'object') : [];
  const scalars = obj ? Object.entries(obj).filter(([, x]) => x === null || typeof x !== 'object') : []; const nested = obj ? Object.entries(obj).filter(([, x]) => x && typeof x === 'object' && !Array.isArray(x)) : [];
  return (
    <Modal title={item.name} onClose={onClose} wide>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginBottom: 12 }}>{(item.data.params ?? []).map((p) => <TextField key={p} label={t(k(`cp.param.${p}`))} value={v[p] ?? ''} onChange={(x) => setV({ ...v, [p]: x })} />)}<button className="btn btn-primary" onClick={() => void run()}>{t('cp.run')}</button></div>
      {bad && <div className="alert alert-error">{bad}</div>}
      {Array.isArray(data) && <Table rows={data as Json[]} />}
      {obj && <><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>{scalars.map(([key, x]) => <div key={key} className="panel" style={{ padding: '6px 12px' }}><div className="muted" style={{ fontSize: 11 }}>{key}</div><div style={{ fontWeight: 600 }}>{cell(x)}</div></div>)}</div>
        {nested.map(([key, x]) => <div key={key} className="muted" style={{ marginBottom: 6 }}><strong>{key}:</strong> {Object.entries(x as Json).map(([a, b]) => `${a} ${cell(b)}`).join(' · ')}</div>)}
        {arrays.map(([key, x]) => <div key={key}><h4>{key}</h4><Table rows={x as Json[]} /></div>)}</>}
    </Modal>
  );
}

export function PacksPage() {
  const { t } = useI18n(); const { me } = useSession(); const can = !!me?.permissions.includes('cp.packs.install'); const qc = useQueryClient();
  const packs = useGet<Pack[]>('cp-packs', '/api/v1/cp/packs'); const items = useGet<Item[]>('cp-items', '/api/v1/cp/items'); const settings = useGet<Record<string, string>>('cp-settings', '/api/v1/cp/settings');
  const [bad, setBad] = useState<string | null>(null); const [info, setInfo] = useState<string | null>(null); const [busy, setBusy] = useState(''); const [run, setRun] = useState<Item | null>(null);
  const install = async (code: string) => { setBad(null); setInfo(null); setBusy(code); try { const r = await request<InstallResult>('POST', `/api/v1/cp/packs/${code}/install`, {}); setInfo(`${code}: ${r.components.length} ${t('cp.componentsApplied')}${r.warnings.length ? ` · ${r.warnings.join(' · ')}` : ''}`); await qc.invalidateQueries(); } catch (e) { setBad((e as Error).message); } finally { setBusy(''); } };
  const c = (p: Pack, key: string) => p.counts[key] ?? 0;
  return (
    <div>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.administration')}</div><h1>{t('nav.packs')}</h1></div></div>
      {bad && <div className="alert alert-error">{bad}</div>}{info && <div className="alert">{info}</div>}
      <DataTable rows={packs.data ?? []} rowKey={(p) => p.code} exportName="country-packs" columns={[
        { id: 'c', header: t('cp.pack'), value: (p) => `${p.code} · ${p.name}`, render: (p) => <div><strong>{p.code} · {p.name}</strong><div className="muted" style={{ fontSize: 12 }}>{p.description}</div></div> },
        { id: 'v', header: t('cp.version'), value: (p) => p.version }, { id: 'cur', header: t('con.currency'), value: (p) => p.currency },
        { id: 'k', header: t('cp.contents'), value: (p) => `${c(p, 'coa')} ${t('cp.accounts')} · ${c(p, 'jurisdictions')} ${t('cp.jurisdictions')} · ${c(p, 'rates')} ${t('cp.rates')} · ${c(p, 'reports')} ${t('cp.reports')}` },
        { id: 's', header: t('prj.status'), value: (p) => (p.installed ? t('cp.installed') : t('cp.notInstalled')), render: (p) => <span style={{ color: p.installed ? '#1b6e3c' : undefined }}>{p.installed ? `✓ ${t('cp.installed')} ${p.installedVersion ?? ''}${p.upgradeAvailable ? ` · ${t('cp.upgrade')}` : ''}` : t('cp.notInstalled')}</span> },
        { id: 'a', header: '', value: () => '', render: (p) => can ? <button className="btn btn-primary" disabled={busy === p.code} onClick={() => void install(p.code)}>{p.installed ? t('cp.reapply') : t('cp.install')}</button> : null }]} />
      <h3 style={{ marginTop: 24 }}>{t('cp.catalogue')}</h3>
      <DataTable rows={(items.data ?? []).filter((i) => i.kind !== 'setting')} rowKey={(i) => `${i.pack_code}-${i.kind}-${i.code}`} exportName="pack-catalogue" columns={[{ id: 'p', header: t('cp.pack'), value: (i) => i.pack_code }, { id: 'k', header: t('cp.kind'), value: (i) => t(k(`cp.kind.${i.kind}`)) }, { id: 'n', header: t('con.name'), value: (i) => i.name }, { id: 'f', header: t('cp.frequency'), value: (i) => (i.data.frequency ? t(k(`cp.freq.${i.data.frequency}`)) : '') },
        { id: 'i', header: t('prj.status'), value: (i) => (i.data.implemented ? t('cp.available') : t('cp.planned')), render: (i) => <span style={{ color: i.data.implemented ? '#1b6e3c' : '#6b7280' }}>{i.data.implemented ? `✓ ${t('cp.available')}` : t('cp.planned')}</span> },
        { id: 'r', header: '', value: () => '', render: (i) => i.data.endpoint ? <button className="btn-link" onClick={() => setRun(i)}>{t('cp.run')}</button> : null }]} />
      {settings.data && Object.keys(settings.data).length > 0 && <><h3 style={{ marginTop: 24 }}>{t('cp.localeSettings')}</h3><DataTable rows={Object.entries(settings.data)} rowKey={(e) => e[0]} exportName="locale-settings" columns={[{ id: 'k', header: t('cp.setting'), value: (e) => e[0] }, { id: 'v', header: t('cp.value'), value: (e) => e[1] }]} /></>}
      {run && <RunReport item={run} onClose={() => setRun(null)} />}
    </div>
  );
}
