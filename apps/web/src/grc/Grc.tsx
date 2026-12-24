import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { Modal } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
type Row = Record<string, unknown>;
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };
const today = () => new Date().toISOString().slice(0, 10);
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const TABS = ['sod', 'controls', 'privacy', 'retention', 'audit'] as const;
const SEV: Record<string, string> = { high: '#b42318', medium: '#b54708', low: '#475467' };

export function GrcPage() {
  const { t } = useI18n(); const qc = useQueryClient(); const [tab, setTab] = useState<(typeof TABS)[number]>('sod'); const [err, setErr] = useState<string | null>(null); const [year, setYear] = useState(String(new Date().getUTCFullYear()));
  const [modal, setModal] = useState<null | { kind: 'test' | 'request' | 'exception' | 'policy'; row?: Row }>(null); const [f, setF] = useState<Record<string, string>>({}); const [out, setOut] = useState<unknown>(null);
  const act = async (method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) => { setErr(null); try { const r = await request<unknown>(method, path, body); await qc.invalidateQueries(); return r; } catch (e) { setErr((e as Error).message); return undefined; } };
  const viol = useGet<{ rules: number; summary: Record<string, number>; violations: Row[] }>('grc-v', '/api/v1/grc/sod/violations', tab === 'sod'); const rules = useGet<Row[]>('grc-r', '/api/v1/grc/sod/rules', tab === 'sod');
  const controls = useGet<Row[]>('grc-c', '/api/v1/grc/controls', tab === 'controls'); const reqs = useGet<Row[]>('grc-q', '/api/v1/grc/privacy/requests', tab === 'privacy'); const pol = useGet<Row[]>('grc-p', '/api/v1/grc/retention/policies', tab === 'retention');
  const pkg = useGet<Row>('grc-a', `/api/v1/grc/audit/package?year=${year}`, tab === 'audit' && /^\d{4}$/.test(year)); const jet = useGet<{ journals: number; criteria: { criterion: string; count: number }[] }>('grc-j', `/api/v1/grc/audit/journal-testing?from=${year}-01-01&to=${year}-12-31`, tab === 'audit' && /^\d{4}$/.test(year));
  const sm = viol.data?.summary; const link = (label: string, fn: () => void) => <button className="btn-link" onClick={fn}>{label}</button>;
  const close = () => { setModal(null); setF({}); };
  return (
    <div className="page">
      <h1>{t(k('grc.title'))}</h1>
      <div className="tabs">{TABS.map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => { setTab(x); setErr(null); setOut(null); }}>{t(k(`grc.tab.${x}`))}</button>)}</div>
      {err && <div className="alert alert-error">{err}</div>}

      {tab === 'sod' && <>
        <div style={{ display: 'flex', gap: 8, margin: '12px 0', flexWrap: 'wrap', alignItems: 'center' }}>
          {sm && [['grc.sod.open', sm.open], ['grc.sod.high', sm.high], ['grc.sod.mitigated', sm.mitigated]].map(([l, v]) => <div key={String(l)} className="panel" style={{ padding: '6px 14px' }}><div className="muted" style={{ fontSize: 11 }}>{t(k(String(l)))}</div><div style={{ fontWeight: 600, fontSize: 18 }}>{String(v)}</div></div>)}
          <span style={{ flex: 1 }} /><button className="btn" onClick={() => void act('POST', '/api/v1/grc/sod/rules/seed')}>{t(k('grc.sod.seed'))} ({rules.data?.length ?? 0})</button>
        </div>
        <DataTable rows={viol.data?.violations ?? []} rowKey={(r) => `${s(r.ruleCode)}${s(r.userId)}`} exportName="sod-violations" columns={[
          { id: 'sev', header: t(k('grc.severity')), value: (r) => s(r.severity), render: (r) => <strong style={{ color: SEV[s(r.severity)] }}>{s(r.severity)}</strong> }, { id: 'rule', header: t(k('grc.rule')), value: (r) => `${s(r.ruleCode)} · ${s(r.ruleName)}` }, { id: 'user', header: t(k('grc.user')), value: (r) => s(r.email) },
          { id: 'conf', header: t(k('grc.conflict')), value: (r) => `${(r.conflictA as string[]).join(', ')} ↔ ${(r.conflictB as string[]).join(', ')}` },
          { id: 'st', header: t(k('prj.status')), value: (r) => (r.mitigated ? s(r.exceptionReason) : t(k('grc.open'))), render: (r) => (r.mitigated ? <span style={{ color: '#1b6e3c' }}>✓ {s(r.exceptionReason)}</span> : link(t(k('grc.sod.except')), () => { const rule = rules.data?.find((x) => x.code === r.ruleCode); setF({ ruleId: s(rule?.id), userId: s(r.userId), reason: '', expiresOn: '' }); setModal({ kind: 'exception', row: r }); })) }]} />
      </>}

      {tab === 'controls' && <>
        <div style={{ margin: '12px 0' }}><button className="btn" onClick={() => void act('POST', '/api/v1/grc/controls/seed')}>{t(k('grc.controls.seed'))}</button></div>
        <DataTable rows={controls.data ?? []} rowKey={(r) => s(r.id)} exportName="controls" columns={[{ id: 'c', header: t(k('prj.code')), value: (r) => s(r.code) }, { id: 'n', header: t(k('grc.control')), value: (r) => s(r.name) }, { id: 'p', header: t(k('grc.process')), value: (r) => s(r.process) }, { id: 't', header: t(k('grc.type')), value: (r) => `${s(r.control_type)}${r.automated ? ' · auto' : ''}` }, { id: 'f', header: t(k('grc.frequency')), value: (r) => s(r.frequency) },
          { id: 'l', header: t(k('grc.lastTest')), value: (r) => s(r.last_tested), render: (r) => (r.last_tested ? <span style={{ color: r.last_result === 'fail' ? '#b42318' : '#1b6e3c' }}>{s(r.last_tested)} · {s(r.last_result)}{r.last_deficiency ? ` (${s(r.last_deficiency)})` : ''}</span> : <span className="muted">—</span>) },
          { id: 'a', header: '', value: () => '', render: (r) => link(t(k('grc.record')), () => { setF({ testedOn: today(), result: 'pass', deficiency: 'minor', notes: '' }); setModal({ kind: 'test', row: r }); }) }]} />
      </>}

      {tab === 'privacy' && <>
        <div style={{ margin: '12px 0' }}><button className="btn btn-primary" onClick={() => { setF({ kind: 'access', subjectType: 'party', subjectName: '', subjectId: '', subjectEmail: '' }); setModal({ kind: 'request' }); }}>{t(k('grc.privacy.new'))}</button></div>
        <DataTable rows={reqs.data ?? []} rowKey={(r) => s(r.id)} exportName="privacy-requests" columns={[{ id: 'n', header: '#', value: (r) => s(r.number) }, { id: 'k', header: t(k('grc.type')), value: (r) => t(k(`grc.kind.${s(r.kind)}`)) }, { id: 's', header: t(k('grc.subject')), value: (r) => s(r.subject_name) }, { id: 'r', header: t(k('grc.received')), value: (r) => s(r.received_on) },
          { id: 'd', header: t(k('grc.due')), value: (r) => s(r.due_on), render: (r) => <span style={{ color: r.overdue ? '#b42318' : undefined, fontWeight: r.overdue ? 600 : undefined }}>{s(r.due_on)}{r.overdue ? ` · ${t(k('grc.overdue'))}` : ''}</span> }, { id: 'st', header: t(k('prj.status')), value: (r) => s(r.status) },
          { id: 'a', header: '', value: () => '', render: (r) => { const id = s(r.id); const st = s(r.status); const kind = s(r.kind); return <span style={{ display: 'flex', gap: 10 }}>
            {st === 'received' && link(t(k('grc.verify')), () => void act('POST', `/api/v1/grc/privacy/requests/${id}/verify`))}
            {st === 'verified' && kind === 'access' && link(t(k('grc.export')), async () => { try { setOut(await request<unknown>('GET', `/api/v1/grc/privacy/requests/${id}/export`)); } catch (e) { setErr((e as Error).message); } })}
            {st === 'verified' && kind === 'delete' && link(t(k('grc.erase')), () => { if (window.confirm(t(k('grc.erase.confirm')))) void act('POST', `/api/v1/grc/privacy/requests/${id}/erase`); })}
            {st === 'verified' && kind !== 'delete' && link(t(k('grc.complete')), () => { const x = window.prompt(t(k('grc.resolution'))); if (x) void act('POST', `/api/v1/grc/privacy/requests/${id}/complete`, { resolution: x }); })}</span>; } }]} />
        {out !== null && <pre className="panel" style={{ padding: 12, maxHeight: 320, overflow: 'auto', fontSize: 12, marginTop: 12 }}>{JSON.stringify(out, null, 2)}</pre>}
      </>}

      {tab === 'retention' && <>
        <p className="muted">{t(k('grc.retention.help'))}</p>
        <div style={{ margin: '12px 0', display: 'flex', gap: 8 }}><button className="btn" onClick={async () => setOut(await act('POST', '/api/v1/grc/retention/run', { dryRun: true }))}>{t(k('grc.retention.dry'))}</button><button className="btn btn-primary" onClick={() => { if (window.confirm(t(k('grc.retention.confirm')))) void act('POST', '/api/v1/grc/retention/run', { dryRun: false }).then((x) => setOut(x)); }}>{t(k('grc.retention.run'))}</button></div>
        <DataTable rows={pol.data ?? []} rowKey={(r) => s(r.category)} exportName="retention" columns={[{ id: 'c', header: t(k('grc.category')), value: (r) => t(k(`grc.cat.${s(r.category)}`)) }, { id: 'm', header: t(k('grc.minDays')), value: (r) => s(r.minimumDays), align: 'right' }, { id: 'd', header: t(k('grc.days')), value: (r) => s(r.retentionDays), align: 'right' }, { id: 'h', header: t(k('grc.hold')), value: (r) => (r.legalHold ? '⚑' : '') },
          { id: 'l', header: t(k('grc.lastRun')), value: (r) => s((r.lastRun as Row | null)?.run_at).slice(0, 10) }, { id: 'a', header: '', value: () => '', render: (r) => link(t(k('grc.edit')), () => { setF({ category: s(r.category), days: s(r.retentionDays ?? r.minimumDays), hold: r.legalHold ? 'true' : 'false' }); setModal({ kind: 'policy', row: r }); }) }]} />
        {out !== null && <pre className="panel" style={{ padding: 12, fontSize: 12, marginTop: 12 }}>{JSON.stringify((out as { results?: unknown }).results ?? out, null, 2)}</pre>}
      </>}

      {tab === 'audit' && <>
        <div style={{ display: 'flex', gap: 8, alignItems: 'end', margin: '12px 0' }}><TextField label={t(k('cp.param.year'))} value={year} onChange={setYear} /></div>
        {pkg.data && <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>{[['grc.a.users', (pkg.data.userAccess as Row).activeUsers], ['grc.a.sod', (pkg.data.segregationOfDuties as Row).open], ['grc.a.tested', `${s((pkg.data.controls as Row).tested)}/${s((pkg.data.controls as Row).total)}`], ['grc.a.failed', (pkg.data.controls as Row).failedTests], ['grc.a.journals', jet.data?.journals ?? '…']].map(([l, v]) => <div key={String(l)} className="panel" style={{ padding: '6px 14px' }}><div className="muted" style={{ fontSize: 11 }}>{t(k(String(l)))}</div><div style={{ fontWeight: 600, fontSize: 18 }}>{s(v)}</div></div>)}</div>
          <h4>{t(k('grc.a.jet'))}</h4><DataTable rows={(jet.data?.criteria ?? []) as unknown as Row[]} rowKey={(r) => s(r.criterion)} exportName="journal-testing" columns={[{ id: 'c', header: t(k('grc.criterion')), value: (r) => t(k(`grc.flag.${s(r.criterion)}`)) }, { id: 'n', header: '#', value: (r) => s(r.count), align: 'right' }]} />
          <h4>{t(k('grc.a.controls'))}</h4><DataTable rows={((pkg.data.controls as Row).detail ?? []) as Row[]} rowKey={(r) => s(r.code)} exportName="control-evidence" columns={[{ id: 'c', header: t(k('prj.code')), value: (r) => s(r.code) }, { id: 'n', header: t(k('grc.control')), value: (r) => s(r.name) }, { id: 't', header: t(k('grc.a.tests')), value: (r) => s(r.tests), align: 'right' }, { id: 'f', header: t(k('grc.a.failed')), value: (r) => s(r.failed), align: 'right' }]} />
        </>}
      </>}

      {modal?.kind === 'test' && <Modal title={`${s(modal.row?.code)} · ${s(modal.row?.name)}`} onClose={close}>
        <TextField label={t(k('grc.testedOn'))} value={f.testedOn ?? ''} onChange={(v) => setF({ ...f, testedOn: v })} /><SelectField label={t(k('grc.result'))} value={f.result ?? ''} onChange={(v) => setF({ ...f, result: v })} options={['pass', 'fail', 'not_applicable'].map((x) => ({ value: x, label: x }))} />
        {f.result === 'fail' && <SelectField label={t(k('grc.deficiency'))} value={f.deficiency ?? ''} onChange={(v) => setF({ ...f, deficiency: v })} options={['minor', 'significant', 'material'].map((x) => ({ value: x, label: x }))} />}<TextField label={t(k('grc.notes'))} value={f.notes ?? ''} onChange={(v) => setF({ ...f, notes: v })} />
        <button className="btn btn-primary" onClick={async () => { if (await act('POST', `/api/v1/grc/controls/${s(modal.row?.id)}/tests`, { testedOn: f.testedOn, result: f.result, ...(f.result === 'fail' ? { deficiency: f.deficiency } : {}), ...(f.notes ? { notes: f.notes } : {}) })) close(); }}>{t(k('grc.record'))}</button></Modal>}
      {modal?.kind === 'exception' && <Modal title={t(k('grc.sod.except'))} onClose={close}>
        <p className="muted">{s(modal.row?.ruleCode)} · {s(modal.row?.email)}</p><TextField label={t(k('grc.reason'))} value={f.reason ?? ''} onChange={(v) => setF({ ...f, reason: v })} /><TextField label={t(k('grc.expires'))} value={f.expiresOn ?? ''} onChange={(v) => setF({ ...f, expiresOn: v })} hint="YYYY-MM-DD" />
        <button className="btn btn-primary" onClick={async () => { if (await act('POST', '/api/v1/grc/sod/exceptions', { ruleId: f.ruleId, userId: f.userId, reason: f.reason, ...(f.expiresOn ? { expiresOn: f.expiresOn } : {}) })) close(); }}>{t(k('grc.sod.except'))}</button></Modal>}
      {modal?.kind === 'request' && <Modal title={t(k('grc.privacy.new'))} onClose={close}>
        <SelectField label={t(k('grc.type'))} value={f.kind ?? ''} onChange={(v) => setF({ ...f, kind: v })} options={['access', 'delete', 'correct', 'opt_out'].map((x) => ({ value: x, label: t(k(`grc.kind.${x}`)) }))} /><SelectField label={t(k('grc.subjectType'))} value={f.subjectType ?? ''} onChange={(v) => setF({ ...f, subjectType: v })} options={['party', 'employee', 'other'].map((x) => ({ value: x, label: x }))} />
        <TextField label={t(k('grc.subject'))} value={f.subjectName ?? ''} onChange={(v) => setF({ ...f, subjectName: v })} />{f.subjectType !== 'other' && <TextField label={t(k('grc.subjectId'))} value={f.subjectId ?? ''} onChange={(v) => setF({ ...f, subjectId: v })} />}<TextField label="Email" value={f.subjectEmail ?? ''} onChange={(v) => setF({ ...f, subjectEmail: v })} />
        <button className="btn btn-primary" onClick={async () => { if (await act('POST', '/api/v1/grc/privacy/requests', { kind: f.kind, subjectType: f.subjectType, subjectName: f.subjectName, ...(f.subjectId ? { subjectId: f.subjectId } : {}), ...(f.subjectEmail ? { subjectEmail: f.subjectEmail } : {}) })) close(); }}>{t(k('grc.privacy.new'))}</button></Modal>}
      {modal?.kind === 'policy' && <Modal title={t(k(`grc.cat.${f.category ?? ''}`))} onClose={close}>
        <TextField label={t(k('grc.days'))} value={f.days ?? ''} onChange={(v) => setF({ ...f, days: v })} hint={`≥ ${s(modal.row?.minimumDays)}`} /><SelectField label={t(k('grc.hold'))} value={f.hold ?? 'false'} onChange={(v) => setF({ ...f, hold: v })} options={[{ value: 'false', label: 'No' }, { value: 'true', label: t(k('grc.hold')) }]} />
        <button className="btn btn-primary" onClick={async () => { if (await act('PUT', `/api/v1/grc/retention/policies/${f.category}`, { retentionDays: Number(f.days), legalHold: f.hold === 'true', enabled: true })) close(); }}>{t(k('grc.save'))}</button></Modal>}
    </div>
  );
}
