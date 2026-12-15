import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { request } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { CheckField, FormActions, TextField } from '../shell/forms';
import type { Column } from '../shell/table';

interface UserRow { id: string; email: string; full_name: string; status: 'active' | 'disabled'; must_change_password: boolean; created_at: string; version: number }
interface Assignment { id: string; code: string; name: string; companyId: string | null }
interface UserDetail extends UserRow { roles: Assignment[] }
interface Role { id: string; code: string; name: string; description: string | null; is_system: boolean; permissions: string[] }
interface Perm { code: string; description: string }

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function Users() {
  const { t, dateTime } = useI18n();
  const qc = useQueryClient();
  const [tab, setTab] = useState<'users' | 'roles'>('users');
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const users = useQuery({ queryKey: ['iam-users'], queryFn: () => request<UserRow[]>('GET', '/api/v1/iam/users') });
  const roles = useQuery({ queryKey: ['iam-roles'], queryFn: () => request<Role[]>('GET', '/api/v1/iam/roles') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['iam-users'] });

  const cols: Column<UserRow>[] = [
    { id: 'name', header: t('users.col.name'), value: (u) => u.full_name },
    { id: 'email', header: t('users.col.email'), value: (u) => u.email },
    { id: 'status', header: t('users.col.status'), value: (u) => u.status, format: (u) => t(u.status === 'active' ? 'common.status.active' : 'users.status.disabled') },
    { id: 'created', header: t('users.col.created'), value: (u) => u.created_at, format: (u) => dateTime(u.created_at) },
  ];

  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.administration')}</div><h1>{t('users.title')}</h1></div>
        {tab === 'users' && <button className="btn btn-primary" onClick={() => { setCreating(true); setSelected(null); }}>{t('users.new')}</button>}
      </div>
      <div className="tabs" role="tablist">
        {(['users', 'roles'] as const).map((x) => <button key={x} role="tab" aria-selected={tab === x} className={`tab${tab === x ? ' active' : ''}`} onClick={() => setTab(x)}>{t(`users.tab.${x}`)}</button>)}
      </div>

      {tab === 'users' && (
        <div className={selected || creating ? 'split' : ''}>
          <section className="panel">
            <DataTable rows={users.data ?? []} columns={cols} rowKey={(u) => u.id} exportName="users" onRowClick={(u) => { setSelected(u.id); setCreating(false); }} />
          </section>
          {creating && <CreateUser onDone={() => { setCreating(false); void refresh(); }} onCancel={() => setCreating(false)} />}
          {selected && <UserPanel id={selected} roles={roles.data ?? []} onClose={() => setSelected(null)} onChanged={() => void refresh()} />}
        </div>
      )}
      {tab === 'roles' && <Roles roles={roles.data ?? []} onChanged={() => void qc.invalidateQueries({ queryKey: ['iam-roles'] })} />}
    </>
  );
}

function CreateUser({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ email: '', fullName: '', password: '' });
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    try { await request('POST', '/api/v1/iam/users', f); onDone(); } catch (x) { setErr(errText(x)); }
  };
  return (
    <form className="panel side" onSubmit={submit}>
      <div className="panel-head"><h2>{t('users.new')}</h2></div>
      <div className="panel-body">
        <TextField label={t('users.col.name')} value={f.fullName} onChange={(v) => setF({ ...f, fullName: v })} required autoFocus />
        <TextField label={t('users.col.email')} type="email" value={f.email} onChange={(v) => setF({ ...f, email: v })} required />
        <TextField label={t('users.tempPassword')} type="password" value={f.password} onChange={(v) => setF({ ...f, password: v })} hint={t('users.passwordHint')} required />
        {err && <div className="form-error" role="alert">{err}</div>}
        <FormActions><button className="btn btn-primary">{t('common.create')}</button><button type="button" className="btn" onClick={onCancel}>{t('security.cancel')}</button></FormActions>
      </div>
    </form>
  );
}

