/** Keyboard model: Ctrl/Cmd+K palette, `?` help, `g` then a letter jumps to a module. */
export type ShortcutAction = { type: 'palette' } | { type: 'help' } | { type: 'goto'; key: string } | null;

export function interpretKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey?: boolean }, pendingG: boolean, typing: boolean): { action: ShortcutAction; pendingG: boolean } {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') return { action: { type: 'palette' }, pendingG: false };
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return { action: null, pendingG: false };
  if (e.key === '?') return { action: { type: 'help' }, pendingG: false };
  if (pendingG && /^[a-z]$/.test(e.key)) return { action: { type: 'goto', key: e.key }, pendingG: false };
  return { action: null, pendingG: e.key === 'g' };
}
