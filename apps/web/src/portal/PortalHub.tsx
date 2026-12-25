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
const money = (v: unknown) => Number(v).toLocaleString(undefined, { style: 'currency', currency: 'USD' });
interface Thread extends Row { messages: { side: string; author: string; body: string; created_at: string }[] }

function Conversation({ thread, onSend, onClose, staff }: { thread: Thread; onSend: (body: string, close?: boolean) => Promise<void>; onClose: () => void; staff: boolean }) {
  const { t } = useI18n(); const [body, setBody] = useState('');
  return (
    <Modal title={s(thread.subject)} onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 320, overflow: 'auto' }}>
        {thread.messages.map((m, i) => <div key={i} style={{ alignSelf: (m.side === 'staff') === staff ? 'flex-end' : 'flex-start', background: m.side === 'staff' ? '#e8eef7' : '#f3f4f6', padding: '8px 12px', borderRadius: 6, maxWidth: '80%' }}><div className="muted" style={{ fontSize: 12 }}>{m.author} · {when(m.created_at)}</div><div style={{ whiteSpace: 'pre-wrap' }}>{m.body}</div></div>)}
      </div>
      {thread.status === 'open' ? <><textarea rows={3} style={{ width: '100%', marginTop: 10 }} value={body} onChange={(e) => setBody(e.target.value)} />
        <div style={{ display: 'flex', gap: 8 }}><button className="btn btn-primary" disabled={!body.trim()} onClick={async () => { await onSend(body, false); setBody(''); }}>{t(k('ph.send'))}</button>{staff && <button className="btn" disabled={!body.trim()} onClick={async () => { await onSend(body, true); setBody(''); }}>{t(k('ph.sendClose'))}</button>}</div></> : <p className="muted">{t(k('ph.closed'))}</p>}
    </Modal>
  );
}

