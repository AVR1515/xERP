import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';

interface Account { id: string; code: string; name: string; type: string; normal_balance: string; is_postable: boolean; status?: string }
interface Journal { id: string; number: string | null; status: string; entry_date: string; description: string; currency: string; total_debit: string; source: string; kind: string }
interface Period { id: string; name: string; start_date: string; end_date: string; status: string; is_adjustment: boolean }
interface Year { id: string; code: string; status: string; periods: Period[] }
interface Node { code: string; name: string; amount: string; children: Node[] }
interface Section { nodes: Node[]; total: string }
interface TbRow { code: string; name: string; opening: string; debit: string; credit: string; closing: string }

const money = (v: string | number) => Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (v: string) => v.slice(0, 10);
const today = new Date();
const yStart = `${today.getFullYear()}-01-01`;

export function Accounting() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'chart' | 'journals' | 'periods' | 'reports'>('reports');
  const tabs = [['reports', 'gl.tab.reports'], ['chart', 'gl.tab.chart'], ['journals', 'gl.tab.journals'], ['periods', 'gl.tab.periods']] as const;
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.finance')}</div><h1>{t('nav.gl')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, k]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(k)}</button>)}</div>
      {tab === 'chart' && <Chart />}{tab === 'journals' && <Journals />}{tab === 'periods' && <Periods />}{tab === 'reports' && <Reports />}
    </>
  );
}

