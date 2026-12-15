import { useEffect, useState, type FormEvent } from 'react';
import { ldapLogin, listProviders, login, loginMfa, redeemSsoCode, setLocale, type AuthProvider } from './api/session';
import { LOCALES, useI18n } from './i18n';

export function Login() {
  const { t, locale } = useI18n();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [providers, setProviders] = useState<AuthProvider[]>([]);
  const [ldapId, setLdapId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Return from an SSO redirect: swap the one-time code for a session, then clean the URL.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const ssoCode = q.get('sso_code');
    const ssoError = q.get('sso_error');
    if (ssoCode || ssoError) window.history.replaceState({}, '', window.location.pathname);
    if (ssoError) setError(ssoError === 'denied' ? t('login.ssoDenied') : t('login.ssoFailed'));
    if (ssoCode) void run(async () => { const r = await redeemSsoCode(ssoCode); if (r.mfaToken) setMfaToken(r.mfaToken); });
    void listProviders().then(setProviders).catch(() => undefined);
  }, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (err) { setError((err as Error).message || t('login.error')); } finally { setBusy(false); }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = ldapId ? await ldapLogin(ldapId, email, password) : await login(email, password);
      if (r.mfaToken) { setMfaToken(r.mfaToken); setCode(''); }
    });
  };
  const verify = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => { await loginMfa(mfaToken!, recovery ? { recoveryCode: code.trim() } : { code: code.replace(/\s/g, '') }); });
  };
  const sso = (p: AuthProvider) => void run(async () => {
    const res = await fetch(`/api/v1/auth/sso/${p.id}/start?mode=json`);
    if (!res.ok) throw new Error(t('login.ssoFailed'));
    window.location.assign((await res.json()).url);
  });

  const brand = (
    <>
      <div className="brand login-brand"><span className="brand-mark">x</span><span className="login-name">xERP</span></div>
    </>
  );
  const lang = (
    <select className="lang-select" aria-label={t('common.language')} value={locale} onChange={(e) => void setLocale(e.target.value)}>
      {LOCALES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
    </select>
  );

  if (mfaToken) {
    return (
      <div className="login-wrap">
        <form className="login-card" onSubmit={verify}>
          {brand}
          <h1 className="login-title">{t('login.mfaTitle')}</h1>
          <p className="muted">{recovery ? t('login.recoveryCode') : t('login.mfaHelp')}</p>
          <label className="field">
            <span>{recovery ? t('login.recoveryCode') : t('login.mfaCode')}</span>
            <input inputMode={recovery ? 'text' : 'numeric'} autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required autoFocus />
          </label>
          {error && <div className="form-error" role="alert">{error}</div>}
          <button className="btn btn-primary" disabled={busy}>{t('login.verify')}</button>
          <button type="button" className="btn btn-link" onClick={() => { setRecovery(!recovery); setCode(''); }}>{recovery ? t('login.useCode') : t('login.useRecovery')}</button>
          <button type="button" className="btn btn-link" onClick={() => { setMfaToken(null); setError(null); }}>{t('login.back')}</button>
          {lang}
        </form>
      </div>
    );
  }

  const ldap = providers.filter((p) => p.type === 'ldap');
  const browser = providers.filter((p) => p.type !== 'ldap');
  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        {brand}
        <h1 className="login-title">{t('login.title')}</h1>
        <label className="field">
          <span>{ldapId ? t('login.username') : t('login.email')}</span>
          <input type={ldapId ? 'text' : 'email'} autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </label>
        <label className="field">
          <span>{t('login.password')}</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {error && <div className="form-error" role="alert">{error}</div>}
        <button className="btn btn-primary" disabled={busy}>{busy ? t('login.busy') : t('login.submit')}</button>
        {(browser.length > 0 || ldap.length > 0) && <div className="login-or"><span>{t('login.or')}</span></div>}
        {browser.map((p) => (
          <button key={p.id} type="button" className="btn" disabled={busy} onClick={() => sso(p)}>{t('login.ssoWith', { name: p.name })}</button>
        ))}
        {ldap.map((p) => (
          <button key={p.id} type="button" className={`btn${ldapId === p.id ? ' btn-selected' : ''}`} onClick={() => setLdapId(ldapId === p.id ? null : p.id)}>{t('login.directory', { name: p.name })}</button>
        ))}
        {lang}
      </form>
    </div>
  );
}
