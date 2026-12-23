import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { d10, Modal, money } from '../procurement/common';
import { DataTable } from '../shell/DataTable';
import { SelectField, TextField } from '../shell/forms';

type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const err = (e: unknown) => (e as Error).message;
const today = () => new Date().toISOString().slice(0, 10);
const useGet = <T,>(key: string, path: string, enabled = true) => { const { companyId } = useSession(); return useQuery({ queryKey: [key, companyId, path], enabled: !!companyId && enabled, queryFn: () => request<T>('GET', path) }); };

interface Overview { linked: boolean; employee: Record<string, string | number | null>; contract: { pay_type: string; base_amount: string; pay_frequency: string } | null; leaveBalances: { code: string; name: string; available: string }[]; leave: { pending: number; upcoming: number }; onboardingTasks: { id: string; title: string; due_date: string; overdue: boolean }[]; pendingReviews: { id: string; cycle_name: string }[]; training: { code: string; name: string; expires_on: string }[]; expenses: { open: number; submitted: number; awaiting_payment: string }; latestPayStub: { id: string; pay_date: string; net: string } | null }
interface Stub { id: string; run_number: string; pay_date: string; period_start: string; period_end: string; gross: string; net: string; deductions_total: string }
interface StubDetail extends Stub { regular_hours: string | null; overtime_hours: string | null; other_earnings: string; employee_taxes: Record<string, string>; ytd_gross: string; deductions: { code: string; name: string; amount: string }[] }

