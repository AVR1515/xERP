import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { request, setLocale, useSession, type Company } from './api/session';
import { LOCALES, useI18n } from './i18n';
import { DataTable } from './shell/DataTable';

function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>;
}

export function Organization() {
  const { companyId } = useSession();
  const { t } = useI18n();
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => request<Company[]>('GET', '/api/v1/org/companies') });
  const enabled = !!companyId;
  const legal = useQuery({ queryKey: ['legal', companyId], enabled, queryFn: () => request<{ id: string; legal_name: string; tax_id: string | null; state: string | null }[]>('GET', '/api/v1/org/legal-entities') });
  const branches = useQuery({ queryKey: ['branches', companyId], enabled, queryFn: () => request<{ id: string; code: string; name: string; status: string }[]>('GET', '/api/v1/org/branches') });
  const depts = useQuery({ queryKey: ['depts', companyId], enabled, queryFn: () => request<{ id: string; code: string; name: string; parent_id: string | null }[]>('GET', '/api/v1/org/departments') });
  const active = companies.data?.find((c) => c.id === companyId);
  const qc = useQueryClient();
  const { me } = useSession();
  const [nc, setNc] = useState({ code: '', name: '' });
  const [ncErr, setNcErr] = useState<string | null>(null);
  const createCompany = async (e: FormEvent) => {
    e.preventDefault(); setNcErr(null);
    try { await request('POST', '/api/v1/org/companies', nc); setNc({ code: '', name: '' }); await qc.invalidateQueries({ queryKey: ['companies'] }); } catch (x) { setNcErr((x as Error).message); }
  };
  const status = (s: string) => t(s === 'active' ? 'common.status.active' : 'common.status.inactive');

  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.administration')}</div><h1>{t('org.title')}</h1></div></div>

      <section className="panel">
        <div className="panel-head"><h2>{t('org.companies')}</h2><span className="muted">{t('common.accessible', { count: companies.data?.length ?? 0 })}</span></div>
        <table className="table">
          <thead><tr><th>{t('org.col.code')}</th><th>{t('org.col.name')}</th><th>{t('org.col.currency')}</th><th>{t('org.col.timezone')}</th><th>{t('org.col.status')}</th></tr></thead>
          <tbody>
            {companies.data?.map((c) => (
              <tr key={c.id} className={c.id === companyId ? 'row-active' : ''}>
                <td className="mono">{c.code}</td><td>{c.name}{c.id === companyId && <span className="tag">{t('common.active')}</span>}</td>
                <td>{c.base_currency}</td><td>{c.timezone}</td>
                <td><span className={`badge${c.status === 'active' ? ' badge-active' : ''}`}>{status(c.status)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        {me?.permissions.includes('org.companies.create') && (
          <form className="panel-body row" onSubmit={createCompany}>
            <input placeholder={t('org.col.code')} aria-label={t('org.col.code')} value={nc.code} onChange={(e) => setNc({ ...nc, code: e.target.value })} required />
            <input placeholder={t('org.col.name')} aria-label={t('org.col.name')} value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} required />
            <button className="btn">{t('org.newCompany')}</button>
            {ncErr && <span className="field-error" role="alert">{ncErr}</span>}
          </form>
        )}
      </section>

      <div className="grid-2">
        <section className="panel">
          <div className="panel-head"><h2>{t('org.legalEntities')}</h2><span className="muted">{active?.name}</span></div>
          <table className="table">
            <thead><tr><th>{t('org.col.legalName')}</th><th>{t('org.col.taxId')}</th><th>{t('org.col.state')}</th></tr></thead>
            <tbody>{legal.data?.map((l) => <tr key={l.id}><td>{l.legal_name}</td><td className="mono">{l.tax_id ?? t('common.none')}</td><td>{l.state ?? t('common.none')}</td></tr>)}</tbody>
          </table>
          {legal.data?.length === 0 && <Empty text={t('org.empty.legal')} />}
        </section>
        <section className="panel">
          <div className="panel-head"><h2>{t('org.branches')}</h2><span className="muted">{active?.name}</span></div>
          <table className="table">
            <thead><tr><th>{t('org.col.code')}</th><th>{t('org.col.name')}</th><th>{t('org.col.status')}</th></tr></thead>
            <tbody>{branches.data?.map((b) => <tr key={b.id}><td className="mono">{b.code}</td><td>{b.name}</td><td><span className="badge">{status(b.status)}</span></td></tr>)}</tbody>
          </table>
          {branches.data?.length === 0 && <Empty text={t('org.empty.branches')} />}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head"><h2>{t('org.departments')}</h2><span className="muted">{active?.name}</span></div>
        <table className="table">
          <thead><tr><th>{t('org.col.code')}</th><th>{t('org.col.name')}</th><th>{t('org.col.parent')}</th></tr></thead>
          <tbody>{depts.data?.map((d) => <tr key={d.id}><td className="mono">{d.code}</td><td>{d.name}</td><td>{depts.data?.find((p) => p.id === d.parent_id)?.name ?? t('common.none')}</td></tr>)}</tbody>
        </table>
        {depts.data?.length === 0 && <Empty text={t('org.empty.departments')} />}
      </section>
    </>
  );
}

interface AuditItem { id: string; occurred_at: string; actor_email: string | null; entity: string; action: string; before: Record<string, unknown> | null; after: Record<string, unknown> | unknown[] | null }

export function AuditLog() {
  const { t, dateTime } = useI18n();
  const q = useQuery({ queryKey: ['audit'], queryFn: () => request<{ items: AuditItem[] }>('GET', '/api/v1/audit?limit=100'), refetchInterval: 15000 });

  function summarize(i: AuditItem): string {
    if (i.action === 'set_roles') return t('audit.assignments', { count: (i.after as unknown[] | null)?.length ?? 0 });
    if (i.action === 'set_permissions') return t('audit.permissions', { count: (i.after as unknown[] | null)?.length ?? 0 });
    const a = (Array.isArray(i.after) ? {} : (i.after ?? {})) as Record<string, unknown>;
    if (i.action === 'update' && i.before && !Array.isArray(i.after) && i.after) {
      const after = i.after;
      const changed = Object.keys(after).filter((k) => !['version', 'updated_at'].includes(k) && JSON.stringify(after[k]) !== JSON.stringify(i.before![k]));
      return changed.length ? t('audit.changed', { fields: changed.join(', ') }) : t('audit.updated');
    }
    return String(a.name ?? a.legal_name ?? a.full_name ?? a.email ?? a.code ?? '');
  }

  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.administration')}</div><h1>{t('audit.title')}</h1></div></div>
      <section className="panel">
        <div className="panel-head"><h2>{t('audit.recent')}</h2><span className="muted">{t('audit.note')}</span></div>
        <DataTable rows={q.data?.items ?? []} rowKey={(i) => i.id} exportName="audit-log" pageSize={50}
          columns={[
            { id: 'when', header: t('audit.col.when'), value: (i) => i.occurred_at, format: (i) => dateTime(i.occurred_at) },
            { id: 'user', header: t('audit.col.user'), value: (i) => i.actor_email, format: (i) => i.actor_email ?? t('audit.system') },
            { id: 'action', header: t('audit.col.action'), value: (i) => i.action, format: (i) => i.action.replace('_', ' ') },
            { id: 'record', header: t('audit.col.record'), value: (i) => i.entity, format: (i) => i.entity.replace('_', ' ') },
            { id: 'detail', header: t('audit.col.detail'), value: (i) => summarize(i) },
          ]} />
        {q.isError && <Empty text={t('audit.denied')} />}
      </section>
    </>
  );
}

