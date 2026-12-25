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
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const when = (v: unknown) => s(v).slice(0, 16).replace('T', ' ');
const TYPES = ['text', 'number', 'date', 'boolean', 'select'];
const OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists', 'empty'];
const ACTIONS = ['notify', 'set_custom_field', 'start_approval', 'http', 'plugin'];
interface FField { key: string; label: string; type: string; required: boolean; options: string }

export function NoCodePage() {
  const { t } = useI18n(); const qc = useQueryClient(); const { companyId } = useSession(); const [tab, setTab] = useState<'forms' | 'rules'>('forms'); const [err, setErr] = useState<string | null>(null);
  const forms = useQuery({ queryKey: ['nc-f', companyId], enabled: !!companyId, queryFn: () => request<Row[]>('GET', '/api/v1/nocode/forms') });
  const rules = useQuery({ queryKey: ['nc-r', companyId], enabled: !!companyId, queryFn: () => request<Row[]>('GET', '/api/v1/nocode/rules') });
  const [fd, setFd] = useState<{ code: string; name: string; fields: FField[] } | null>(null); const [sub, setSub] = useState<{ form: Row; data: Record<string, string> } | null>(null); const [subs, setSubs] = useState<Row[] | null>(null);
  const [rd, setRd] = useState<Record<string, string> | null>(null); const [runs, setRuns] = useState<Row[] | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); await qc.invalidateQueries(); return true; } catch (e) { setErr((e as Error).message); return false; } };
  const saveForm = async () => { if (!fd) return; if (await run(() => request('POST', '/api/v1/nocode/forms', { code: fd.code, name: fd.name, fields: fd.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, required: f.required, config: f.type === 'select' ? { options: f.options.split(',').map((o) => o.trim()).filter(Boolean) } : {} })) }))) setFd(null); };
  const saveRule = async () => { if (!rd) return; const action: Row = rd.action === 'notify' ? { type: 'notify', toActor: true, title: rd.title } : rd.action === 'set_custom_field' ? { type: 'set_custom_field', key: rd.key, value: rd.value } : rd.action === 'http' ? { type: 'http', url: rd.url } : rd.action === 'plugin' ? { type: 'plugin', key: rd.key } : { type: 'start_approval', summary: rd.title };
    if (await run(() => request('POST', '/api/v1/nocode/rules', { name: rd.name, trigger: rd.trigger, ...(rd.field ? { conditions: { field: rd.field, op: rd.op, ...(['exists', 'empty'].includes(rd.op ?? '') ? {} : { value: rd.value2 }) } } : {}), actions: [action] }))) setRd(null); };
  return (
    <div className="page">
      <h1>{t(k('nc.title'))}</h1>
      <div className="tabs">{(['forms', 'rules'] as const).map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => setTab(x)}>{t(k(`nc.tab.${x}`))}</button>)}</div>
      {err && <div className="alert alert-error">{err}</div>}
      {tab === 'forms' && <>
        <p className="muted">{t(k('nc.forms.help'))}</p><div style={{ margin: '12px 0' }}><button className="btn btn-primary" onClick={() => setFd({ code: '', name: '', fields: [{ key: '', label: '', type: 'text', required: false, options: '' }] })}>{t(k('nc.form.new'))}</button></div>
        <DataTable rows={forms.data ?? []} rowKey={(r) => s(r.id)} exportName="forms" columns={[{ id: 'c', header: t(k('nc.code')), value: (r) => s(r.code) }, { id: 'n', header: t(k('apic.name')), value: (r) => s(r.name) }, { id: 'f', header: t(k('nc.fields')), value: (r) => s((r.fields as unknown[]).length), align: 'right' }, { id: 'v', header: 'v', value: (r) => s(r.version), align: 'right' }, { id: 's', header: t(k('prj.status')), value: (r) => s(r.status) }, { id: 'u', header: t(k('nc.submissions')), value: (r) => s(r.submissions), align: 'right' },
          { id: 'a', header: '', value: () => '', render: (r) => <span style={{ display: 'flex', gap: 10 }}>
            {r.status === 'draft' && <button className="btn-link" onClick={() => void run(() => request('PUT', `/api/v1/nocode/forms/${s(r.code)}`, { status: 'published' }))}>{t(k('nc.publish'))}</button>}
            {r.status === 'published' && <button className="btn-link" onClick={() => setSub({ form: r, data: {} })}>{t(k('nc.fill'))}</button>}
            <button className="btn-link" onClick={async () => setSubs(await request<Row[]>('GET', `/api/v1/nocode/forms/${s(r.code)}/submissions`))}>{t(k('nc.submissions'))}</button></span> }]} />
      </>}
      {tab === 'rules' && <>
        <p className="muted">{t(k('nc.rules.help'))}</p><div style={{ margin: '12px 0' }}><button className="btn btn-primary" onClick={() => setRd({ name: '', trigger: 'party.create', field: '', op: 'eq', value2: '', action: 'notify', title: '' })}>{t(k('nc.rule.new'))}</button></div>
        <DataTable rows={rules.data ?? []} rowKey={(r) => s(r.id)} exportName="rules" columns={[{ id: 'n', header: t(k('apic.name')), value: (r) => s(r.name) }, { id: 't', header: t(k('nc.trigger')), value: (r) => s(r.trigger) }, { id: 'ac', header: t(k('nc.actions')), value: (r) => (r.actions as { type: string }[]).map((a) => a.type).join(' → ') }, { id: 'r', header: t(k('nc.runs')), value: (r) => s(r.runs), align: 'right' }, { id: 'f', header: t(k('int.failed')), value: (r) => s(r.failures), align: 'right' },
          { id: 's', header: t(k('prj.status')), value: (r) => (r.active ? 'active' : 'paused'), render: (r) => <span style={{ color: r.active ? '#1b6e3c' : '#b54708' }} title={s(r.pausedReason)}>{r.active ? 'active' : 'paused'}</span> },
          { id: 'a', header: '', value: () => '', render: (r) => <span style={{ display: 'flex', gap: 10 }}><button className="btn-link" onClick={async () => setRuns(await request<Row[]>('GET', `/api/v1/nocode/rules/${s(r.id)}/runs`))}>{t(k('nc.history'))}</button><button className="btn-link" onClick={() => void run(() => request('PUT', `/api/v1/nocode/rules/${s(r.id)}`, { active: !r.active }))}>{r.active ? t(k('int.disable')) : t(k('int.enable'))}</button><button className="btn-link" onClick={() => { if (window.confirm(t(k('int.delete.confirm')))) void run(() => request('DELETE', `/api/v1/nocode/rules/${s(r.id)}`)); }}>{t(k('int.delete'))}</button></span> }]} />
      </>}
      {fd && <Modal title={t(k('nc.form.new'))} onClose={() => setFd(null)}>
        <TextField label={t(k('nc.code'))} value={fd.code} onChange={(v) => setFd({ ...fd, code: v })} /><TextField label={t(k('apic.name'))} value={fd.name} onChange={(v) => setFd({ ...fd, name: v })} />
        {fd.fields.map((f, i) => <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 110px', gap: 8, alignItems: 'end' }}>
          <TextField label="key" value={f.key} onChange={(v) => setFd({ ...fd, fields: fd.fields.map((x, j) => (j === i ? { ...x, key: v } : x)) })} /><TextField label={t(k('nc.label'))} value={f.label} onChange={(v) => setFd({ ...fd, fields: fd.fields.map((x, j) => (j === i ? { ...x, label: v } : x)) })} />
          <SelectField label={t(k('grc.type'))} value={f.type} onChange={(v) => setFd({ ...fd, fields: fd.fields.map((x, j) => (j === i ? { ...x, type: v } : x)) })} options={TYPES.map((x) => ({ value: x, label: x }))} />
          {f.type === 'select' && <TextField label={t(k('nc.options'))} value={f.options} onChange={(v) => setFd({ ...fd, fields: fd.fields.map((x, j) => (j === i ? { ...x, options: v } : x)) })} />}</div>)}
        <p><button className="btn-link" onClick={() => setFd({ ...fd, fields: [...fd.fields, { key: '', label: '', type: 'text', required: false, options: '' }] })}>+ {t(k('nc.addField'))}</button></p><button className="btn btn-primary" onClick={() => void saveForm()}>{t(k('apic.create'))}</button></Modal>}
      {sub && <Modal title={s(sub.form.name)} onClose={() => setSub(null)}>{(sub.form.fields as { key: string; label: string; type: string; config?: { options?: string[] } }[]).map((f) => f.type === 'select'
        ? <SelectField key={f.key} label={f.label} value={sub.data[f.key] ?? ''} onChange={(v) => setSub({ ...sub, data: { ...sub.data, [f.key]: v } })} options={[{ value: '', label: '—' }, ...(f.config?.options ?? []).map((o) => ({ value: o, label: o }))]} />
        : <TextField key={f.key} label={f.label} type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'} value={sub.data[f.key] ?? ''} onChange={(v) => setSub({ ...sub, data: { ...sub.data, [f.key]: v } })} />)}
        <button className="btn btn-primary" onClick={() => { const fields = sub.form.fields as { key: string; type: string }[]; const data: Row = {}; for (const f of fields) { const v = sub.data[f.key]; if (v !== undefined && v !== '') data[f.key] = f.type === 'number' ? Number(v) : f.type === 'boolean' ? v === 'true' : v; } void run(() => request('POST', `/api/v1/nocode/forms/${s(sub.form.code)}/submit`, { data })).then((ok) => { if (ok) setSub(null); }); }}>{t(k('nc.send'))}</button></Modal>}
      {subs && <Modal title={t(k('nc.submissions'))} onClose={() => setSubs(null)}><DataTable rows={subs} rowKey={(r) => s(r.id)} exportName="submissions" columns={[{ id: 'w', header: t(k('edi.when')), value: (r) => when(r.created_at) }, { id: 'u', header: t(k('nc.by')), value: (r) => s(r.submitted_by) }, { id: 'd', header: t(k('nc.data')), value: (r) => JSON.stringify(r.data) }]} /></Modal>}
      {runs && <Modal title={t(k('nc.history'))} onClose={() => setRuns(null)}><DataTable rows={runs} rowKey={(r) => s(r.id)} exportName="rule-runs" columns={[{ id: 'w', header: t(k('edi.when')), value: (r) => when(r.created_at) }, { id: 'e', header: t(k('int.event')), value: (r) => s(r.event_type) }, { id: 's', header: t(k('prj.status')), value: (r) => s(r.status), render: (r) => <span style={{ color: r.status === 'ok' ? '#1b6e3c' : '#b42318' }}>{s(r.status)}</span> }, { id: 'd', header: t(k('nc.data')), value: (r) => JSON.stringify(r.detail) }]} /></Modal>}
      {rd && <Modal title={t(k('nc.rule.new'))} onClose={() => setRd(null)}>
        <TextField label={t(k('apic.name'))} value={rd.name ?? ''} onChange={(v) => setRd({ ...rd, name: v })} /><TextField label={t(k('nc.trigger'))} value={rd.trigger ?? ''} onChange={(v) => setRd({ ...rd, trigger: v })} hint="party.create, ar_document.post, *.void" />
        <TextField label={t(k('nc.when'))} value={rd.field ?? ''} onChange={(v) => setRd({ ...rd, field: v })} hint="after.legal_name · after.total" />
        {rd.field && <div style={{ display: 'grid', gridTemplateColumns: '140px 1fr', gap: 8 }}><SelectField label={t(k('nc.op'))} value={rd.op ?? 'eq'} onChange={(v) => setRd({ ...rd, op: v })} options={OPS.map((x) => ({ value: x, label: x }))} /><TextField label={t(k('nc.value'))} value={rd.value2 ?? ''} onChange={(v) => setRd({ ...rd, value2: v })} /></div>}
        <SelectField label={t(k('nc.then'))} value={rd.action ?? 'notify'} onChange={(v) => setRd({ ...rd, action: v })} options={ACTIONS.map((x) => ({ value: x, label: x }))} />
        {rd.action === 'plugin' && <TextField label="plugin key" value={rd.key ?? ''} onChange={(v) => setRd({ ...rd, key: v })} />}
        {rd.action === 'set_custom_field' && <><TextField label="key" value={rd.key ?? ''} onChange={(v) => setRd({ ...rd, key: v })} /><TextField label={t(k('nc.value'))} value={rd.value ?? ''} onChange={(v) => setRd({ ...rd, value: v })} /></>}
        {rd.action === 'http' && <TextField label="URL (https)" value={rd.url ?? ''} onChange={(v) => setRd({ ...rd, url: v })} />}
        {(rd.action === 'notify' || rd.action === 'start_approval') && <TextField label={t(k('nc.message'))} value={rd.title ?? ''} onChange={(v) => setRd({ ...rd, title: v })} hint="{{after.legal_name}}" />}
        <button className="btn btn-primary" onClick={() => void saveRule()}>{t(k('apic.create'))}</button></Modal>}
    </div>
  );
}
