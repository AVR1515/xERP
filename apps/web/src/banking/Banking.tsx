import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';

interface Account { id: string; code: string; name: string; bankName: string; last4: string | null; glBalance: string; unmatchedLines: number; unmatchedGl: number; lastStatement: { id: string; status: string; periodEnd: string } | null }
interface Statement { id: string; accountCode: string; format: string; fileName: string | null; periodStart: string | null; periodEnd: string; closingBalance: string | null; status: string; lineCount: number; unmatched: number }
interface Match { journalLineId: string; method: string; journalNumber: string | null; description: string }
interface Line { id: string; date: string; description: string; reference: string | null; amount: string; status: 'unmatched' | 'matched' | 'ignored'; matches: Match[] }
interface Gl { id: string; journalNumber: string | null; date: string; description: string; amount: string }
interface Recon { statementClosing: string; glBalance: string; depositsInTransit: string; outstandingChecks: string; unrecorded: string; adjustedBank: string; adjustedBook: string; difference: string; balanced: boolean; canFinalize: boolean; outstanding: Gl[]; statement: Statement }
interface Rule { id: string; name: string; priority: number; matchText: string | null; direction: string; amountMin: string | null; amountMax: string | null; accountId: string; memo: string | null; active: boolean }
interface GlAccount { id: string; code: string; name: string; type: string; is_postable: boolean }
interface Candidates { suggestions: (Gl & { score: number; reasons: string[] })[] }

const money = (v: string | number) => Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const FORMATS = [{ value: 'ofx', label: 'OFX / QFX' }, { value: 'csv', label: 'CSV' }, { value: 'bai2', label: 'BAI2' }];

