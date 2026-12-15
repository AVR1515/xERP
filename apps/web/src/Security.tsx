import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { refreshMe, request, useSession } from './api/session';
import { useI18n } from './i18n';

interface Setup { secret: string; otpauthUri: string }

export function Security() {
  const { t } = useI18n();
  const { me } = useSession();
  const enabled = !!me?.twoFactorEnabled;
  const [setup, setSetup] = useState<Setup | null>(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (setup) void QRCode.toDataURL(setup.otpauthUri, { margin: 1, width: 192 }).then(setQr);
  }, [setup]);

  const guard = async (fn: () => Promise<void>) => {
    setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); }
  };
  const start = () => guard(async () => { setSetup(await request<Setup>('POST', '/api/v1/auth/2fa/setup')); setCode(''); });
  const enable = (e: FormEvent) => { e.preventDefault(); void guard(async () => {
    const r = await request<{ recoveryCodes: string[] }>('POST', '/api/v1/auth/2fa/enable', { code: code.replace(/\s/g, '') });
    setCodes(r.recoveryCodes); setSetup(null); setCode(''); await refreshMe();
  }); };
  const disable = (e: FormEvent) => { e.preventDefault(); void guard(async () => {
    await request('POST', '/api/v1/auth/2fa/disable', { password, code: code.replace(/\s/g, '') });
    setPassword(''); setCode(''); await refreshMe();
  }); };

  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.administration')}</div><h1>{t('security.title')}</h1></div></div>
      <section className="panel">
        <div className="panel-head">
          <h2>{t('security.twoFactor')}</h2>
          <span className={`badge${enabled ? ' badge-active' : ''}`}>{enabled ? t('security.on') : t('security.off')}</span>
        </div>
        <div className="panel-body">
          {error && <div className="form-error" role="alert">{error}</div>}
          {codes && (
            <div>
              <h3>{t('security.recoveryTitle')}</h3>
              <p className="muted">{t('security.recoveryHelp')}</p>
              <pre className="codes">{codes.join('\n')}</pre>
              <button className="btn btn-primary" onClick={() => setCodes(null)}>{t('security.done')}</button>
            </div>
          )}
          {!codes && !enabled && !setup && (
            <>
              <p className="muted">{t('security.intro')}</p>
              <button className="btn btn-primary" onClick={() => void start()}>{t('security.enable')}</button>
            </>
          )}
          {!codes && setup && (
            <form className="stack" onSubmit={enable}>
              <p className="muted">{t('security.scan')}</p>
              {qr && <img className="qr" src={qr} alt="QR" width={192} height={192} />}
              <div className="muted">{t('security.manualKey')}: <code className="mono">{setup.secret}</code></div>
              <label className="field"><span>{t('login.mfaCode')}</span><input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required /></label>
              <div className="row">
                <button className="btn btn-primary">{t('security.confirm')}</button>
                <button type="button" className="btn" onClick={() => setSetup(null)}>{t('security.cancel')}</button>
              </div>
            </form>
          )}
          {!codes && enabled && (
            <form className="stack" onSubmit={disable}>
              <p className="muted">{t('security.disableHelp')}</p>
              <label className="field"><span>{t('login.password')}</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
              <label className="field"><span>{t('login.mfaCode')}</span><input inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} required /></label>
              <div><button className="btn">{t('security.disable')}</button></div>
            </form>
          )}
        </div>
      </section>
    </>
  );
}
