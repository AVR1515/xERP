import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from './api/client';
import { logout, request, setCompany, useSession, type Company } from './api/session';
import { useI18n } from './i18n';
import type { Key } from './i18n/en';
import { Login } from './Login';
import { NAV } from './nav';
import { AuditLog, Localization, Organization } from './pages';
import { Security } from './Security';

function useReady() {
  return useQuery({
    queryKey: ['health-ready'],
    queryFn: async () => {
      const { data, error } = await api.GET('/health/ready');
      if (error || !data) throw new Error('unavailable');
      return data;
    },
    refetchInterval: 15000,
    retry: false,
  });
}

const PHASES: { n: number; scope: Key; state: Key }[] = [
  { n: 0, scope: 'home.p0', state: 'home.state.complete' },
  { n: 1, scope: 'home.p1', state: 'home.state.inProgress' },
  { n: 2, scope: 'home.p2', state: 'home.state.planned' },
  { n: 3, scope: 'home.p3', state: 'home.state.planned' },
  { n: 4, scope: 'home.p4', state: 'home.state.planned' },
];

export function App() {
  const session = useSession();
  if (!session.ready) return null;
  if (!session.me) return <Login />;
  return <Shell />;
}

function Shell() {
  const [page, setPage] = useState('home');
  const session = useSession();
  const { t } = useI18n();
  const qc = useQueryClient();
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => request<Company[]>('GET', '/api/v1/org/companies') });
  const initials = (session.me?.fullName ?? '').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">x</span>
          <span className="brand-name">{t('app.name')}</span>
        </div>
        <nav aria-label="Modules">
          {NAV.map((g) => (
            <div className="nav-group" key={g.label}>
              <div className="nav-label">{t(g.label)}</div>
              {g.items.map((i) => (
                <button key={i.id} className={`nav-item${i.id === page ? ' active' : ''}`} disabled={!i.enabled} onClick={() => setPage(i.id)}>
                  {t(i.label)}
                </button>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <div className="main">
        <header className="topbar">
          <input className="search" placeholder={t('common.search')} aria-label={t('common.searchLabel')} />
          <div className="topbar-right">
            <select
              className="company-select"
              aria-label={t('common.activeCompany')}
              value={session.companyId ?? ''}
              onChange={(e) => { setCompany(e.target.value); void qc.invalidateQueries(); }}
            >
              {companies.data?.filter((c) => c.status === 'active').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <span className="user-name">{session.me?.fullName}</span>
            <span className="avatar">{initials}</span>
            <button className="btn btn-link" onClick={() => void logout()}>{t('common.signOut')}</button>
          </div>
        </header>

        <main className="content">
          {page === 'org' && <Organization />}
          {page === 'locale' && <Localization />}
          {page === 'audit' && <AuditLog />}
          {page === 'security' && <Security />}
          {page === 'home' && <Home />}
        </main>
      </div>
    </div>
  );
}

function Home() {
  const { t } = useI18n();
  const ready = useReady();
  const up = ready.data?.status === 'ok';
  return (
    <>
      <div className="page-head">
        <div>
          <div className="breadcrumb">{t('nav.overview')}</div>
          <h1>{t('home.title')}</h1>
        </div>
      </div>

      <section className="cards">
        <div className="card"><div className="card-label">{t('home.api')}</div><div className="card-value">{ready.isLoading ? '…' : up ? t('home.online') : t('home.offline')}</div><div className="card-note">{t('home.readiness')}</div></div>
        <div className="card"><div className="card-label">{t('home.database')}</div><div className="card-value">{up ? t('home.connected') : ready.isLoading ? '…' : t('home.unavailable')}</div><div className="card-note">PostgreSQL</div></div>
        <div className="card"><div className="card-label">{t('home.version')}</div><div className="card-value">0.0.1</div><div className="card-note">{t('home.build')}</div></div>
        <div className="card"><div className="card-label">{t('home.modules')}</div><div className="card-value">{t('common.none')}</div><div className="card-note">{t('home.modulesNote')}</div></div>
      </section>

      <section className="panel">
        <div className="panel-head"><h2>{t('home.progress')}</h2></div>
        <table className="table">
          <thead><tr><th>{t('home.col.phase')}</th><th>{t('home.col.scope')}</th><th>{t('home.col.status')}</th></tr></thead>
          <tbody>
            {PHASES.map((p) => (
              <tr key={p.n}>
                <td className="mono">{t('home.phase', { n: p.n })}</td>
                <td>{t(p.scope)}</td>
                <td><span className={`badge${p.state !== 'home.state.planned' ? ' badge-active' : ''}`}>{t(p.state)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
