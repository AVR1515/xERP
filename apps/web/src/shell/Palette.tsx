import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import type { Key } from '../i18n/en';
import { matchPalette } from './registry';

export interface PaletteItem { id: string; label: Key; hint?: string }

export function Palette({ items, onPick, onClose }: { items: PaletteItem[]; onPick: (id: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const order = matchPalette(items.map((i) => ({ id: i.id, text: t(i.label) })), q);
  const shown = order.map((id) => items.find((i) => i.id === id)!);

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-label={t('palette.title')} onMouseDown={(e) => e.stopPropagation()}>
        <input ref={ref} value={q} placeholder={t('common.search')} aria-label={t('palette.title')}
          onChange={(e) => { setQ(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(at + 1, shown.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(at - 1, 0)); }
            else if (e.key === 'Enter' && shown[at]) onPick(shown[at].id);
          }} />
        <ul>
          {shown.map((i, n) => (
            <li key={i.id} className={n === at ? 'active' : ''} onMouseEnter={() => setAt(n)} onClick={() => onPick(i.id)}>
              <span>{t(i.label)}</span>{i.hint && <kbd>{i.hint}</kbd>}
            </li>
          ))}
          {shown.length === 0 && <li className="muted">{t('palette.empty')}</li>}
        </ul>
      </div>
    </div>
  );
}

export function ShortcutHelp({ items, onClose }: { items: { label: Key; shortcut: string }[]; onClose: () => void }) {
  const { t } = useI18n();
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="palette help" role="dialog" aria-label={t('shortcuts.title')} onMouseDown={(e) => e.stopPropagation()}>
        <h2>{t('shortcuts.title')}</h2>
        <table className="table"><tbody>
          <tr><td>{t('shortcuts.palette')}</td><td><kbd>Ctrl</kbd> + <kbd>K</kbd></td></tr>
          <tr><td>{t('shortcuts.help')}</td><td><kbd>?</kbd></td></tr>
          {items.map((i) => <tr key={i.shortcut}><td>{t('shortcuts.goTo', { name: t(i.label) })}</td><td><kbd>g</kbd> <kbd>{i.shortcut}</kbd></td></tr>)}
        </tbody></table>
      </div>
    </div>
  );
}
