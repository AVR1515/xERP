import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const useGet = <T,>(key: string, path: string) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId, queryFn: () => request<T>('GET', path) }); };

interface Pack { code: string; name: string; currency: string; languages: string[]; version: string; description: string; components: string[]; counts: Record<string, number>; installed: boolean; installedVersion: string | null; installedComponents: string[]; upgradeAvailable: boolean }
interface Item { pack_code: string; kind: string; code: string; name: string; data: { implemented?: boolean; handler?: string | null; frequency?: string | null; value?: string } }
interface InstallResult { components: string[]; warnings: string[] }

export function PacksPage() {
  const { t } = useI18n(); const { me } = useSession(); const can = !!me?.permissions.includes('cp.packs.install'); const qc = useQueryClient();
  const packs = useGet<Pack[]>('cp-packs', '/api/v1/cp/packs'); const items = useGet<Item[]>('cp-items', '/api/v1/cp/items'); const settings = useGet<Record<string, string>>('cp-settings', '/api/v1/cp/settings');
  const [bad, setBad] = useState<string | null>(null); const [info, setInfo] = useState<string | null>(null); const [busy, setBusy] = useState('');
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
        { id: 'i', header: t('prj.status'), value: (i) => (i.data.implemented ? t('cp.available') : t('cp.planned')), render: (i) => <span style={{ color: i.data.implemented ? '#1b6e3c' : '#6b7280' }}>{i.data.implemented ? `✓ ${t('cp.available')}` : t('cp.planned')}</span> }]} />
      {settings.data && Object.keys(settings.data).length > 0 && <><h3 style={{ marginTop: 24 }}>{t('cp.localeSettings')}</h3><DataTable rows={Object.entries(settings.data)} rowKey={(e) => e[0]} exportName="locale-settings" columns={[{ id: 'k', header: t('cp.setting'), value: (e) => e[0] }, { id: 'v', header: t('cp.value'), value: (e) => e[1] }]} /></>}
    </div>
  );
}
