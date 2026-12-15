import { useQuery } from '@tanstack/react-query';
import { NAV } from './nav';

interface Ready {
  status: string;
  database: string;
}

function useReady() {
  return useQuery<Ready>({
    queryKey: ['health-ready'],
    queryFn: async () => {
      const res = await fetch('/health/ready');
      if (!res.ok) throw new Error('unavailable');
      return res.json();
    },
    refetchInterval: 15000,
    retry: false,
  });
}

const PHASES = [
  { id: 'Phase 0', name: 'Technical foundations', state: 'In progress' },
  { id: 'Phase 1', name: 'Platform, identity and security', state: 'Planned' },
  { id: 'Phase 2', name: 'Master data', state: 'Planned' },
  { id: 'Phase 3', name: 'General ledger', state: 'Planned' },
  { id: 'Phase 4', name: 'Payables, receivables and banking', state: 'Planned' },
];

export function App() {
  const ready = useReady();
  const up = ready.data?.status === 'ok';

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
                  className={`nav-item${i.id === 'home' ? ' active' : ''}`}
                  disabled={!i.enabled}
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
            <span className="entity">Demo Company, Inc.</span>
            <span className="avatar" aria-label="User">AV</span>
          </div>
        </header>

        <main className="content">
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
              <div className="card-value">0</div>
              <div className="card-note">Available from Phase 1</div>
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
                      <span className={`badge${p.state === 'In progress' ? ' badge-active' : ''}`}>{p.state}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </main>
      </div>
    </div>
  );
}
