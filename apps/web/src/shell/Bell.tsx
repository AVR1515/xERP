import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from '../api/session';
import { useI18n } from '../i18n';

interface Notifications { unread: number; items: { id: string; title: string; body: string | null; created_at: string; read_at: string | null }[] }

export function Bell() {
  const { t, dateTime } = useI18n();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => request<Notifications>('GET', '/api/v1/notifications?limit=20'), refetchInterval: 30_000 });
  const markAll = async () => { await request('POST', '/api/v1/notifications/read', { ids: 'all' }); await qc.invalidateQueries({ queryKey: ['notifications'] }); };
  const unread = q.data?.unread ?? 0;
  return (
    <div className="bell">
      <button className="btn btn-link" aria-label={t('notifications.title')} onClick={() => setOpen(!open)}>
        {t('notifications.title')}{unread > 0 && <span className="bell-count">{unread}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label={t('notifications.title')}>
          <div className="bell-head"><strong>{t('notifications.title')}</strong>{unread > 0 && <button className="btn btn-link" onClick={() => void markAll()}>{t('notifications.markAll')}</button>}</div>
          {q.data?.items.length ? q.data.items.map((n) => (
            <div key={n.id} className={`bell-item${n.read_at ? '' : ' unread'}`}><div>{n.title}</div>{n.body && <div className="muted">{n.body}</div>}<div className="muted">{dateTime(n.created_at)}</div></div>
          )) : <div className="bell-empty muted">{t('notifications.empty')}</div>}
        </div>
      )}
    </div>
  );
}
