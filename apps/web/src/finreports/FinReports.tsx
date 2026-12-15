import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { TextField } from '../shell/forms';
import type { Column } from '../shell/table';

const BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'] as const;
type Aged = { code: string; name: string; currency: string; total: string } & Record<(typeof BUCKETS)[number], string>;
interface TaxRow { jurisdiction: string; taxType: string; name: string; rate: string; taxableSales: string; exemptSales: string; tax: string }
interface TaxReport { rows: TaxRow[]; useTax: { jurisdiction: string; name: string; rate: string; base: string; tax: string }[]; totals: Record<string, string>; currency: string }
interface CashLine { accountId: string; code: string; name: string; amount: string }
interface CashReport { openingCash: string; closingCash: string; netChange: string; reconciles: boolean; sections: { category: string; lines: CashLine[]; total: string }[]; cashAccounts: number }

const money = (v: string | number) => Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const iso = (d: Date) => d.toISOString().slice(0, 10);
const now = new Date();
const monthStart = iso(new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1)));

export function FinReports() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'tax' | 'ar' | 'ap' | 'cash'>('tax');
  const tabs = [['tax', 'fr.tab.tax'], ['ar', 'fr.tab.ar'], ['ap', 'fr.tab.ap'], ['cash', 'fr.tab.cash']] as const;
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.finance')}</div><h1>{t('nav.finreports')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, k]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(k)}</button>)}</div>
      {tab === 'tax' && <SalesTax />}{tab === 'ar' && <Aging kind="ar" />}{tab === 'ap' && <Aging kind="ap" />}{tab === 'cash' && <CashFlow />}
    </>
  );
}

function useReport<T>(key: string, path: string, enabled = true) {
  const { companyId } = useSession();
  return useQuery({ queryKey: ['fr', key, companyId, path], enabled: !!companyId && enabled, retry: false, queryFn: () => request<T>('GET', `/api/v1/reports/${path}`) });
}
function Range({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void }) {
  const { t } = useI18n();
  return <div className="data-toolbar"><TextField label={t('gl.from')} type="date" value={from} onChange={setFrom} /><TextField label={t('gl.to')} type="date" value={to} onChange={setTo} /></div>;
}
const Err = ({ e }: { e: unknown }) => (e ? <p className="field-error" role="alert" style={{ padding: '0 16px 12px' }}>{(e as Error).message}</p> : null);

function SalesTax() {
  const { t } = useI18n();
  const [from, setFrom] = useState(monthStart), [to, setTo] = useState(iso(now));
  const q = useReport<TaxReport>('tax', `sales-tax?from=${from}&to=${to}`);
  const d = q.data;
  const cols: Column<TaxRow>[] = [
    { id: 'j', header: t('fr.jurisdiction'), value: (r) => r.jurisdiction },
    { id: 'ty', header: t('fr.taxType'), value: (r) => r.taxType === 'ivu' ? 'IVU' : t('fr.salesTax') },
    { id: 'rate', header: t('fr.rate'), value: (r) => Number(r.rate), format: (r) => `${(Number(r.rate) * 100).toFixed(3).replace(/\.?0+$/, '')}%`, align: 'right' },
    { id: 'tx', header: t('fr.taxable'), value: (r) => Number(r.taxableSales), format: (r) => money(r.taxableSales), align: 'right' },
    { id: 'ex', header: t('fr.exempt'), value: (r) => Number(r.exemptSales), format: (r) => money(r.exemptSales), align: 'right' },
    { id: 'tax', header: t('fr.taxCollected'), value: (r) => Number(r.tax), format: (r) => money(r.tax), align: 'right' },
  ];
  return (
    <section className="panel">
      <div className="panel-head"><h2>{t('fr.tab.tax')}</h2></div>
      <Range from={from} to={to} setFrom={setFrom} setTo={setTo} /><Err e={q.error} />
      {d && (
        <>
          <div className="cards fr-cards">
            <div className="card"><div className="card-label">{t('fr.grossSales')}</div><div className="card-value">{money(d.totals.grossSales!)}</div></div>
            <div className="card"><div className="card-label">{t('fr.salesTaxCollected')}</div><div className="card-value">{money(d.totals.salesTaxCollected!)}</div></div>
            <div className="card"><div className="card-label">{t('fr.ivuCollected')}</div><div className="card-value">{money(d.totals.ivuCollected!)}</div></div>
            <div className="card"><div className="card-label">{t('fr.useTaxDue')}</div><div className="card-value">{money(d.totals.useTaxDue!)}</div></div>
          </div>
          <DataTable rows={d.rows} columns={cols} rowKey={(r) => `${r.jurisdiction}${r.rate}`} exportName="sales-tax" pageSize={50} empty={t('fr.empty')} />
          <p className="muted" style={{ padding: '8px 16px' }}>{t('fr.taxSummary', { taxable: money(d.totals.taxableSales!), exempt: money(d.totals.exemptSales!), other: money(d.totals.nonTaxableSales!) })}</p>
        </>
      )}
    </section>
  );
}