export function Banking() {
  const { t } = useI18n();
  const [tab, setTab] = useState<'reconcile' | 'statements' | 'rules'>('reconcile');
  const [statementId, setStatementId] = useState<string | null>(null);
  const tabs = [['reconcile', 'bank.tab.reconcile'], ['statements', 'bank.tab.statements'], ['rules', 'bank.tab.rules']] as const;
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.finance')}</div><h1>{t('nav.bank')}</h1></div></div>
      <div className="tabs">{tabs.map(([id, k]) => <button key={id} className={`tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>{t(k)}</button>)}</div>
      {tab === 'reconcile' && <Reconcile statementId={statementId} setStatementId={setStatementId} />}
      {tab === 'statements' && <Statements onOpen={(id) => { setStatementId(id); setTab('reconcile'); }} />}
      {tab === 'rules' && <Rules />}
    </>
  );
}

function useBankData() {
  const { companyId } = useSession();
  const accounts = useQuery({ queryKey: ['bank-accounts', companyId], enabled: !!companyId, queryFn: () => request<Account[]>('GET', '/api/v1/bank/accounts') });
  const statements = useQuery({ queryKey: ['bank-statements', companyId], enabled: !!companyId, queryFn: () => request<Statement[]>('GET', '/api/v1/bank/statements') });
  return { companyId, accounts, statements };
}

function Reconcile({ statementId, setStatementId }: { statementId: string | null; setStatementId: (id: string) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { companyId, accounts, statements } = useBankData();
  const [error, setError] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState<Line | null>(null);
  const [matching, setMatching] = useState<Line | null>(null);
  const list = statements.data ?? [];
  const current = list.find((s) => s.id === statementId) ?? list.find((s) => s.status === 'open') ?? list[0];
  const sid = current?.id;
  const recon = useQuery({ queryKey: ['bank-recon', companyId, sid], enabled: !!sid && current?.closingBalance != null, retry: false, queryFn: () => request<Recon>('GET', `/api/v1/bank/statements/${sid}/reconciliation`) });
  const lines = useQuery({ queryKey: ['bank-lines', companyId, sid], enabled: !!sid, queryFn: () => request<Line[]>('GET', `/api/v1/bank/statements/${sid}/lines`) });
  const refresh = () => Promise.all(['bank-recon', 'bank-lines', 'bank-statements', 'bank-accounts'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); await refresh(); } catch (e) { setError((e as Error).message); } };
  const [importing, setImporting] = useState(false);
  const acct = (accounts.data ?? []).find((a) => a.code === current?.accountCode) ?? accounts.data?.[0];
  const r = recon.data;

  const cols: Column<Line>[] = [
    { id: 'date', header: t('gl.col.date'), value: (l) => l.date },
    { id: 'desc', header: t('gl.col.description'), value: (l) => l.description, render: (l) => <><div>{l.description}</div>{l.reference && <div className="muted small">#{l.reference}</div>}</> },
    { id: 'amount', header: t('gl.col.amount'), value: (l) => Number(l.amount), format: (l) => money(l.amount), align: 'right', render: (l) => <span className={Number(l.amount) < 0 ? 'neg' : ''}>{money(l.amount)}</span> },
    { id: 'status', header: t('users.col.status'), value: (l) => l.status, render: (l) => <span className={`badge${l.status === 'matched' ? ' badge-active' : ''}`}>{t(`bank.status.${l.status}` as never)}{l.matches[0] ? ` · ${t(`bank.method.${l.matches[0].method}` as never)}` : ''}</span> },
    { id: 'act', header: '', value: () => '', render: (l) => current?.status === 'reconciled' ? null : (
      <span className="row-actions">
        {l.status === 'unmatched' && <><button className="btn btn-small" onClick={() => setMatching(l)}>{t('bank.match')}</button><button className="btn btn-small" onClick={() => setAdjusting(l)}>{t('bank.book')}</button><button className="btn-link" onClick={() => act(() => request('POST', `/api/v1/bank/lines/${l.id}/ignore`))}>{t('bank.ignore')}</button></>}
        {l.status === 'matched' && <button className="btn-link" onClick={() => act(() => request('DELETE', `/api/v1/bank/lines/${l.id}/match`))}>{t('bank.unmatch')}</button>}
        {l.status === 'ignored' && <button className="btn-link" onClick={() => act(() => request('POST', `/api/v1/bank/lines/${l.id}/unignore`))}>{t('bank.restore')}</button>}
      </span>) },
  ];
  const glCols: Column<Gl>[] = [
    { id: 'date', header: t('gl.col.date'), value: (g) => g.date },
    { id: 'num', header: t('gl.col.number'), value: (g) => g.journalNumber ?? '—' },
    { id: 'desc', header: t('gl.col.description'), value: (g) => g.description },
    { id: 'amount', header: t('gl.col.amount'), value: (g) => Number(g.amount), format: (g) => money(g.amount), align: 'right', render: (g) => <span className={Number(g.amount) < 0 ? 'neg' : ''}>{money(g.amount)}</span> },
  ];

  if (accounts.isSuccess && !accounts.data.length) return <section className="panel"><p className="muted" style={{ padding: 16 }}>{t('bank.noAccounts')}</p></section>;
  return (
    <>
      <div className="data-toolbar">
        <SelectField label={t('bank.statement')} value={sid ?? ''} onChange={setStatementId} options={list.map((s) => ({ value: s.id, label: `${s.accountCode} · ${s.periodEnd}${s.status === 'reconciled' ? ' ✓' : ''}` }))} />
        <button className="btn" onClick={() => setImporting(true)}>{t('bank.import')}</button>
        {current?.status === 'open' && acct && <button className="btn" onClick={() => act(() => request('POST', `/api/v1/bank/accounts/${acct.id}/auto-match`, { statementId: sid }))}>{t('bank.autoMatch')}</button>}
        {current?.status === 'open' && <button className="btn btn-primary" disabled={!r?.canFinalize} onClick={() => act(() => request('POST', `/api/v1/bank/statements/${sid}/finalize`))}>{t('bank.finalize')}</button>}
        {current?.status === 'reconciled' && <span className="badge badge-active">{t('bank.reconciled')}</span>}
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
      {r && (
        <div className="cards recon-cards">
          <div className="card"><div className="card-label">{t('bank.statementBalance')}</div><div className="card-value">{money(r.statementClosing)}</div></div>
          <div className="card"><div className="card-label">{t('bank.inTransit')}</div><div className="card-value">+ {money(r.depositsInTransit)}</div></div>
          <div className="card"><div className="card-label">{t('bank.outstanding')}</div><div className="card-value">− {money(r.outstandingChecks)}</div></div>
          <div className="card"><div className="card-label">{t('bank.glBalance')}</div><div className="card-value">{money(r.glBalance)}</div></div>
          <div className={`card ${r.balanced ? 'card-ok' : 'card-bad'}`}><div className="card-label">{t('bank.difference')}</div><div className="card-value">{money(r.difference)}</div><div className="muted small">{r.balanced ? t('bank.balanced') : t('bank.unbalanced')}</div></div>
        </div>
      )}
      {current && current.closingBalance == null && <p className="muted">{t('bank.noClosing')}</p>}
      <div className="recon-grid">
        <section className="panel"><div className="panel-head"><h2>{t('bank.bankSide')}</h2></div><DataTable rows={lines.data ?? []} columns={cols} rowKey={(l) => l.id} exportName="bank-lines" pageSize={15} /></section>
        <section className="panel"><div className="panel-head"><h2>{t('bank.bookSide')}</h2></div><DataTable rows={r?.outstanding ?? []} columns={glCols} rowKey={(g) => g.id} exportName="outstanding" pageSize={15} empty={t('bank.noOutstanding')} /></section>
      </div>
      {importing && acct && <ImportDialog accounts={accounts.data ?? []} defaultId={acct.id} onClose={() => setImporting(false)} onDone={(id) => { setImporting(false); setStatementId(id); void refresh(); }} />}
      {adjusting && <AdjustDialog line={adjusting} onClose={() => setAdjusting(null)} onSubmit={(accountId, memo) => act(async () => { await request('POST', `/api/v1/bank/lines/${adjusting.id}/adjust`, { accountId, memo: memo || undefined }); setAdjusting(null); })} />}
      {matching && <MatchDialog line={matching} onClose={() => setMatching(null)} onPick={(glId) => act(async () => { await request('POST', `/api/v1/bank/lines/${matching.id}/match`, { journalLineIds: [glId] }); setMatching(null); })} />}
    </>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="modal-backdrop" role="dialog" aria-label={title}><div className="modal"><div className="panel-head"><h2>{title}</h2><button className="btn-link" onClick={onClose} aria-label="close">✕</button></div><div style={{ padding: 16 }}>{children}</div></div></div>;
}

function ImportDialog({ accounts, defaultId, onClose, onDone }: { accounts: Account[]; defaultId: string; onClose: () => void; onDone: (id: string) => void }) {
  const { t } = useI18n();
  const [id, setId] = useState(defaultId); const [format, setFormat] = useState('ofx'); const [content, setContent] = useState(''); const [name, setName] = useState(''); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const submit = async () => { setBusy(true); setErr(null); try { const r = await request<{ id: string }>('POST', `/api/v1/bank/accounts/${id}/statements`, { format, content, fileName: name || undefined }); onDone(r.id); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return (
    <Modal title={t('bank.import')} onClose={onClose}>
      <SelectField label={t('bank.account')} value={id} onChange={setId} options={accounts.map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))} />
      <SelectField label={t('bank.format')} value={format} onChange={setFormat} options={FORMATS} />
      <label className="field"><span className="field-label">{t('bank.file')}</span><input type="file" accept=".ofx,.qfx,.csv,.txt,.bai,.bai2" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setName(f.name); setContent(await f.text()); const ext = f.name.split('.').pop()?.toLowerCase(); if (ext === 'ofx' || ext === 'qfx') setFormat('ofx'); else if (ext === 'csv') setFormat('csv'); else if (ext === 'bai' || ext === 'bai2') setFormat('bai2'); } }} /></label>
      {content && <p className="muted small">{name} · {content.length.toLocaleString()} B</p>}
      {err && <p className="field-error" role="alert">{err}</p>}
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!content || busy} onClick={submit}>{t('bank.import')}</button></div>
    </Modal>
  );
}

function AdjustDialog({ line, onClose, onSubmit }: { line: Line; onClose: () => void; onSubmit: (accountId: string, memo: string) => void }) {
  const { t } = useI18n();
  const { companyId } = useSession();
  const accts = useQuery({ queryKey: ['gl-accounts', companyId], enabled: !!companyId, queryFn: () => request<GlAccount[]>('GET', '/api/v1/gl/accounts') });
  const opts = (accts.data ?? []).filter((a) => a.is_postable);
  const [acc, setAcc] = useState(''); const [memo, setMemo] = useState(line.description);
  return (
    <Modal title={t('bank.book')} onClose={onClose}>
      <p>{line.date} · {line.description} · <strong>{money(line.amount)}</strong></p>
      <SelectField label={t('bank.counterAccount')} value={acc} onChange={setAcc} options={[{ value: '', label: '—' }, ...opts.map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))]} />
      <TextField label={t('gl.col.description')} value={memo} onChange={setMemo} />
      <div className="row form-actions"><button className="btn" onClick={onClose}>{t('data.cancel')}</button><button className="btn btn-primary" disabled={!acc} onClick={() => onSubmit(acc, memo)}>{t('bank.book')}</button></div>
    </Modal>
  );
}

function MatchDialog({ line, onClose, onPick }: { line: Line; onClose: () => void; onPick: (glId: string) => void }) {
  const { t } = useI18n();
  const { companyId } = useSession();
  const q = useQuery({ queryKey: ['bank-cands', companyId, line.id], retry: false, queryFn: () => request<Candidates>('GET', `/api/v1/bank/lines/${line.id}/candidates`) });
  return (
    <Modal title={t('bank.match')} onClose={onClose}>
      <p>{line.date} · {line.description} · <strong>{money(line.amount)}</strong></p>
      {q.data && !q.data.suggestions.length && <p className="muted">{t('bank.noSuggestions')}</p>}
      {(q.data?.suggestions ?? []).map((s) => <div className="cand" key={s.id}><div><strong>{s.journalNumber ?? '—'}</strong> · {s.date}<div className="muted small">{s.description} · {s.reasons.join(', ')}</div></div><span>{money(s.amount)}</span><button className="btn btn-small btn-primary" onClick={() => onPick(s.id)}>{t('bank.match')}</button></div>)}
    </Modal>
  );
}

function Statements({ onOpen }: { onOpen: (id: string) => void }) {
  const { t } = useI18n();
  const { statements } = useBankData();
  const cols: Column<Statement>[] = [
    { id: 'acc', header: t('bank.account'), value: (s) => s.accountCode },
    { id: 'file', header: t('bank.file'), value: (s) => s.fileName ?? '—' },
    { id: 'fmt', header: t('bank.format'), value: (s) => s.format.toUpperCase() },
    { id: 'period', header: t('bank.period'), value: (s) => `${s.periodStart ?? ''} → ${s.periodEnd}` },
    { id: 'lines', header: t('bank.lines'), value: (s) => s.lineCount, align: 'right' },
    { id: 'un', header: t('bank.unmatched'), value: (s) => s.unmatched, align: 'right' },
    { id: 'close', header: t('bank.statementBalance'), value: (s) => Number(s.closingBalance ?? 0), format: (s) => (s.closingBalance === null ? '—' : money(s.closingBalance)), align: 'right' },
    { id: 'st', header: t('users.col.status'), value: (s) => s.status, render: (s) => <span className={`badge${s.status === 'reconciled' ? ' badge-active' : ''}`}>{t(`bank.st.${s.status}` as never)}</span> },
  ];
  return <section className="panel"><div className="panel-head"><h2>{t('bank.tab.statements')}</h2></div><DataTable rows={statements.data ?? []} columns={cols} rowKey={(s) => s.id} exportName="bank-statements" onRowClick={(s) => onOpen(s.id)} /></section>;
}

function Rules() {
  const { t } = useI18n();
  const { companyId } = useSession();
  const q = useQuery({ queryKey: ['bank-rules', companyId], enabled: !!companyId, queryFn: () => request<Rule[]>('GET', '/api/v1/bank/rules') });
  const accts = useQuery({ queryKey: ['gl-accounts', companyId], enabled: !!companyId, queryFn: () => request<GlAccount[]>('GET', '/api/v1/gl/accounts') });
  const name = (id: string) => { const a = accts.data?.find((x) => x.id === id); return a ? `${a.code} · ${a.name}` : id; };
  const cols: Column<Rule>[] = [
    { id: 'p', header: '#', value: (r) => r.priority, align: 'right' },
    { id: 'n', header: t('org.col.name'), value: (r) => r.name },
    { id: 'm', header: t('bank.ruleMatch'), value: (r) => [r.matchText ? `“${r.matchText}”` : '', r.direction !== 'any' ? t(`bank.dir.${r.direction}` as never) : '', r.amountMin || r.amountMax ? `${r.amountMin ?? 0}–${r.amountMax ?? '∞'}` : ''].filter(Boolean).join(' · ') },
    { id: 'a', header: t('bank.counterAccount'), value: (r) => name(r.accountId) },
    { id: 's', header: t('users.col.status'), value: (r) => (r.active ? 1 : 0), render: (r) => <span className={`badge${r.active ? ' badge-active' : ''}`}>{r.active ? t('common.yes') : t('common.no')}</span> },
  ];
  return <section className="panel"><div className="panel-head"><h2>{t('bank.tab.rules')}</h2></div><DataTable rows={q.data ?? []} columns={cols} rowKey={(r) => r.id} exportName="bank-rules" empty={t('bank.noRules')} /></section>;
}