function StubView({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n(); const s = useGet<StubDetail>('pt-stub', `/api/v1/hcm/portal/paystubs/${id}`).data;
  const taxes = s ? Object.entries(s.employee_taxes).filter(([, v]) => Number(v) !== 0) : [];
  return (
    <Modal title={t('pt.payStub')} onClose={onClose}>
      {s && <>
        <p className="muted">{s.run_number} · {d10(s.period_start)} → {d10(s.period_end)} · {t('pay.payDate')} {d10(s.pay_date)}</p>
        <table className="data-table" style={{ width: '100%' }}><tbody>
          <tr><td><strong>{t('pay.gross')}</strong></td><td style={{ textAlign: 'right' }}><strong>{money(s.gross)}</strong></td></tr>
          {taxes.map(([key, v]) => <tr key={key}><td>{t(k(`pt.tax.${key}`))}</td><td style={{ textAlign: 'right' }}>−{money(v)}</td></tr>)}
          {s.deductions.map((d) => <tr key={d.code}><td>{d.name}</td><td style={{ textAlign: 'right' }}>−{money(d.amount)}</td></tr>)}
          <tr><td><strong>{t('pay.net')}</strong></td><td style={{ textAlign: 'right' }}><strong>{money(s.net)}</strong></td></tr>
          <tr><td className="muted">{t('pt.ytd')}</td><td style={{ textAlign: 'right' }} className="muted">{money(s.ytd_gross)}</td></tr>
        </tbody></table>
      </>}
    </Modal>
  );
}

export function Portal() {
  const { t } = useI18n(); const qc = useQueryClient(); const ov = useGet<Overview>('pt-me', '/api/v1/hcm/portal/me'); const stubs = useGet<Stub[]>('pt-stubs', '/api/v1/hcm/portal/paystubs', ov.data?.linked === true);
  const [open, setOpen] = useState<string | null>(null); const [edit, setEdit] = useState<Record<string, string> | null>(null); const [bad, setBad] = useState<string | null>(null);
  const o = ov.data;
  if (o && !o.linked) return <><div className="page-head"><div><h1>{t('nav.empportal')}</h1></div></div><section className="panel" style={{ padding: 16 }}><p className="muted">{t('tl.notLinked')}</p></section></>;
  const e = o?.employee; const f = (key: string) => (e?.[key] as string | null) ?? '';
  const save = async () => { setBad(null); try { await request('PUT', '/api/v1/hcm/portal/contact', { ...Object.fromEntries(Object.entries(edit ?? {}).map(([key, v]) => [key, v || null])), version: e?.version }); setEdit(null); void qc.invalidateQueries({ queryKey: ['pt-me'] }); } catch (x) { setBad(err(x)); } };
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.people')}</div><h1>{t('nav.empportal')}</h1></div></div>
      {o && e && <>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
          {([['pt.leaveDays', o.leaveBalances.filter((b) => b.code === 'VAC').map((b) => `${(Number(b.available) / 8).toFixed(1)} ${t('tl.days')}`).join('') || '—'], ['pt.pendingLeave', String(o.leave.pending)], ['pt.tasks', String(o.onboardingTasks.length)], ['pt.reviews', String(o.pendingReviews.length)], ['pt.expOpen', String(o.expenses.open + o.expenses.submitted)], ['pt.owed', `$${money(o.expenses.awaiting_payment)}`]] as const).map(([key, v]) => <div key={key} className="panel" style={{ padding: 12, minWidth: 140 }}><div className="muted small">{t(key)}</div><div style={{ fontSize: 22, fontWeight: 600 }}>{v}</div></div>)}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 16 }}>
          <section className="panel" style={{ padding: 16 }}>
            <div className="panel-head"><h2>{f('first_name')} {f('last_name')}</h2>{!edit && <button className="btn btn-small" onClick={() => setEdit({ phone: f('phone'), personalEmail: f('personal_email'), addressLine1: f('address_line1'), city: f('city'), state: f('state'), postalCode: f('postal_code') })}>{t('pt.editContact')}</button>}</div>
            <table className="data-table" style={{ width: '100%' }}><tbody>
              <tr><td className="muted">{t('hcm.position')}</td><td>{f('position_title') || '—'} · {f('department_name') || '—'}</td></tr><tr><td className="muted">{t('hcm.manager')}</td><td>{f('manager_name') || '—'}</td></tr><tr><td className="muted">{t('hcm.hireDate')}</td><td>{d10(f('hire_date'))}</td></tr>
              <tr><td className="muted">SSN</td><td>{f('ssn_masked') || '—'}</td></tr>
              {o.contract && <tr><td className="muted">{t('pt.pay')}</td><td>${money(o.contract.base_amount)} · {o.contract.pay_type === 'salary' ? t('tal.salary') : t('tal.hourly')} · {t(k(`pay.freq.${o.contract.pay_frequency}`))}</td></tr>}
            </tbody></table>
            {edit ? <div style={{ marginTop: 8 }}>{bad && <div className="alert alert-error">{bad}</div>}
              {([['phone', 'hcm.phone'], ['personalEmail', 'pt.personalEmail'], ['addressLine1', 'pt.address'], ['city', 'pt.city'], ['state', 'pay.state'], ['postalCode', 'pt.postal']] as const).map(([key, label]) => <TextField key={key} label={t(k(label))} value={edit[key] ?? ''} onChange={(v) => setEdit({ ...edit, [key]: v })} />)}
              <button className="btn btn-primary" onClick={() => void save()}>{t('inv.save')}</button> <button className="btn" onClick={() => setEdit(null)}>{t('hcm.cancel')}</button></div>
              : <p className="muted small" style={{ marginTop: 8 }}>{f('phone')} {f('personal_email')} {[f('address_line1'), f('city'), f('state'), f('postal_code')].filter(Boolean).join(', ')}</p>}
          </section>
          <section className="panel" style={{ padding: 16 }}>
            <div className="panel-head"><h2>{t('pt.todo')}</h2></div>
            {o.onboardingTasks.map((x) => <div key={x.id} style={{ padding: '4px 0' }}>☐ {x.title} <span className="muted small" style={{ color: x.overdue ? '#a1262b' : undefined }}>· {d10(x.due_date)}</span></div>)}
            {o.pendingReviews.map((x) => <div key={x.id} style={{ padding: '4px 0' }}>☐ {t('tal.selfAssess')} · {x.cycle_name}</div>)}
            {o.training.map((x) => <div key={x.code} style={{ padding: '4px 0' }}>☐ {x.name} <span className="muted small">· {t('pt.expires')} {d10(x.expires_on)}</span></div>)}
            {!o.onboardingTasks.length && !o.pendingReviews.length && !o.training.length && <p className="muted">{t('pt.nothing')}</p>}
          </section>
          <section className="panel" style={{ padding: 16, gridColumn: '1 / -1' }}>
            <div className="panel-head"><h2>{t('pt.payStubs')}</h2></div>
            <DataTable rows={stubs.data ?? []} rowKey={(s) => s.id} exportName="paystubs" columns={[
              { id: 'd', header: t('pay.payDate'), value: (s) => s.pay_date, render: (s) => <button className="btn-link" onClick={() => setOpen(s.id)}>{d10(s.pay_date)}</button> }, { id: 'p', header: t('pay.period'), value: (s) => s.period_start, format: (s) => `${d10(s.period_start)} → ${d10(s.period_end)}` },
              { id: 'g', header: t('pay.gross'), value: (s) => Number(s.gross), format: (s) => money(s.gross), align: 'right' }, { id: 'n', header: t('pay.net'), value: (s) => Number(s.net), format: (s) => money(s.net), align: 'right' },
            ]} />
          </section>
        </div>
      </>}
      {open && <StubView id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

interface Cat { id: string; code: string; name: string; per_diem_rate: string | null; status: string }
interface Report { id: string; number: string; employee_name: string; title: string; status: string; total: string; decision_note: string | null; version: number; lines?: { id: string; expense_date: string; category_code: string; description: string; quantity: string | null; amount: string; has_receipt: boolean }[] }
interface DraftLine { expenseDate: string; categoryId: string; description: string; amount: string; quantity: string; hasReceipt: boolean }
interface BankAcc { id: string; code: string; name: string }

function ReportForm({ cats, onClose, existing }: { cats: Cat[]; onClose: () => void; existing?: Report }) {
  const { t } = useI18n(); const qc = useQueryClient(); const [title, setTitle] = useState(existing?.title ?? ''); const [bad, setBad] = useState<string | null>(null);
  const blank = (): DraftLine => ({ expenseDate: today(), categoryId: cats[0]?.id ?? '', description: '', amount: '', quantity: '', hasReceipt: false });
  const [lines, setLines] = useState<DraftLine[]>(existing?.lines?.map((l) => ({ expenseDate: l.expense_date, categoryId: cats.find((c) => c.code === l.category_code)?.id ?? '', description: l.description, amount: l.amount, quantity: l.quantity ?? '', hasReceipt: l.has_receipt })) ?? [blank()]);
  const set = (i: number, patch: Partial<DraftLine>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const body = () => ({ title, lines: lines.map((l) => { const pd = cats.find((c) => c.id === l.categoryId)?.per_diem_rate; return { expenseDate: l.expenseDate, categoryId: l.categoryId, description: l.description, hasReceipt: l.hasReceipt, ...(pd ? { quantity: l.quantity } : { amount: l.amount }) }; }) });
  const save = async (submit: boolean) => {
    setBad(null);
    try {
      const r = existing ? await request<Report>('PUT', `/api/v1/hcm/expenses/reports/${existing.id}`, { ...body(), version: existing.version }) : await request<Report>('POST', '/api/v1/hcm/expenses/reports', body());
      if (submit) await request('POST', `/api/v1/hcm/expenses/reports/${r.id}/submit`);
      void qc.invalidateQueries({ queryKey: ['ex-reports'] }); onClose();
    } catch (e) { setBad(err(e)); }
  };
  return (
    <Modal title={existing ? existing.number : t('ex.newReport')} onClose={onClose} wide>
      {bad && <div className="alert alert-error">{bad}</div>}
      <TextField label={t('tal.title')} value={title} onChange={setTitle} />
      <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('tl.date')}</th><th>{t('ex.category')}</th><th>{t('ex.description')}</th><th>{t('ex.amountDays')}</th><th>{t('ex.receipt')}</th><th /></tr></thead>
        <tbody>{lines.map((l, i) => { const pd = cats.find((c) => c.id === l.categoryId)?.per_diem_rate; return (
          <tr key={i}><td><input type="date" value={l.expenseDate} onChange={(e) => set(i, { expenseDate: e.target.value })} /></td>
            <td><select value={l.categoryId} onChange={(e) => set(i, { categoryId: e.target.value })}>{cats.filter((c) => c.status === 'active').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></td>
            <td><input value={l.description} onChange={(e) => set(i, { description: e.target.value })} /></td>
            <td>{pd ? <input style={{ width: 70 }} placeholder={t('ex.days')} value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} /> : <input style={{ width: 90 }} value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} />}{pd && <span className="muted small"> × ${money(pd)}</span>}</td>
            <td>{!pd && <input type="checkbox" checked={l.hasReceipt} onChange={(e) => set(i, { hasReceipt: e.target.checked })} />}</td><td><button className="btn-link" onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button></td></tr>); })}</tbody></table>
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}><button className="btn" onClick={() => setLines([...lines, blank()])}>{t('ex.addLine')}</button><button className="btn" onClick={() => void save(false)}>{t('ex.saveDraft')}</button><button className="btn btn-primary" onClick={() => void save(true)}>{t('ex.submit')}</button></div>
    </Modal>
  );
}