function Aging({ kind }: { kind: 'ar' | 'ap' }) {
  const { t } = useI18n();
  const [asOf, setAsOf] = useState(iso(now));
  const q = useReport<{ customers?: Aged[]; suppliers?: Aged[]; totals: (Record<string, string> & { currency: string })[] }>(kind, `${kind}-aging?asOf=${asOf}`);
  const rows = (kind === 'ar' ? q.data?.customers : q.data?.suppliers) ?? [];
  const cols: Column<Aged>[] = [
    { id: 'code', header: t('org.col.code'), value: (r) => r.code }, { id: 'name', header: t('org.col.name'), value: (r) => r.name }, { id: 'cur', header: t('fr.currency'), value: (r) => r.currency },
    ...BUCKETS.map((b) => ({ id: b, header: t(`fr.bucket.${b}` as never), value: (r: Aged) => Number(r[b]), format: (r: Aged) => money(r[b]), align: 'right' as const })),
    { id: 'total', header: t('fr.total'), value: (r) => Number(r.total), format: (r) => money(r.total), align: 'right' },
  ];
  const tot = q.data?.totals ?? [];
  return (
    <section className="panel">
      <div className="panel-head"><h2>{t(kind === 'ar' ? 'fr.tab.ar' : 'fr.tab.ap')}</h2></div>
      <div className="data-toolbar"><TextField label={t('gl.asOf')} type="date" value={asOf} onChange={setAsOf} /></div><Err e={q.error} />
      {tot.length > 0 && <div className="cards aging-cards">{BUCKETS.map((b) => <div className="card" key={b}><div className="card-label">{t(`fr.bucket.${b}` as never)}</div><div className="card-value">{money(tot[0]![b]!)}</div></div>)}</div>}
      <DataTable rows={rows} columns={cols} rowKey={(r) => r.code + r.currency} exportName={`${kind}-aging`} pageSize={50} empty={t('fr.empty')} />
    </section>
  );
}

function CashFlow() {
  const { t } = useI18n();
  const [from, setFrom] = useState(`${now.getFullYear()}-01-01`), [to, setTo] = useState(iso(now));
  const q = useReport<CashReport>('cash', `cash-flow?from=${from}&to=${to}`);
  const d = q.data;
  return (
    <section className="panel">
      <div className="panel-head"><h2>{t('fr.tab.cash')}</h2></div>
      <Range from={from} to={to} setFrom={setFrom} setTo={setTo} /><Err e={q.error} />
      {d && (
        <div className="statement"><table className="table"><tbody>
          <tr className="row-head"><th>{t('fr.openingCash')}</th><th className="num">{money(d.openingCash)}</th></tr>
          {d.sections.map((s) => (
            <>
              <tr key={s.category} className="row-head"><th>{t(`fr.cash.${s.category}` as never)}</th><th className="num">{money(s.total)}</th></tr>
              {s.lines.map((l) => <tr key={l.accountId}><td style={{ paddingLeft: 28 }}>{l.code} · {l.name}</td><td className="num">{money(l.amount)}</td></tr>)}
            </>
          ))}
          <tr className="row-total"><th>{t('fr.netChange')}</th><th className="num">{money(d.netChange)}</th></tr>
          <tr className="row-total"><th>{t('fr.closingCash')}</th><th className="num">{money(d.closingCash)}</th></tr>
        </tbody></table>
        <p className="muted" style={{ padding: '8px 16px' }}>{d.reconciles ? t('fr.reconciles') : t('fr.notReconciles')} · {t('fr.cashNote')}</p></div>
      )}
    </section>
  );
}