/** Landing page of external users: which portals they have, their account position and their conversations with the company. */
export function PortalHubPage() {
  const { t } = useI18n(); const qc = useQueryClient(); const { companyId } = useSession(); const [err, setErr] = useState<string | null>(null);
  const hub = useQuery({ queryKey: ['ph-hub', companyId], enabled: !!companyId, queryFn: () => request<{ user: { fullName: string }; portals: { kind: string; party: string; route: string }[]; awaitingYourReply: number }>('GET', '/api/v1/portal/hub') });
  const hasCustomer = !!hub.data?.portals.some((p) => p.kind === 'customer');
  const account = useQuery({ queryKey: ['ph-acc', companyId], enabled: !!companyId && hasCustomer, queryFn: () => request<{ customer: string; openInvoices: Row[]; recentReceipts: Row[]; totals: Record<string, string> }>('GET', '/api/v1/portal/customer/account') });
  const threads = useQuery({ queryKey: ['ph-th', companyId], enabled: !!companyId, queryFn: () => request<Row[]>('GET', '/api/v1/portal/threads') });
  const [open, setOpen] = useState<Thread | null>(null); const [nt, setNt] = useState<{ kind: string; subject: string; body: string } | null>(null);
  const kinds = (hub.data?.portals ?? []).filter((p) => p.kind !== 'employee').map((p) => p.kind);
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); await qc.invalidateQueries(); } catch (e) { setErr((e as Error).message); } };
  return (
    <div className="page">
      <h1>{t(k('ph.title'))}</h1>
      {err && <div className="alert alert-error">{err}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12, margin: '12px 0' }}>
        {(hub.data?.portals ?? []).map((p) => <a key={p.kind} href={`#/${p.route}`} className="card" style={{ padding: 16, border: '1px solid #d9dde3', borderRadius: 8, textDecoration: 'none', color: 'inherit' }}><div className="muted">{t(k(`ph.kind.${p.kind}`))}</div><div style={{ fontWeight: 600, fontSize: 18 }}>{p.party}</div></a>)}
        {!!hub.data?.awaitingYourReply && <div style={{ padding: 16, border: '1px solid #b54708', borderRadius: 8, color: '#b54708' }}>{t(k('ph.awaiting'))}: {hub.data.awaitingYourReply}</div>}
      </div>
      {account.data && <><h2>{t(k('ph.account'))} · {account.data.customer}</h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 12, margin: '8px 0 16px' }}>{(['open', 'overdue', 'unappliedPayments', 'balance'] as const).map((x) => <div key={x} style={{ padding: 12, border: '1px solid #d9dde3', borderRadius: 8 }}><div className="muted">{t(k(`ph.t.${x}`))}</div><div style={{ fontSize: 20, fontWeight: 600, color: x === 'overdue' && Number(account.data.totals[x]) > 0 ? '#b42318' : undefined }}>{money(account.data.totals[x])}</div></div>)}</div>
        <DataTable rows={account.data.openInvoices} rowKey={(r) => s(r.id)} exportName="open-invoices" columns={[{ id: 'n', header: t(k('ph.invoice')), value: (r) => s(r.number) }, { id: 'd', header: t(k('ph.date')), value: (r) => s(r.doc_date) }, { id: 'du', header: t(k('ph.due')), value: (r) => s(r.due_date) }, { id: 'to', header: t(k('ph.total')), value: (r) => s(r.total), align: 'right' }, { id: 'o', header: t(k('ph.t.open')), value: (r) => s(r.open), align: 'right' }, { id: 'od', header: t(k('ph.overdue')), value: (r) => s(r.days_overdue), render: (r) => ((r.days_overdue as number) > 0 ? <span style={{ color: '#b42318' }}>{s(r.days_overdue)} d</span> : <span className="muted">—</span>), align: 'right' }]} /></>}
      <h2 style={{ marginTop: 20 }}>{t(k('ph.messages'))}</h2>
      <div style={{ margin: '8px 0' }}><button className="btn btn-primary" disabled={!kinds.length} onClick={() => setNt({ kind: kinds[0] ?? 'customer', subject: '', body: '' })}>{t(k('ph.new'))}</button></div>
      <DataTable rows={threads.data ?? []} rowKey={(r) => s(r.id)} exportName="conversations" columns={[{ id: 's', header: t(k('ph.subject')), value: (r) => s(r.subject), render: (r) => <button className="btn-link" onClick={async () => setOpen(await request<Thread>('GET', `/api/v1/portal/threads/${s(r.id)}`))}>{s(r.subject)}</button> }, { id: 'st', header: t(k('prj.status')), value: (r) => s(r.status) }, { id: 'l', header: t(k('ph.last')), value: (r) => when(r.last_message_at) }, { id: 'w', header: '', value: (r) => (r.last_side === 'staff' && r.status === 'open' ? 'reply' : ''), render: (r) => (r.last_side === 'staff' && r.status === 'open' ? <span style={{ color: '#b54708' }}>{t(k('ph.awaitingShort'))}</span> : null) }]} />
      {open && <Conversation staff={false} thread={open} onClose={() => setOpen(null)} onSend={async (body) => { await run(async () => setOpen(await request<Thread>('POST', `/api/v1/portal/threads/${s(open.id)}/messages`, { body }))); }} />}
      {nt && <Modal title={t(k('ph.new'))} onClose={() => setNt(null)}>{kinds.length > 1 && <SelectField label={t(k('grc.type'))} value={nt.kind} onChange={(v) => setNt({ ...nt, kind: v })} options={kinds.map((x) => ({ value: x, label: t(k(`ph.kind.${x}`)) }))} />}<TextField label={t(k('ph.subject'))} value={nt.subject} onChange={(v) => setNt({ ...nt, subject: v })} />
        <textarea rows={5} style={{ width: '100%' }} value={nt.body} onChange={(e) => setNt({ ...nt, body: e.target.value })} /><button className="btn btn-primary" disabled={!nt.subject.trim() || !nt.body.trim()} onClick={() => void run(async () => { await request('POST', '/api/v1/portal/threads', nt); setNt(null); })}>{t(k('ph.send'))}</button></Modal>}
    </div>
  );
}

