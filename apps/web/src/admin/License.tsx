import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from '../api/session';
import { useI18n } from '../i18n';

interface Status { state: string; reason?: string; customer?: string; licenseId?: string; modules: string[]; maxUsers: number; maxCompanies: number; expiresAt?: string; daysLeft?: number; usersInUse: number; companiesInUse: number }

export function License() {
  const { t, date } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['license'], queryFn: () => request<Status>('GET', '/api/v1/license') });
  const [token, setToken] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const s = q.data;
  const install = async () => {
    setMsg(null);
    try { await request('POST', '/api/v1/license', { token: token.trim() }); setToken(''); setMsg({ ok: true, text: t('license.installed') }); await qc.invalidateQueries(); } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
  };
  const bad = s && (s.state === 'expired' || s.state === 'invalid');

  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.administration')}</div><h1>{t('license.title')}</h1></div></div>
      {s && (
        <section className="cards">
          <div className="card"><div className="card-label">{t('license.state')}</div><div className="card-value">{t(`license.state.${s.state}` as 'license.state.valid')}</div><div className="card-note">{s.customer ?? t('license.noLicence')}</div></div>
          <div className="card"><div className="card-label">{t('license.expires')}</div><div className="card-value">{s.expiresAt ? date(s.expiresAt) : t('common.none')}</div><div className="card-note">{s.daysLeft !== undefined ? t('license.daysLeft', { count: s.daysLeft }) : ''}</div></div>
          <div className="card"><div className="card-label">{t('license.users')}</div><div className="card-value">{s.usersInUse} / {s.maxUsers}</div><div className="card-note">{t('license.activeUsers')}</div></div>
          <div className="card"><div className="card-label">{t('license.companies')}</div><div className="card-value">{s.companiesInUse} / {s.maxCompanies}</div><div className="card-note">{t('license.activeCompanies')}</div></div>
        </section>
      )}
      {bad && <div className="form-error" role="alert">{s?.reason ?? t('license.lapsed')}</div>}
      <section className="panel">
        <div className="panel-head"><h2>{t('license.modules')}</h2></div>
        <div className="panel-body">{s?.modules.length ? s.modules.map((m) => <span key={m} className="tag">{m}</span>) : <span className="muted">{t('license.noModules')}</span>}</div>
      </section>
      <section className="panel">
        <div className="panel-head"><h2>{t('license.install')}</h2></div>
        <div className="panel-body">
          <textarea className="token" rows={5} aria-label={t('license.install')} placeholder={t('license.paste')} value={token} onChange={(e) => setToken(e.target.value)} />
          <div><button className="btn btn-primary" disabled={token.trim().length < 20} onClick={() => void install()}>{t('license.installButton')}</button></div>
          {msg && <div className={msg.ok ? 'form-ok' : 'form-error'} role="status">{msg.text}</div>}
        </div>
      </section>
    </>
  );
}