function ExpenseAdmin({ cats }: { cats: Cat[] }) {
  const { t } = useI18n(); const qc = useQueryClient(); const accounts = useGet<{ id: string; code: string; name: string; type: string }[]>('ex-accts', '/api/v1/gl/accounts'); const st = useGet<{ reimbursablePayableAccountId: string | null }>('ex-set', '/api/v1/hcm/expenses/settings');
  const [f, setF] = useState({ code: '', name: '', glAccountId: '', perDiemRate: '', receiptRequiredOver: '' }); const [bad, setBad] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); } catch (e) { setBad(err(e)); } };
  return (
    <section className="panel" style={{ padding: 16, marginTop: 16 }}>
      <div className="panel-head"><h2>{t('ex.config')}</h2></div>{bad && <div className="alert alert-error">{bad}</div>}
      <SelectField label={t('ex.payableAccount')} value={st.data?.reimbursablePayableAccountId ?? ''} onChange={(v) => void run(() => request('PUT', '/api/v1/hcm/expenses/settings', { reimbursablePayableAccountId: v || null }))} options={[{ value: '', label: '—' }, ...(accounts.data ?? []).filter((a) => a.type === 'liability').map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))]} />
      <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('hcm.code')}</th><th>{t('hcm.name')}</th><th>{t('ex.perDiem')}</th></tr></thead><tbody>{cats.map((c) => <tr key={c.id}><td>{c.code}</td><td>{c.name}</td><td>{c.per_diem_rate ? `$${money(c.per_diem_rate)}/${t('ex.day')}` : ''}</td></tr>)}</tbody></table>
      <div style={{ display: 'flex', gap: 8, alignItems: 'end', flexWrap: 'wrap', marginTop: 8 }}>
        <TextField label={t('hcm.code')} value={f.code} onChange={(v) => setF({ ...f, code: v })} /><TextField label={t('hcm.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} /><TextField label={t('ex.perDiemRate')} value={f.perDiemRate} onChange={(v) => setF({ ...f, perDiemRate: v })} /><TextField label={t('ex.receiptOver')} value={f.receiptRequiredOver} onChange={(v) => setF({ ...f, receiptRequiredOver: v })} />
        <SelectField label={t('ex.expenseAccount')} value={f.glAccountId} onChange={(v) => setF({ ...f, glAccountId: v })} options={[{ value: '', label: '—' }, ...(accounts.data ?? []).filter((a) => a.type === 'expense').map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }))]} />
        <button className="btn btn-primary" disabled={!f.code || !f.name || !f.glAccountId} onClick={() => void run(() => request('POST', '/api/v1/hcm/expenses/categories', { code: f.code, name: f.name, glAccountId: f.glAccountId, ...(f.perDiemRate ? { perDiemRate: f.perDiemRate } : {}), ...(f.receiptRequiredOver ? { receiptRequiredOver: f.receiptRequiredOver } : {}) }).then(() => setF({ code: '', name: '', glAccountId: '', perDiemRate: '', receiptRequiredOver: '' })))}>{t('inv.save')}</button>
      </div>
    </section>
  );
}