/** Staff side: invite external users, manage their access and answer their messages. */
export function PortalAdminPage() {
  const { t } = useI18n(); const qc = useQueryClient(); const { companyId } = useSession(); const [tab, setTab] = useState<'inbox' | 'invitations' | 'accounts'>('inbox'); const [err, setErr] = useState<string | null>(null);
  const q = (key: string, path: string, on: boolean) => useQuery({ queryKey: [key, companyId], enabled: !!companyId && on, queryFn: () => request<Row[]>('GET', path) });
  const inbox = q('pa-i', '/api/v1/portal/inbox', tab === 'inbox'); const invs = q('pa-v', '/api/v1/portal/invitations', tab === 'invitations'); const accs = q('pa-a', '/api/v1/portal/accounts', tab === 'accounts'); const parties = q('pa-p', '/api/v1/parties', tab === 'invitations');
  const [open, setOpen] = useState<Thread | null>(null); const [inv, setInv] = useState<Record<string, string> | null>(null); const [link, setLink] = useState<string | null>(null);
  const run = async <T,>(fn: () => Promise<T>) => { setErr(null); try { const r = await fn(); await qc.invalidateQueries(); return r; } catch (e) { setErr((e as Error).message); return undefined; } };
  const eligible = (parties.data ?? []).filter((p) => (inv?.kind === 'supplier' ? p.is_supplier : p.is_customer));
  return (
    <div className="page">
      <h1>{t(k('pa.title'))}</h1>
      <div className="tabs">{(['inbox', 'invitations', 'accounts'] as const).map((x) => <button key={x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => setTab(x)}>{t(k(`pa.tab.${x}`))}</button>)}</div>
      {err && <div className="alert alert-error">{err}</div>}
      {tab === 'inbox' && <DataTable rows={inbox.data ?? []} rowKey={(r) => s(r.id)} exportName="portal-inbox" columns={[{ id: 'p', header: t(k('pa.party')), value: (r) => s(r.party) }, { id: 's', header: t(k('ph.subject')), value: (r) => s(r.subject), render: (r) => <button className="btn-link" onClick={async () => setOpen(await request<Thread>('GET', `/api/v1/portal/inbox/${s(r.id)}`))}>{s(r.subject)}</button> }, { id: 'u', header: t(k('nc.by')), value: (r) => s(r.opened_by) }, { id: 'l', header: t(k('ph.last')), value: (r) => when(r.last_message_at) }, { id: 'st', header: t(k('prj.status')), value: (r) => (r.status === 'open' && r.last_side === 'portal' ? 'awaiting us' : s(r.status)), render: (r) => <span style={{ color: r.status === 'open' && r.last_side === 'portal' ? '#b54708' : undefined }}>{r.status === 'open' && r.last_side === 'portal' ? t(k('pa.needsReply')) : s(r.status)}</span> }]} />}
      {tab === 'invitations' && <><div style={{ margin: '12px 0' }}><button className="btn btn-primary" onClick={() => setInv({ kind: 'customer', partyId: '', email: '', fullName: '' })}>{t(k('pa.invite'))}</button></div>
        <DataTable rows={invs.data ?? []} rowKey={(r) => s(r.id)} exportName="invitations" columns={[{ id: 'k', header: t(k('grc.type')), value: (r) => s(r.kind) }, { id: 'p', header: t(k('pa.party')), value: (r) => s(r.party) }, { id: 'e', header: 'Email', value: (r) => s(r.email) }, { id: 'x', header: t(k('pa.expires')), value: (r) => when(r.expires_at) }, { id: 's', header: t(k('prj.status')), value: (r) => s(r.status), render: (r) => <span style={{ color: r.status === 'accepted' ? '#1b6e3c' : r.status === 'pending' ? '#b54708' : '#6b7280' }}>{s(r.status)}</span> }, { id: 'a', header: '', value: () => '', render: (r) => (r.status === 'pending' ? <button className="btn-link" onClick={() => void run(() => request('DELETE', `/api/v1/portal/invitations/${s(r.id)}`))}>{t(k('pg.pub.revoke'))}</button> : null) }]} /></>}
      {tab === 'accounts' && <DataTable rows={accs.data ?? []} rowKey={(r) => `${s(r.kind)}${s(r.user_id)}`} exportName="portal-accounts" columns={[{ id: 'k', header: t(k('grc.type')), value: (r) => s(r.kind) }, { id: 'p', header: t(k('pa.party')), value: (r) => s(r.party) }, { id: 'n', header: t(k('apic.name')), value: (r) => s(r.full_name) }, { id: 'e', header: 'Email', value: (r) => s(r.email) }, { id: 'a', header: '', value: () => '', render: (r) => <button className="btn-link" onClick={() => { if (window.confirm(t(k('pa.deactivate.confirm')))) void run(() => request('DELETE', `/api/v1/portal/accounts/${s(r.user_id)}`)); }}>{t(k('pa.deactivate'))}</button> }]} />}
      {open && <Conversation staff thread={open} onClose={() => setOpen(null)} onSend={async (body, close) => { const r = await run(() => request<Thread>('POST', `/api/v1/portal/inbox/${s(open.id)}/reply`, { body, close })); if (r) setOpen(r); }} />}
      {inv && <Modal title={t(k('pa.invite'))} onClose={() => setInv(null)}><SelectField label={t(k('grc.type'))} value={inv.kind ?? 'customer'} onChange={(v) => setInv({ ...inv, kind: v, partyId: '' })} options={[{ value: 'customer', label: t(k('ph.kind.customer')) }, { value: 'supplier', label: t(k('ph.kind.supplier')) }]} />
        <SelectField label={t(k('pa.party'))} value={inv.partyId ?? ''} onChange={(v) => setInv({ ...inv, partyId: v })} options={[{ value: '', label: '—' }, ...eligible.map((p) => ({ value: s(p.id), label: s(p.legal_name) }))]} /><TextField label={t(k('apic.name'))} value={inv.fullName ?? ''} onChange={(v) => setInv({ ...inv, fullName: v })} /><TextField label="Email" value={inv.email ?? ''} onChange={(v) => setInv({ ...inv, email: v })} />
        <button className="btn btn-primary" onClick={async () => { const r = await run(() => request<{ inviteUrl: string }>('POST', '/api/v1/portal/invitations', inv)); if (r) { setInv(null); setLink(r.inviteUrl); } }}>{t(k('pa.send'))}</button></Modal>}
      {link && <Modal title={t(k('pa.invite'))} onClose={() => setLink(null)}><p>{t(k('pa.sent'))}</p><p><code style={{ wordBreak: 'break-all' }}>{link}</code></p></Modal>}
    </div>
  );
}

