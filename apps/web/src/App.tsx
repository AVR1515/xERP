import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api/client';
import { useState } from 'react';
import { Login } from './Login';
import { NAV } from './nav';
import { AuditLog, Organization } from './pages';
import { logout, request, setCompany, useSession, type Company } from './api/session';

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

const PHASES = [
  { id: 'Phase 0', name: 'Technical foundations', state: 'Complete' },
  { id: 'Phase 1', name: 'Platform, identity and security', state: 'In progress' },
  { id: 'Phase 2', name: 'Master data', state: 'Planned' },
  { id: 'Phase 3', name: 'General ledger', state: 'Planned' },
  { id: 'Phase 4', name: 'Payables, receivables and banking', state: 'Planned' },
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
  const qc = useQueryClient();
  const companies = useQuery({ queryKey: ['companies'], queryFn: () => request<Company[]>('GET', '/api/v1/org/companies') });
  const initials = (session.me?.fullName ?? '').split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">x</span>
          <span className="brand-name">xERP</span>
        </div>
        <nav aria-label="Modules">
          {NAV.map((g) => (
            <div className="nav-group" key={g.label}>
              <div className="nav-label">{g.label}</div>
              {g.items.map((i) => (
                <button
                  key={i.id}
                  className={`nav-item${i.id === page ? ' active' : ''}`}
                  disabled={!i.enabled}
                  onClick={() => setPage(i.id)}
                >
                  {i.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
      </aside>

      <div className="main">
        <header className="topbar">
          <input className="search" placeholder="Search records, documents, accounts…" aria-label="Search" />
          <div className="topbar-right">
            <select
              className="company-select"
              aria-label="Active company"
              value={session.companyId ?? ''}
              onChange={(e) => { setCompany(e.target.value); void qc.invalidateQueries(); }}
            >
              {companies.data?.filter((c) => c.status === 'active').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <span className="user-name">{session.me?.fullName}</span>
            <span className="avatar" aria-label="User">{initials}</span>
            <button className="btn btn-link" onClick={() => void logout()}>Sign out</button>
          </div>
        </header>

        <main className="content">
          {page === 'org' && <Organization />}
          {page === 'audit' && <AuditLog />}
          {page === 'home' && <Home />}
        </main>
      </div>
    </div>
  );
}

function Home() {
  const ready = useReady();
  const up = ready.data?.status === 'ok';
  return (
    <>
          <div className="page-head">
            <div>
              <div className="breadcrumb">Overview</div>
              <h1>Home</h1>
            </div>
          </div>

          <section className="cards" aria-label="System status">
            <div className="card">
              <div className="card-label">API</div>
              <div className="card-value">{ready.isLoading ? '…' : up ? 'Online' : 'Offline'}</div>
              <div className="card-note">Readiness check</div>
            </div>
            <div className="card">
              <div className="card-label">Database</div>
              <div className="card-value">{up ? 'Connected' : ready.isLoading ? '…' : 'Unavailable'}</div>
              <div className="card-note">PostgreSQL</div>
            </div>
            <div className="card">
              <div className="card-label">Version</div>
              <div className="card-value">0.0.1</div>
              <div className="card-note">Foundation build</div>
            </div>
            <div className="card">
              <div className="card-label">Licensed modules</div>
              <div className="card-value">—</div>
              <div className="card-note">Licensing arrives in Phase 1</div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>Implementation progress</h2>
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>Phase</th>
                  <th>Scope</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {PHASES.map((p) => (
                  <tr key={p.id}>
                    <td className="mono">{p.id}</td>
                    <td>{p.name}</td>
                    <td>
                      <span className={`badge${p.state !== 'Planned' ? ' badge-active' : ''}`}>{p.state}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
    </>
  );
}
