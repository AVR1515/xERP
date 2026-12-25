import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { logout, request, setCompany, useSession, type Company } from './api/session';
import { useI18n } from './i18n';
import { Login } from './Login';
import { InvitePage } from './portal/PortalHub';
import { Bell } from './shell/Bell';
import { loadModules, buildNav } from './shell/registry';
import { navigate, useRoute } from './shell/router';
import { interpretKey } from './shell/shortcuts';
import { Palette, ShortcutHelp } from './shell/Palette';
import { setTheme, useTheme, type ThemeChoice } from './shell/theme';

// One file per module in src/modules/: it is picked up here with no other registration.
const MODULES = loadModules(import.meta.glob('./modules/*.module.{ts,tsx}', { eager: true }));

export function App() {
  const session = useSession();
  if (!session.ready) return null;
  const invite = /^#\/portal-invite\/([A-Za-z0-9_-]+)$/.exec(location.hash);
  if (invite) return <InvitePage token={invite[1]!} />;
  if (!session.me) return <Login />;
  return <Shell />;
}

function useLicensedModules() {
  const q = useQuery({ queryKey: ['license-modules'], queryFn: () => request<{ modules: string[] }>('GET', '/api/v1/license/modules'), staleTime: 60_000 });
  return q.data?.modules ?? null;
}

function Shell() {
  const route = useRoute();
  const session = useSession();
  const { t } = useI18n();
  const qc = useQueryClient();
  const theme = useTheme();
  const licensed = useLicensedModules();
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const pendingG = useRef<number | null>(null);
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => request<Company[]>('GET', '/api/v1/org/companies') });
  const initials = (session.me?.fullName ?? '').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  const permissions = useMemo(() => new Set(session.me?.permissions ?? []), [session.me]);
  const nav = useMemo(() => buildNav(MODULES, { permissions, licensed }), [permissions, licensed]);
  const available = nav.flatMap((g) => g.items).filter((i) => i.availability === 'available');
  const current = MODULES.find((m) => m.id === route && available.some((i) => i.id === m.id)) ?? MODULES.find((m) => m.id === 'home')!;
  const Page = current.component!;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      const r = interpretKey(e, pendingG.current !== null, typing);
      if (pendingG.current) window.clearTimeout(pendingG.current);
      pendingG.current = r.pendingG ? window.setTimeout(() => { pendingG.current = null; }, 1200) : null;
      if (!r.action) return;
      if (r.action.type === 'palette') { e.preventDefault(); setPalette(true); }
      else if (r.action.type === 'help') setHelp(true);
      else { const key = r.action.key; const hit = available.find((i) => i.shortcut === key); if (hit) navigate(hit.id); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [available]);

  const THEMES: ThemeChoice[] = ['system', 'light', 'dark'];

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">x</span><span className="brand-name">{t('app.name')}</span></div>
        <nav aria-label="Modules">
          {nav.map((g) => (
            <div className="nav-group" key={g.id}>
              <div className="nav-label">{t(g.label)}</div>
              {g.items.map((i) => (
                <button key={i.id} className={`nav-item${i.id === current.id ? ' active' : ''}`} disabled={i.availability !== 'available'}
                  title={i.availability === 'unlicensed' ? t('nav.locked') : i.availability === 'planned' ? t('nav.planned') : undefined} onClick={() => navigate(i.id)}>
                  {t(i.label)}{i.availability === 'unlicensed' && <span className="lock" aria-hidden> 🔒</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="search search-trigger" onClick={() => setPalette(true)} aria-label={t('common.searchLabel')}>
            <span>{t('common.search')}</span><kbd>Ctrl K</kbd>
          </button>
          <div className="topbar-right">
            <select className="company-select" aria-label={t('common.activeCompany')} value={session.companyId ?? ''}
              onChange={(e) => { setCompany(e.target.value); void qc.invalidateQueries(); }}>
              {companies.data?.filter((c) => c.status === 'active').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select className="company-select" aria-label={t('theme.label')} value={theme} onChange={(e) => setTheme(e.target.value as ThemeChoice)}>
              {THEMES.map((x) => <option key={x} value={x}>{t(`theme.${x}`)}</option>)}
            </select>
            <Bell />
            <button className="btn btn-link" onClick={() => setHelp(true)} aria-label={t('shortcuts.title')}>?</button>
            <span className="user-name">{session.me?.fullName}</span>
            <span className="avatar">{initials}</span>
            <button className="btn btn-link" onClick={() => void logout()}>{t('common.signOut')}</button>
          </div>
        </header>
        <main className="content"><Suspense fallback={null}><Page /></Suspense></main>
      </div>

      {palette && <Palette items={available.map((i) => ({ id: i.id, label: i.label, hint: i.shortcut ? `g ${i.shortcut}` : undefined }))} onClose={() => setPalette(false)} onPick={(id) => { setPalette(false); navigate(id); }} />}
      {help && <ShortcutHelp items={available.filter((i) => i.shortcut).map((i) => ({ label: i.label, shortcut: i.shortcut! }))} onClose={() => setHelp(false)} />}
    </div>
  );
}
