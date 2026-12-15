import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { CheckField, FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';

interface Party { id: string; code: string; legal_name: string; trade_name: string | null; person_type: string; is_customer: boolean; is_supplier: boolean; is_employee: boolean; is_other: boolean; tax_id_masked: string | null; email: string | null; phone: string | null; status: string }
interface Detail extends Party { contacts: { id: string; name: string; role: string | null; email: string | null; is_primary: boolean }[]; addresses: { id: string; type: string; line1: string; city: string; state: string | null; postal_code: string | null; is_primary: boolean }[]; bankAccounts: { id: string; bank_name: string; account_last4: string }[] }

export function Parties() {
  const { t } = useI18n();
  const { companyId, me } = useSession();
  const qc = useQueryClient();
  const [kind, setKind] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useQuery({ queryKey: ['parties', companyId, kind], enabled: !!companyId, queryFn: () => request<Party[]>('GET', `/api/v1/parties${kind ? `?kind=${kind}` : ''}`) });
  const canManage = me?.permissions.includes('md.parties.manage');
  const roles = (p: Party) => [p.is_customer && t('parties.customer'), p.is_supplier && t('parties.supplier'), p.is_employee && t('parties.employee'), p.is_other && t('parties.other')].filter(Boolean).join(', ');
  const cols: Column<Party>[] = [
    { id: 'code', header: t('org.col.code'), value: (p) => p.code },
    { id: 'name', header: t('org.col.name'), value: (p) => p.legal_name },
    { id: 'roles', header: t('parties.roles'), value: roles },
    { id: 'tax', header: t('org.col.taxId'), value: (p) => p.tax_id_masked },
    { id: 'email', header: t('users.col.email'), value: (p) => p.email },
    { id: 'status', header: t('users.col.status'), value: (p) => p.status, format: (p) => t(p.status === 'active' ? 'common.status.active' : 'common.status.inactive') },
  ];
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.masterdata')}</div><h1>{t('parties.title')}</h1></div>
        {canManage && <button className="btn btn-primary" onClick={() => { setCreating(true); setSel(null); }}>{t('parties.new')}</button>}</div>
      <div className="tabs">
        {['', 'customer', 'supplier', 'employee', 'other'].map((k) => <button key={k} className={`tab${kind === k ? ' active' : ''}`} onClick={() => setKind(k)}>{k ? t(`parties.${k}` as 'parties.customer') : t('parties.all')}</button>)}
      </div>
      <div className={sel || creating ? 'split' : ''}>
        <section className="panel"><DataTable rows={list.data ?? []} columns={cols} rowKey={(p) => p.id} exportName="parties" onRowClick={(p) => { setSel(p.id); setCreating(false); }} /></section>
        {creating && <CreateParty onDone={() => { setCreating(false); void qc.invalidateQueries({ queryKey: ['parties'] }); }} onCancel={() => setCreating(false)} />}
        {sel && <PartyDetail id={sel} onClose={() => setSel(null)} />}
      </div>
    </>
  );
}

function CreateParty({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ code: '', legalName: '', email: '', taxIdType: '', taxId: '', isCustomer: true, isSupplier: false, isEmployee: false, isOther: false });
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    try {
      await request('POST', '/api/v1/parties', { code: f.code, legalName: f.legalName, email: f.email || null, isCustomer: f.isCustomer, isSupplier: f.isSupplier, isEmployee: f.isEmployee, isOther: f.isOther, ...(f.taxId ? { taxIdType: f.taxIdType || 'ein', taxId: f.taxId } : {}) });
      onDone();
    } catch (x) { setErr((x as Error).message); }
  };
  return (
    <form className="panel side" onSubmit={submit}>
      <div className="panel-head"><h2>{t('parties.new')}</h2></div>
      <div className="panel-body">
        <TextField label={t('org.col.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} required autoFocus />
        <TextField label={t('parties.legalName')} value={f.legalName} onChange={(v) => setF({ ...f, legalName: v })} required />
        <TextField label={t('users.col.email')} type="email" value={f.email} onChange={(v) => setF({ ...f, email: v })} />
        <SelectField label={t('parties.taxIdType')} value={f.taxIdType || 'ein'} onChange={(v) => setF({ ...f, taxIdType: v })} options={[{ value: 'ein', label: 'EIN' }, { value: 'ssn', label: 'SSN / ITIN' }, { value: 'other', label: t('parties.other') }]} />
        <TextField label={t('org.col.taxId')} value={f.taxId} onChange={(v) => setF({ ...f, taxId: v })} hint={t('parties.taxHint')} />
        <CheckField label={t('parties.customer')} checked={f.isCustomer} onChange={(v) => setF({ ...f, isCustomer: v })} />
        <CheckField label={t('parties.supplier')} checked={f.isSupplier} onChange={(v) => setF({ ...f, isSupplier: v })} />
        <CheckField label={t('parties.employee')} checked={f.isEmployee} onChange={(v) => setF({ ...f, isEmployee: v })} />
        <CheckField label={t('parties.other')} checked={f.isOther} onChange={(v) => setF({ ...f, isOther: v })} />
        {err && <div className="form-error" role="alert">{err}</div>}
        <FormActions><button className="btn btn-primary">{t('common.create')}</button><button type="button" className="btn" onClick={onCancel}>{t('security.cancel')}</button></FormActions>
      </div>
    </form>
  );
}

function PartyDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['party', id], queryFn: () => request<Detail>('GET', `/api/v1/parties/${id}`) });
  const p = q.data;
  if (!p) return <section className="panel side"><div className="panel-body">…</div></section>;
  return (
    <section className="panel side">
      <div className="panel-head"><h2>{p.legal_name}</h2><button className="btn btn-link" onClick={onClose} aria-label={t('security.cancel')}>✕</button></div>
      <div className="panel-body">
        <div className="muted">{p.code} · {p.tax_id_masked ?? t('common.none')}</div>
        <h3>{t('parties.contacts')}</h3>
        {p.contacts.length ? p.contacts.map((c) => <div key={c.id}>{c.name}{c.is_primary && <span className="tag">{t('parties.primary')}</span>}<div className="muted">{[c.role, c.email].filter(Boolean).join(' · ')}</div></div>) : <div className="muted">{t('common.none')}</div>}
        <h3>{t('parties.addresses')}</h3>
        {p.addresses.length ? p.addresses.map((a) => <div key={a.id}>{a.line1}<div className="muted">{[a.city, a.state, a.postal_code].filter(Boolean).join(', ')} · {a.type}</div></div>) : <div className="muted">{t('common.none')}</div>}
        <h3>{t('parties.bank')}</h3>
        {p.bankAccounts.length ? p.bankAccounts.map((b) => <div key={b.id}>{b.bank_name} <span className="mono">••••{b.account_last4}</span></div>) : <div className="muted">{t('common.none')}</div>}
      </div>
    </section>
  );
}
