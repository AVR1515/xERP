import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { useI18n } from '../i18n';
import type { Key } from '../i18n/en';
import { defineModule } from '../shell/module';

const PHASES: { n: number; scope: Key; state: Key }[] = [
  { n: 0, scope: 'home.p0', state: 'home.state.complete' },
  { n: 1, scope: 'home.p1', state: 'home.state.inProgress' },
  { n: 2, scope: 'home.p2', state: 'home.state.planned' },
  { n: 3, scope: 'home.p3', state: 'home.state.planned' },
  { n: 4, scope: 'home.p4', state: 'home.state.planned' },
];

function Home() {
  const { t } = useI18n();
  const ready = useQuery({
    queryKey: ['health-ready'],
    queryFn: async () => { const { data, error } = await api.GET('/health/ready'); if (error || !data) throw new Error('unavailable'); return data; },
    refetchInterval: 15000, retry: false,
  });
  const up = ready.data?.status === 'ok';
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.overview')}</div><h1>{t('home.title')}</h1></div></div>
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
          <tbody>{PHASES.map((p) => (
            <tr key={p.n}><td className="mono">{t('home.phase', { n: p.n })}</td><td>{t(p.scope)}</td>
              <td><span className={`badge${p.state !== 'home.state.planned' ? ' badge-active' : ''}`}>{t(p.state)}</span></td></tr>
          ))}</tbody>
        </table>
      </section>
    </>
  );
}

export default defineModule({ id: 'home', group: 'overview', label: 'nav.home', shortcut: 'h', component: Home });
