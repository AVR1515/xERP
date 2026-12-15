import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { request, requestBlob, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { SelectField } from '../shell/forms';
import type { Column } from '../shell/table';

type Entity = 'parties' | 'products';
interface Row { line: number; data: Record<string, string>; errors: string[] }
interface Job { id: string; entity: Entity; filename: string | null; status: string; total: number; valid_count: number; error_count: number; rows?: Row[]; result?: { created?: unknown[]; failed?: { line: number; error: string }[]; removed?: unknown[]; kept?: unknown[] } | null; created_at: string; ignoredColumns?: string[] }
interface Dup { score: number; reasons: string[]; parties: { id: string; code: string; legal_name: string; email: string | null; tax_id_masked: string | null; is_customer: boolean; is_supplier: boolean }[] }

async function save(path: string, name: string) {
  const blob = await (await requestBlob('GET', path)).blob();
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

export function DataTools() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'import' | 'dups'>('import');
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.masterdata')}</div><h1>{t('data.title')}</h1></div></div>
      <div className="tabs">
        <button className={`tab${tab === 'import' ? ' active' : ''}`} onClick={() => setTab('import')}>{t('data.tab.import')}</button>
        <button className={`tab${tab === 'dups' ? ' active' : ''}`} onClick={() => setTab('dups')}>{t('data.tab.duplicates')}</button>
      </div>
      {tab === 'import' ? <Import /> : <Duplicates />}
    </>
  );
}

