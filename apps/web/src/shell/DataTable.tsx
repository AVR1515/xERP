import { useMemo, useState } from 'react';
import { useI18n } from '../i18n';
import { applyTable, toCsv, type Column } from './table';

interface Props<T> {
  rows: readonly T[];
  columns: Column<T>[];
  rowKey: (r: T) => string;
  /** File name (without extension) used by Export. */
  exportName?: string;
  pageSize?: number;
  empty?: string;
  onRowClick?: (r: T) => void;
}

/** Sortable, filterable, paginated table with column chooser and CSV export. */
export function DataTable<T>({ rows, columns, rowKey, exportName = 'export', pageSize = 25, empty, onRowClick }: Props<T>) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<{ id: string; dir: 'asc' | 'desc' } | null>(null);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(pageSize);
  const [hidden, setHidden] = useState<Set<string>>(new Set(columns.filter((c) => c.hidden).map((c) => c.id)));
  const [menu, setMenu] = useState(false);
  const visible = useMemo(() => columns.filter((c) => !hidden.has(c.id)), [columns, hidden]);
  const view = applyTable(rows, visible, { search, sort, page, pageSize: size });
  const all = applyTable(rows, visible, { search, sort, page: 1, pageSize: Math.max(rows.length, 1) }).rows;

  const toggleSort = (id: string) => setSort((s) => (s?.id !== id ? { id, dir: 'asc' } : s.dir === 'asc' ? { id, dir: 'desc' } : null));
  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([toCsv(all, visible)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `${exportName}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="datatable">
      <div className="dt-toolbar">
        <input className="dt-search" placeholder={t('table.search')} aria-label={t('table.search')} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <div className="dt-actions">
          <div className="dt-menu">
            <button className="btn btn-small" onClick={() => setMenu(!menu)} aria-expanded={menu}>{t('table.columns')}</button>
            {menu && (
              <div className="dt-menu-panel">
                {columns.map((c) => (
                  <label key={c.id}><input type="checkbox" checked={!hidden.has(c.id)} disabled={!hidden.has(c.id) && visible.length === 1}
                    onChange={() => setHidden((h) => { const n = new Set(h); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })} /> {c.header}</label>
                ))}
              </div>
            )}
          </div>
          <button className="btn btn-small" onClick={exportCsv} disabled={view.total === 0}>{t('table.export')}</button>
        </div>
      </div>
      <table className="table">
        <thead>
          <tr>{visible.map((c) => (
            <th key={c.id} className={c.align === 'right' ? 'num' : ''} aria-sort={sort?.id === c.id ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
              <button className="th-sort" onClick={() => toggleSort(c.id)}>{c.header}{sort?.id === c.id ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button>
            </th>
          ))}</tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={rowKey(r)} className={onRowClick ? 'clickable' : ''} onClick={onRowClick && (() => onRowClick(r))}>
              {visible.map((c) => <td key={c.id} className={c.align === 'right' ? 'num' : ''}>{c.render?.(r) ?? c.format?.(r) ?? String(c.value(r) ?? '')}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {view.total === 0 && <div className="empty">{search ? t('table.noResults') : (empty ?? t('table.empty'))}</div>}
      <div className="dt-footer">
        <span className="muted">{t('table.count', { count: view.total })}</span>
        <div className="dt-pager">
          <select aria-label={t('table.rows')} value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }}>{[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}</select>
          <button className="btn btn-small" disabled={view.page <= 1} onClick={() => setPage(view.page - 1)}>{t('table.prev')}</button>
          <span className="muted">{view.page} / {view.pages}</span>
          <button className="btn btn-small" disabled={view.page >= view.pages} onClick={() => setPage(view.page + 1)}>{t('table.next')}</button>
        </div>
      </div>
    </div>
  );
}