interface Currency { code: string; name: string; symbol: string; decimals: number }
interface Rate { id: string; from_currency: string; to_currency: string; rate_date: string; rate: string; source: string }
interface Calendar { current: { fiscalYear: number; period: number }; year: { fiscalYear: number; start: string; end: string; periods: { period: number; start: string; end: string }[] } }

export function Localization() {
  const { t, locale, date, number } = useI18n();
  const { companyId } = useSession();
  const enabled = !!companyId;
  const currencies = useQuery({ queryKey: ['currencies'], queryFn: () => request<Currency[]>('GET', '/api/v1/locale/currencies') });
  const rates = useQuery({ queryKey: ['rates', companyId], enabled, queryFn: () => request<Rate[]>('GET', '/api/v1/locale/rates') });
  const cal = useQuery({ queryKey: ['calendar', companyId], enabled, queryFn: () => request<Calendar>('GET', '/api/v1/locale/fiscal-calendar') });

  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.administration')}</div><h1>{t('locale.title')}</h1></div></div>

      <section className="panel">
        <div className="panel-head"><h2>{t('locale.preferences')}</h2><span className="muted">{t('locale.languageNote')}</span></div>
        <div className="panel-body">
          <label className="field inline">
            <span>{t('locale.language')}</span>
            <select value={locale} onChange={(e) => void setLocale(e.target.value)}>
              {LOCALES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
          </label>
        </div>
      </section>

      <div className="grid-2">
        <section className="panel">
          <div className="panel-head"><h2>{t('locale.rates')}</h2><span className="muted">{t('locale.ratesNote')}</span></div>
          <table className="table">
            <thead><tr><th>{t('locale.col.date')}</th><th>{t('locale.col.pair')}</th><th className="num">{t('locale.col.rate')}</th><th>{t('locale.col.source')}</th></tr></thead>
            <tbody>{rates.data?.map((r) => <tr key={r.id}><td className="mono">{date(r.rate_date)}</td><td>{r.from_currency} → {r.to_currency}</td><td className="num mono">{number(r.rate, 6)}</td><td className="muted">{r.source}</td></tr>)}</tbody>
          </table>
          {rates.data?.length === 0 && <Empty text={t('locale.empty.rates')} />}
        </section>
        <section className="panel">
          <div className="panel-head"><h2>{t('locale.currencies')}</h2></div>
          <table className="table">
            <thead><tr><th>{t('org.col.code')}</th><th>{t('org.col.name')}</th><th>{t('locale.col.symbol')}</th><th className="num">{t('locale.col.decimals')}</th></tr></thead>
            <tbody>{currencies.data?.map((c) => <tr key={c.code}><td className="mono">{c.code}</td><td>{c.name}</td><td>{c.symbol}</td><td className="num">{c.decimals}</td></tr>)}</tbody>
          </table>
        </section>
      </div>

      {cal.data && (
        <section className="panel">
          <div className="panel-head"><h2>{t('locale.fiscal')}</h2><span className="muted">{t('locale.fiscalNote', { year: cal.data.year.fiscalYear, start: date(cal.data.year.start), end: date(cal.data.year.end) })}</span></div>
          <table className="table">
            <thead><tr><th>{t('locale.col.period')}</th><th>{t('locale.col.from')}</th><th>{t('locale.col.to')}</th><th /></tr></thead>
            <tbody>
              {cal.data.year.periods.map((p) => (
                <tr key={p.period} className={cal.data!.current.fiscalYear === cal.data!.year.fiscalYear && cal.data!.current.period === p.period ? 'row-active' : ''}>
                  <td className="mono">P{String(p.period).padStart(2, '0')}</td><td>{date(p.start)}</td><td>{date(p.end)}</td>
                  <td>{cal.data!.current.fiscalYear === cal.data!.year.fiscalYear && cal.data!.current.period === p.period && <span className="tag">{t('locale.currentPeriod')}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