function UserPanel({ id, roles, onClose, onChanged }: { id: string; roles: Role[]; onClose: () => void; onChanged: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['iam-user', id], queryFn: () => request<UserDetail>('GET', `/api/v1/iam/users/${id}`) });
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const u = q.data;
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ ok: true, text: ok }); await qc.invalidateQueries({ queryKey: ['iam-user', id] }); onChanged(); } catch (x) { setMsg({ ok: false, text: errText(x) }); }
  };
  if (!u) return <section className="panel side"><div className="panel-body">…</div></section>;

  const assignments = u.roles.map((r) => ({ roleId: r.id, companyId: r.companyId }));
  const holds = (roleId: string) => u.roles.some((r) => r.id === roleId && r.companyId === null);
  const toggleRole = (roleId: string, on: boolean) => act(
    () => request('PUT', `/api/v1/iam/users/${id}/roles`, { assignments: on ? [...assignments, { roleId, companyId: null }] : assignments.filter((a) => !(a.roleId === roleId && a.companyId === null)) }),
    t('users.saved'));

  return (
    <section className="panel side">
      <div className="panel-head"><h2>{u.full_name}</h2><button className="btn btn-link" onClick={onClose} aria-label={t('security.cancel')}>✕</button></div>
      <div className="panel-body">
        <div className="muted">{u.email}</div>
        <div><span className={`badge${u.status === 'active' ? ' badge-active' : ''}`}>{t(u.status === 'active' ? 'common.status.active' : 'users.status.disabled')}</span></div>
        <h3>{t('users.roles')}</h3>
        {roles.map((r) => <CheckField key={r.id} label={`${r.name}${r.is_system ? '' : ''}`} checked={holds(r.id)} onChange={(on) => void toggleRole(r.id, on)} />)}
        {u.roles.some((r) => r.companyId) && <div className="muted">{t('users.companyRolesNote')}</div>}
        <h3>{t('users.actions')}</h3>
        <FormActions>
          <button className="btn" onClick={() => void act(() => request('PATCH', `/api/v1/iam/users/${id}`, { status: u.status === 'active' ? 'disabled' : 'active', version: u.version }), t('users.saved'))}>
            {t(u.status === 'active' ? 'users.disable' : 'users.enable')}
          </button>
          <button className="btn" onClick={() => void act(() => request('POST', `/api/v1/iam/users/${id}/reset-2fa`), t('users.saved'))}>{t('users.reset2fa')}</button>
        </FormActions>
        <TextField label={t('users.newPassword')} type="password" value={pw} onChange={setPw} hint={t('users.passwordHint')} />
        <div><button className="btn" disabled={!pw} onClick={() => void act(async () => { await request('POST', `/api/v1/iam/users/${id}/reset-password`, { password: pw }); setPw(''); }, t('users.passwordReset'))}>{t('users.resetPassword')}</button></div>
        {msg && <div className={msg.ok ? 'form-ok' : 'form-error'} role="status">{msg.text}</div>}
      </div>
    </section>
  );
}

function Roles({ roles, onChanged }: { roles: Role[]; onChanged: () => void }) {
  const { t } = useI18n();
  const perms = useQuery({ queryKey: ['iam-perms'], queryFn: () => request<Perm[]>('GET', '/api/v1/iam/permissions') });
  const [sel, setSel] = useState<string | null>(null);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [nr, setNr] = useState({ code: '', name: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const role = roles.find((r) => r.id === sel);
  const groups = Object.entries((perms.data ?? []).reduce<Record<string, Perm[]>>((acc, p) => { (acc[p.code.split('.')[0]!] ??= []).push(p); return acc; }, {}));

  const pick = (r: Role) => { setSel(r.id); setDraft(new Set(r.permissions)); setMsg(null); };
  const save = async () => {
    try { await request('PUT', `/api/v1/iam/roles/${sel}/permissions`, { permissions: [...draft] }); setMsg({ ok: true, text: t('users.saved') }); onChanged(); } catch (e) { setMsg({ ok: false, text: errText(e) }); }
  };
  const create = async (e: FormEvent) => {
    e.preventDefault();
    try { await request('POST', '/api/v1/iam/roles', nr); setNr({ code: '', name: '' }); onChanged(); } catch (x) { setMsg({ ok: false, text: errText(x) }); }
  };

  return (
    <div className="split">
      <section className="panel">
        <DataTable rows={roles} rowKey={(r) => r.id} exportName="roles" onRowClick={pick}
          columns={[
            { id: 'code', header: t('org.col.code'), value: (r) => r.code },
            { id: 'name', header: t('org.col.name'), value: (r) => r.name },
            { id: 'n', header: t('users.permissions'), value: (r) => r.permissions.length, align: 'right' },
          ]} />
        <form className="panel-body row" onSubmit={create}>
          <input placeholder={t('org.col.code')} aria-label={t('org.col.code')} value={nr.code} onChange={(e) => setNr({ ...nr, code: e.target.value })} required />
          <input placeholder={t('org.col.name')} aria-label={t('org.col.name')} value={nr.name} onChange={(e) => setNr({ ...nr, name: e.target.value })} required />
          <button className="btn">{t('users.newRole')}</button>
        </form>
      </section>
      {role && (
        <section className="panel side">
          <div className="panel-head"><h2>{role.name}</h2></div>
          <div className="panel-body perm-list">
            {role.is_system && <div className="muted">{t('users.systemRole')}</div>}
            {groups.map(([g, list]) => (
              <div key={g}><div className="nav-label">{g}</div>
                {list.map((p) => <CheckField key={p.code} label={`${p.code} — ${p.description}`} checked={draft.has(p.code)} onChange={(on) => setDraft((d) => { const n = new Set(d); if (on) n.add(p.code); else n.delete(p.code); return n; })} />)}
              </div>
            ))}
            {!role.is_system && <div><button className="btn btn-primary" onClick={() => void save()}>{t('users.savePermissions')}</button></div>}
            {msg && <div className={msg.ok ? 'form-ok' : 'form-error'} role="status">{msg.text}</div>}
          </div>
        </section>
      )}
    </div>
  );
}