/** Public page opened from the invitation email: sets the password and creates the account. */
export function InvitePage({ token }: { token: string }) {
  const { t } = useI18n(); const [pw, setPw] = useState(''); const [done, setDone] = useState(false); const [err, setErr] = useState<string | null>(null);
  const info = useQuery({ queryKey: ['invite', token], retry: false, queryFn: () => request<{ company: string; party: string; kind: string; email: string; fullName: string }>('GET', `/api/v1/portal/invitations/public/${token}`) });
  return (
    <div className="page" style={{ maxWidth: 420, margin: '60px auto' }}>
      <h1>{t(k('ph.invite.title'))}</h1>
      {info.isError && <div className="alert alert-error">{t(k('ph.invite.invalid'))}</div>}
      {info.data && !done && <><p>{info.data.company} · {info.data.party}</p><p className="muted">{info.data.fullName} · {info.data.email}</p>{err && <div className="alert alert-error">{err}</div>}
        <TextField label={t(k('ph.invite.password'))} type="password" value={pw} onChange={setPw} /><button className="btn btn-primary" onClick={async () => { setErr(null); try { await request('POST', `/api/v1/portal/invitations/public/${token}/accept`, { password: pw }); setDone(true); } catch (e) { setErr((e as Error).message); } }}>{t(k('ph.invite.accept'))}</button></>}
      {done && <><p>{t(k('ph.invite.done'))}</p><a className="btn btn-primary" href="#/" onClick={() => setTimeout(() => location.reload(), 0)}>{t(k('ph.invite.login'))}</a></>}
    </div>
  );
}
