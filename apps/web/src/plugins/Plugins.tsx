import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
type Row = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const when = (v: unknown) => s(v).slice(0, 16).replace('T', ' ');

export function PluginsPage() {
  const { t } = useI18n(); const qc = useQueryClient(); const { companyId } = useSession(); const [tab, setTab] = useState<'plugins' | 'publishers'>('plugins'); const [err, setErr] = useState<string | null>(null);
  const plugins = useQuery({ queryKey: ['pg-p', companyId], enabled: !!companyId, queryFn: () => request<Row[]>('GET', '/api/v1/plugins') });
  const pubs = useQuery({ queryKey: ['pg-u', companyId], enabled: !!companyId && tab === 'publishers', queryFn: () => request<Row[]>('GET', '/api/v1/plugins/publishers') });
  const [inst, setInst] = useState<{ json: string; grant: string; unsigned: boolean; license: string } | null>(null); const [pf, setPf] = useState<Record<string, string> | null>(null); const [runs, setRuns] = useState<Row[] | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); await qc.invalidateQueries(); return true; } catch (e) { setErr((e as Error).message); return false; } };
  const install = async () => { if (!inst) return; let pkg: unknown; try { pkg = JSON.parse(inst.json); } catch { setErr(t(k('pg.badjson'))); return; }
    if (await run(() => request('POST', '/api/v1/plugins/install', { package: pkg, grant: inst.grant.split(/[\s,]+/).filter(Boolean), allowUnsigned: inst.unsigned, ...(inst.license ? { license: inst.license } : {}) }))) setInst(null); };
  return (
    <div className="page">
      <h1>{t(k('pg.title'))}</h1>
      <div className="tabs">{(['plugins', 'publishers'] as const).map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => setTab(x)}>{t(k(`pg.tab.${x}`))}</button>)}</div>
      {err && <div className="alert alert-error">{err}</div>}
      {tab === 'plugins' && <>
        <p className="muted">{t(k('pg.help'))}</p><div style={{ margin: '12px 0' }}><button className="btn btn-primary" onClick={() => setInst({ json: '', grant: '', unsigned: false, license: '' })}>{t(k('pg.install'))}</button></div>
        <DataTable rows={plugins.data ?? []} rowKey={(r) => s(r.id)} exportName="plugins" columns={[{ id: 'n', header: t(k('apic.name')), value: (r) => s(r.name) }, { id: 'v', header: t(k('pg.version')), value: (r) => s(r.version) },
          { id: 'sg', header: t(k('pg.signature')), value: (r) => (r.signed ? s(r.publisher) : 'unsigned'), render: (r) => <span style={{ color: r.signed ? '#1b6e3c' : '#b54708' }}>{r.signed ? `✓ ${s(r.publisher)}` : t(k('pg.unsigned'))}</span> },
          { id: 'pm', header: t(k('pg.permissions')), value: (r) => (r.grantedPermissions as string[]).join(', ') || '—', render: (r) => <span title={`${t(k('pg.declared'))}: ${(r.declaredPermissions as string[]).join(', ')}`}>{(r.grantedPermissions as string[]).join(', ') || '—'}</span> },
          { id: 'li', header: t(k('pg.license')), value: (r) => (r.licensed ? when(r.licenseExpiresAt) : '—') }, { id: 'r', header: t(k('nc.runs')), value: (r) => s(r.runs), align: 'right' }, { id: 'f', header: t(k('int.failed')), value: (r) => s(r.failures), align: 'right' },
          { id: 'st', header: t(k('prj.status')), value: (r) => s(r.status), render: (r) => <span style={{ color: r.status === 'enabled' ? '#1b6e3c' : '#b54708' }}>{s(r.status)}</span> },
          { id: 'a', header: '', value: () => '', render: (r) => <span style={{ display: 'flex', gap: 10 }}><button className="btn-link" onClick={async () => setRuns(await request<Row[]>('GET', `/api/v1/plugins/${s(r.key)}/runs`))}>{t(k('nc.history'))}</button><button className="btn-link" onClick={() => void run(() => request('POST', `/api/v1/plugins/${s(r.key)}/${r.status === 'enabled' ? 'disable' : 'enable'}`))}>{r.status === 'enabled' ? t(k('int.disable')) : t(k('int.enable'))}</button><button className="btn-link" onClick={() => { if (window.confirm(t(k('int.delete.confirm')))) void run(() => request('DELETE', `/api/v1/plugins/${s(r.key)}`)); }}>{t(k('pg.uninstall'))}</button></span> }]} />
      </>}
      {tab === 'publishers' && <>
        <p className="muted">{t(k('pg.pub.help'))}</p><div style={{ margin: '12px 0' }}><button className="btn btn-primary" onClick={() => setPf({ keyId: '', name: '', publicKey: '' })}>{t(k('pg.pub.new'))}</button></div>
        <DataTable rows={pubs.data ?? []} rowKey={(r) => s(r.key_id)} exportName="publishers" columns={[{ id: 'k', header: 'Key ID', value: (r) => s(r.key_id) }, { id: 'n', header: t(k('apic.name')), value: (r) => s(r.name) }, { id: 'w', header: t(k('edi.when')), value: (r) => when(r.created_at) }, { id: 'a', header: '', value: () => '', render: (r) => <button className="btn-link" onClick={() => void run(() => request('DELETE', `/api/v1/plugins/publishers/${s(r.key_id)}`))}>{t(k('pg.pub.revoke'))}</button> }]} />
      </>}
      {inst && <Modal title={t(k('pg.install'))} onClose={() => setInst(null)}><p className="muted">{t(k('pg.install.help'))}</p>
        <label className="field"><span>{t(k('pg.package'))}</span><textarea rows={8} style={{ width: '100%', fontFamily: 'monospace' }} value={inst.json} onChange={(e) => setInst({ ...inst, json: e.target.value })} /></label>
        <TextField label={t(k('pg.grant'))} value={inst.grant} onChange={(v) => setInst({ ...inst, grant: v })} hint="kv, notify, http, customfields.write" /><TextField label={t(k('pg.license'))} value={inst.license} onChange={(v) => setInst({ ...inst, license: v })} />
        <label style={{ display: 'flex', gap: 8, margin: '8px 0' }}><input type="checkbox" checked={inst.unsigned} onChange={(e) => setInst({ ...inst, unsigned: e.target.checked })} />{t(k('pg.allowUnsigned'))}</label><button className="btn btn-primary" onClick={() => void install()}>{t(k('pg.install'))}</button></Modal>}
      {pf && <Modal title={t(k('pg.pub.new'))} onClose={() => setPf(null)}><TextField label="Key ID" value={pf.keyId ?? ''} onChange={(v) => setPf({ ...pf, keyId: v })} /><TextField label={t(k('apic.name'))} value={pf.name ?? ''} onChange={(v) => setPf({ ...pf, name: v })} />
        <label className="field"><span>{t(k('pg.publicKey'))}</span><textarea rows={6} style={{ width: '100%', fontFamily: 'monospace' }} value={pf.publicKey ?? ''} onChange={(e) => setPf({ ...pf, publicKey: e.target.value })} /></label><button className="btn btn-primary" onClick={() => void run(() => request('POST', '/api/v1/plugins/publishers', pf)).then((ok) => { if (ok) setPf(null); })}>{t(k('apic.create'))}</button></Modal>}
      {runs && <Modal title={t(k('nc.history'))} onClose={() => setRuns(null)}><DataTable rows={runs} rowKey={(r) => s(r.id)} exportName="plugin-runs" columns={[{ id: 'w', header: t(k('edi.when')), value: (r) => when(r.created_at) }, { id: 't', header: t(k('pg.trigger')), value: (r) => s(r.trigger) }, { id: 's', header: t(k('prj.status')), value: (r) => s(r.status), render: (r) => <span style={{ color: r.status === 'ok' ? '#1b6e3c' : '#b42318' }}>{s(r.status)}</span> }, { id: 'm', header: 'ms', value: (r) => s(r.duration_ms), align: 'right' }, { id: 'e', header: t(k('pg.detail')), value: (r) => s(r.error ?? (r.logs as string[]).join(' | ')) }]} /></Modal>}
    </div>
  );
}