function Chart() {
  const { t } = useI18n();
  const { companyId } = useSession();
  const q = useQuery({ queryKey: ['gl-accounts', companyId], enabled: !!companyId, queryFn: () => request<Account[]>('GET', '/api/v1/gl/accounts') });
  const cols: Column<Account>[] = [
    { id: 'code', header: t('org.col.code'), value: (r) => r.code },
    { id: 'name', header: t('org.col.name'), value: (r) => r.name },
    { id: 'type', header: t('gl.col.type'), value: (r) => t(`gl.type.${r.type}` as never) },
    { id: 'nb', header: t('gl.col.normal'), value: (r) => t(`gl.side.${r.normal_balance}` as never) },
    { id: 'post', header: t('gl.col.postable'), value: (r) => (r.is_postable ? t('common.yes') : t('common.no')) },
  ];
  return <section className="panel"><div className="panel-head"><h2>{t('gl.tab.chart')}</h2></div><DataTable rows={q.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="chart-of-accounts" pageSize={50} /></section>;
}

function Journals() {
  const { t } = useI18n();
  const { companyId } = useSession();
  const q = useQuery({ queryKey: ['gl-journals', companyId], enabled: !!companyId, queryFn: () => request<Journal[]>('GET', '/api/v1/gl/journals') });
  const cols: Column<Journal>[] = [
    { id: 'number', header: t('gl.col.number'), value: (r) => r.number ?? '—' },
    { id: 'date', header: t('gl.col.date'), value: (r) => day(r.entry_date) },
    { id: 'desc', header: t('gl.col.description'), value: (r) => r.description },
    { id: 'kind', header: t('gl.col.kind'), value: (r) => r.kind },
    { id: 'status', header: t('users.col.status'), value: (r) => r.status, render: (r) => <span className={`badge${r.status === 'posted' ? ' badge-active' : ''}`}>{r.status}</span> },
    { id: 'amount', header: t('gl.col.amount'), value: (r) => Number(r.total_debit), format: (r) => money(r.total_debit), align: 'right' },
  ];
  return <section className="panel"><div className="panel-head"><h2>{t('gl.tab.journals')}</h2></div><DataTable rows={q.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="journals" /></section>;
}

function Periods() {
  const { companyId } = useSession();
  const q = useQuery({ queryKey: ['gl-years', companyId], enabled: !!companyId, queryFn: () => request<Year[]>('GET', '/api/v1/gl/fiscal-years') });
  return (
    <>
      {(q.data ?? []).map((y) => (
        <section className="panel" key={y.id} style={{ marginBottom: 16 }}>
          <div className="panel-head"><h2>{y.code}</h2><span className={`badge${y.status === 'open' ? ' badge-active' : ''}`}>{y.status}</span></div>
          <div className="period-grid">
            {y.periods.map((p) => <div key={p.id} className={`period-cell period-${p.status}`}><strong>{p.name}</strong><span>{day(p.start_date)} → {day(p.end_date)}</span><span className="badge">{p.status}</span></div>)}
          </div>
        </section>
      ))}
    </>
  );
}

type Report = 'tb' | 'is' | 'bs';
function Reports() {
  const { t } = useI18n();
  const { companyId } = useSession();
  const [kind, setKind] = useState<Report>('is');
  const [from, setFrom] = useState(yStart), [to, setTo] = useState(day(today.toISOString()));
  const path = kind === 'tb' ? `trial-balance?from=${from}&to=${to}` : kind === 'is' ? `income-statement?from=${from}&to=${to}` : `balance-sheet?asOf=${to}`;
  const q = useQuery({ queryKey: ['gl-report', companyId, path], enabled: !!companyId && /^\d{4}-\d{2}-\d{2}$/.test(from + '') && /^\d{4}-\d{2}-\d{2}$/.test(to), retry: false, queryFn: () => request<Record<string, never>>('GET', `/api/v1/gl/reports/${path}`) });
  const d = q.data as unknown as Record<string, unknown> | undefined;
  return (
    <section className="panel">
      <div className="panel-head"><h2>{t('gl.tab.reports')}</h2></div>
      <div className="data-toolbar">
        <SelectField label={t('gl.report')} value={kind} onChange={(v) => setKind(v as Report)} options={[{ value: 'is', label: t('gl.report.is') }, { value: 'bs', label: t('gl.report.bs') }, { value: 'tb', label: t('gl.report.tb') }]} />
        {kind !== 'bs' && <TextField label={t('gl.from')} value={from} type="date" onChange={setFrom} />}
        <TextField label={kind === 'bs' ? t('gl.asOf') : t('gl.to')} value={to} type="date" onChange={setTo} />
      </div>
      {q.error && <p className="field-error" role="alert" style={{ padding: '0 16px 12px' }}>{(q.error as Error).message}</p>}
      {d && kind === 'tb' && <TrialBalance rows={d.rows as TbRow[]} balanced={d.balanced as boolean} totals={d.totals as Record<string, string>} />}
      {d && kind === 'is' && <Statement title={t('gl.report.is')} parts={[[t('gl.revenue'), d.revenue as Section], [t('gl.expenses'), d.expenses as Section]]} footer={[[t('gl.netIncome'), d.netIncome as string]]} />}
      {d && kind === 'bs' && <Statement title={t('gl.report.bs')} parts={[[t('gl.assets'), d.assets as Section], [t('gl.liabilities'), d.liabilities as Section], [t('gl.equity'), d.equity as Section]]}
        footer={[[t('gl.unclosed'), (d.equity as { unclosedEarnings: string }).unclosedEarnings], [t('gl.totalLE'), d.totalLiabilitiesAndEquity as string]]} balanced={d.balanced as boolean} />}
    </section>
  );
}

function Rows({ nodes, depth = 0 }: { nodes: Node[]; depth?: number }) {
  return <>{nodes.map((n) => (
    <>
      <tr key={n.code} className={n.children.length ? 'row-group' : ''}><td style={{ paddingLeft: 16 + depth * 20 }}>{n.code} · {n.name}</td><td className="num">{money(n.amount)}</td></tr>
      {n.children.length > 0 && <Rows key={`${n.code}-c`} nodes={n.children} depth={depth + 1} />}
    </>
  ))}</>;
}

function Statement({ parts, footer, balanced, title }: { title: string; parts: [string, Section][]; footer: [string, string][]; balanced?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="statement" aria-label={title}>
      <table className="table"><tbody>
        {parts.map(([label, s]) => (
          <>
            <tr key={label} className="row-head"><th>{label}</th><th className="num">{money(s.total)}</th></tr>
            <Rows nodes={s.nodes} />
          </>
        ))}
        {footer.map(([label, v]) => <tr key={label} className="row-total"><th>{label}</th><th className="num">{money(v)}</th></tr>)}
      </tbody></table>
      {balanced !== undefined && <p className="muted" style={{ padding: '8px 16px' }}>{balanced ? t('gl.balanced') : t('gl.unbalanced')}</p>}
    </div>
  );
}

function TrialBalance({ rows, balanced, totals }: { rows: TbRow[]; balanced: boolean; totals: Record<string, string> }) {
  const { t } = useI18n();
  const cols: Column<TbRow>[] = [
    { id: 'code', header: t('org.col.code'), value: (r) => r.code }, { id: 'name', header: t('org.col.name'), value: (r) => r.name },
    ...(['opening', 'debit', 'credit', 'closing'] as const).map((k) => ({ id: k, header: t(`gl.col.${k}` as never), value: (r: TbRow) => Number(r[k]), format: (r: TbRow) => money(r[k]), align: 'right' as const })),
  ];
  return (
    <>
      <DataTable rows={rows} columns={cols} rowKey={(r) => r.code} exportName="trial-balance" pageSize={50} />
      <p className="muted" style={{ padding: '8px 16px' }}>{t('gl.totals', { debit: money(totals.debit ?? 0), credit: money(totals.credit ?? 0) })} · {balanced ? t('gl.balanced') : t('gl.unbalanced')}</p>
    </>
  );
}