export function Expenses() {
  const { t } = useI18n(); const { me } = useSession(); const has = (p: string) => !!me?.permissions.includes(p); const qc = useQueryClient();
  const [scope, setScope] = useState<'mine' | 'review' | 'all'>('mine'); const reports = useGet<Report[]>('ex-reports', `/api/v1/hcm/expenses/reports?scope=${scope}`); const cats = useGet<Cat[]>('ex-cats', '/api/v1/hcm/expenses/categories');
  const [form, setForm] = useState<Report | 'new' | null>(null); const [open, setOpen] = useState<string | null>(null); const detail = useGet<Report>('ex-detail', `/api/v1/hcm/expenses/reports/${open}`, !!open); const banks = useGet<BankAcc[]>('ex-banks', '/api/v1/ap/bank-accounts', has('hcm.expenses.pay'));
  const [bad, setBad] = useState<string | null>(null); const [note, setNote] = useState(''); const [bank, setBank] = useState(''); const [method, setMethod] = useState('ach');
  const act = async (fn: () => Promise<unknown>) => { setBad(null); try { await fn(); await qc.invalidateQueries(); } catch (e) { setBad(err(e)); } };
  const d = detail.data;
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.people')}</div><h1>{t('nav.expenses')}</h1></div>{has('hcm.expenses.submit') && <button className="btn btn-primary" onClick={() => setForm('new')}>{t('ex.newReport')}</button>}</div>
      <div className="tabs"><button className={`tab${scope === 'mine' ? ' active' : ''}`} onClick={() => setScope('mine')}>{t('ex.mine')}</button>{has('hcm.expenses.review') && <button className={`tab${scope === 'review' ? ' active' : ''}`} onClick={() => setScope('review')}>{t('ex.toReview')}</button>}{has('hcm.expenses.read') && <button className={`tab${scope === 'all' ? ' active' : ''}`} onClick={() => setScope('all')}>{t('hcm.all')}</button>}</div>
      <section className="panel" style={{ padding: 16 }}>
        <DataTable rows={reports.data ?? []} rowKey={(r) => r.id} exportName="expenses" columns={[
          { id: 'n', header: '#', value: (r) => r.number, render: (r) => <button className="btn-link" onClick={() => setOpen(r.id)}>{r.number}</button> }, { id: 'e', header: t('hcm.name'), value: (r) => r.employee_name }, { id: 't', header: t('tal.title'), value: (r) => r.title },
          { id: 'a', header: t('pay.amount'), value: (r) => Number(r.total), format: (r) => money(r.total), align: 'right' }, { id: 's', header: t('hcm.status'), value: (r) => r.status, render: (r) => <span className={`badge${r.status === 'paid' || r.status === 'approved' ? ' badge-active' : ''}`}>{t(k(`ex.st.${r.status}`))}</span> },
        ]} />
      </section>
      {has('hcm.expenses.admin') && <ExpenseAdmin cats={cats.data ?? []} />}
      {form && cats.data && <ReportForm cats={cats.data} existing={form === 'new' ? undefined : form} onClose={() => setForm(null)} />}
      {open && d && <Modal title={`${d.number} · ${d.title}`} onClose={() => setOpen(null)} wide>
        {bad && <div className="alert alert-error">{bad}</div>}{d.decision_note && <div className="alert">{d.decision_note}</div>}
        <table className="data-table" style={{ width: '100%' }}><thead><tr><th>{t('tl.date')}</th><th>{t('ex.category')}</th><th>{t('ex.description')}</th><th style={{ textAlign: 'right' }}>{t('pay.amount')}</th></tr></thead>
          <tbody>{(d.lines ?? []).map((l) => <tr key={l.id}><td>{d10(l.expense_date)}</td><td>{l.category_code}</td><td>{l.description}{l.quantity ? ` (${l.quantity} ${t('ex.days')})` : ''}{!l.has_receipt && !l.quantity ? ' ⚠' : ''}</td><td style={{ textAlign: 'right' }}>{money(l.amount)}</td></tr>)}<tr><td colSpan={3}><strong>Total</strong></td><td style={{ textAlign: 'right' }}><strong>{money(d.total)}</strong></td></tr></tbody></table>
        <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'end', flexWrap: 'wrap' }}>
          {(d.status === 'draft' || d.status === 'rejected') && has('hcm.expenses.submit') && <button className="btn" onClick={() => { setForm(d); setOpen(null); }}>{t('ex.edit')}</button>}
          {d.status === 'submitted' && has('hcm.expenses.review') && <><TextField label={t('ex.note')} value={note} onChange={setNote} /><button className="btn btn-primary" onClick={() => void act(() => request('POST', `/api/v1/hcm/expenses/reports/${d.id}/decision`, { approve: true, version: d.version }))}>{t('tl.approve')}</button><button className="btn" onClick={() => void act(() => request('POST', `/api/v1/hcm/expenses/reports/${d.id}/decision`, { approve: false, note, version: d.version }))}>{t('tl.reject')}</button></>}
          {d.status === 'approved' && has('hcm.expenses.pay') && <><SelectField label={t('pay.bankAccount')} value={bank} onChange={setBank} options={[{ value: '', label: '—' }, ...(banks.data ?? []).map((b) => ({ value: b.id, label: `${b.code} · ${b.name}` }))]} /><SelectField label={t('ex.method')} value={method} onChange={setMethod} options={['ach', 'check', 'cash'].map((v) => ({ value: v, label: v.toUpperCase() }))} /><button className="btn btn-primary" disabled={!bank} onClick={() => void act(() => request('POST', `/api/v1/hcm/expenses/reports/${d.id}/pay`, { bankAccountId: bank, method, version: d.version }))}>{t('pay.markPaid')}</button></>}
        </div>
      </Modal>}
    </>
  );
}