function Import() {
  const { t } = useI18n();
  const { companyId } = useSession();
  const qc = useQueryClient();
  const [entity, setEntity] = useState<Entity>('parties');
  const [job, setJob] = useState<Job | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const history = useQuery({ queryKey: ['imports', companyId], enabled: !!companyId, queryFn: () => request<Job[]>('GET', '/api/v1/data/imports') });
  const run = async (fn: () => Promise<void>) => { setErr(null); setBusy(true); try { await fn(); await qc.invalidateQueries({ queryKey: ['imports'] }); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const upload = () => run(async () => {
    const f = file.current?.files?.[0]; if (!f) return;
    const format = f.name.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'csv';
    const res = await requestBlob('POST', `/api/v1/data/imports/${entity}/preview?format=${format}&filename=${encodeURIComponent(f.name)}`, f);
    setJob((await res.json()) as Job);
  });
  const act = (verb: 'commit' | 'undo') => run(async () => { if (job) setJob({ ...(await request<Job>('POST', `/api/v1/data/imports/${job.id}/${verb}`)), rows: job.rows }); });
  const cancel = () => run(async () => { if (job) { await request('DELETE', `/api/v1/data/imports/${job.id}`); setJob(null); } });
  const cols: Column<Row>[] = [
    { id: 'line', header: t('data.col.line'), value: (r) => r.line },
    { id: 'status', header: t('users.col.status'), value: (r) => (r.errors.length ? 'error' : 'ok'), render: (r) => <span className={`badge${r.errors.length ? '' : ' badge-active'}`}>{r.errors.length ? t('data.row.error') : t('data.row.ok')}</span> },
    { id: 'key', header: t('org.col.code'), value: (r) => r.data.code ?? r.data.sku },
    { id: 'name', header: t('org.col.name'), value: (r) => r.data.legal_name ?? r.data.name },
    { id: 'errors', header: t('data.col.errors'), value: (r) => r.errors.join('; ') },
  ];
  const e = entity;
  return (
    <>
      <section className="panel">
        <div className="panel-head"><h2>{t('data.import.title')}</h2></div>
        <div className="data-toolbar">
          <SelectField label={t('data.entity')} value={entity} onChange={(v) => { setEntity(v as Entity); setJob(null); }} options={[{ value: 'parties', label: t('nav.parties') }, { value: 'products', label: t('nav.products') }]} />
          <label className="field"><span>{t('data.file')}</span><input ref={file} type="file" accept=".csv,.xlsx" /></label>
          <button className="btn btn-primary" disabled={busy} onClick={() => void upload()}>{t('data.preview')}</button>
          <button className="btn" onClick={() => void save(`/api/v1/data/templates/${e}`, `${e}-template.csv`)}>{t('data.template')}</button>
          <button className="btn" onClick={() => void save(`/api/v1/data/export/${e}?format=csv`, `${e}.csv`)}>{t('data.export.csv')}</button>
          <button className="btn" onClick={() => void save(`/api/v1/data/export/${e}?format=xlsx`, `${e}.xlsx`)}>{t('data.export.xlsx')}</button>
        </div>
        {err && <p className="field-error" role="alert" style={{ padding: '0 16px 12px' }}>{err}</p>}
      </section>
      {job && (
        <section className="panel" style={{ marginTop: 16 }}>
          <div className="panel-head">
            <h2>{t('data.review')} · <span className="muted">{job.filename}</span></h2>
            <div className="row" style={{ gap: 8 }}>
              <span className="badge badge-active">{t('data.summary', { ok: job.valid_count, bad: job.error_count })}</span>
              <span className="badge">{t(`data.status.${job.status}` as 'data.status.previewed')}</span>
              {job.status === 'previewed' && <><button className="btn btn-primary" disabled={busy || job.valid_count === 0} onClick={() => void act('commit')}>{t('data.commit', { n: job.valid_count })}</button><button className="btn" onClick={() => void cancel()}>{t('data.cancel')}</button></>}
              {job.status === 'committed' && <button className="btn" disabled={busy} onClick={() => void act('undo')}>{t('data.undo')}</button>}
            </div>
          </div>
          {job.ignoredColumns?.length ? <p className="muted" style={{ padding: '0 16px' }}>{t('data.ignored', { cols: job.ignoredColumns.join(', ') })}</p> : null}
          {job.result?.created && <p className="muted" style={{ padding: '0 16px' }}>{t('data.result', { n: job.result.created.length, f: job.result.failed?.length ?? 0 })}{job.result.kept?.length ? ` · ${t('data.kept', { n: job.result.kept.length })}` : ''}</p>}
          <DataTable rows={job.rows ?? []} columns={cols} rowKey={(r) => String(r.line)} exportName="import-preview" />
        </section>
      )}
      <section className="panel" style={{ marginTop: 16 }}>
        <div className="panel-head"><h2>{t('data.history')}</h2></div>
        <DataTable rows={history.data ?? []} columns={[
          { id: 'when', header: t('audit.col.when'), value: (j) => j.created_at, format: (j) => new Date(j.created_at).toLocaleString() },
          { id: 'entity', header: t('data.entity'), value: (j) => j.entity },
          { id: 'file', header: t('data.file'), value: (j) => j.filename },
          { id: 'ok', header: t('data.row.ok'), value: (j) => j.valid_count },
          { id: 'bad', header: t('data.row.error'), value: (j) => j.error_count },
          { id: 'st', header: t('users.col.status'), value: (j) => j.status, format: (j) => t(`data.status.${j.status}` as 'data.status.previewed') },
        ]} rowKey={(j) => j.id} exportName="imports" onRowClick={(j) => void run(async () => setJob(await request<Job>('GET', `/api/v1/data/imports/${j.id}`)))} />
      </section>
    </>
  );
}

function Duplicates() {
  const { t } = useI18n();
  const { companyId, me } = useSession();
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  const [pick, setPick] = useState<Record<number, string>>({});
  const list = useQuery({ queryKey: ['dups', companyId], enabled: !!companyId, queryFn: () => request<Dup[]>('GET', '/api/v1/data/duplicates/parties') });
  const canMerge = me?.permissions.includes('md.parties.merge');
  const merge = async (g: Dup, survivorId: string) => {
    setErr(null);
    try {
      for (const p of g.parties) if (p.id !== survivorId) await request('POST', '/api/v1/data/duplicates/parties/merge', { survivorId, sourceId: p.id });
      await qc.invalidateQueries({ queryKey: ['dups'] }); await qc.invalidateQueries({ queryKey: ['parties'] });
    } catch (e) { setErr((e as Error).message); }
  };
  const groups = list.data ?? [];
  return (
    <>
      <p className="muted">{t('data.dups.hint')}</p>
      {err && <p className="field-error" role="alert">{err}</p>}
      {!groups.length && !list.isLoading && <section className="panel"><div className="panel-body muted">{t('data.dups.none')}</div></section>}
      {groups.map((g, i) => {
        const survivor = pick[i] ?? g.parties[0]!.id;
        return (
          <section className="panel" key={g.parties.map((p) => p.id).join()} style={{ marginBottom: 16 }}>
            <div className="panel-head"><h2>{t('data.dups.group', { n: g.parties.length })}</h2>
              <div className="row" style={{ gap: 8 }}>{g.reasons.map((r) => <span key={r} className="badge">{t(`data.reason.${r}` as 'data.reason.tax_id')}</span>)}
                {canMerge && <button className="btn btn-primary" onClick={() => { if (window.confirm(t('data.dups.confirm'))) void merge(g, survivor); }}>{t('data.dups.merge')}</button>}</div></div>
            <DataTable rows={g.parties} rowKey={(p) => p.id} exportName="duplicates" columns={[
              { id: 'keep', header: t('data.dups.keep'), value: (p) => (p.id === survivor ? 1 : 0), render: (p) => <input type="radio" name={`g${i}`} aria-label={t('data.dups.keep')} checked={p.id === survivor} onChange={() => setPick({ ...pick, [i]: p.id })} /> },
              { id: 'code', header: t('org.col.code'), value: (p) => p.code },
              { id: 'name', header: t('org.col.name'), value: (p) => p.legal_name },
              { id: 'tax', header: t('org.col.taxId'), value: (p) => p.tax_id_masked },
              { id: 'email', header: t('users.col.email'), value: (p) => p.email },
            ]} />
          </section>
        );
      })}
    </>
  );
}
