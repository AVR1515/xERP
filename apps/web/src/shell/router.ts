import { useSyncExternalStore } from 'react';

/** Hash routes (`#/org`) keep deep links and the back button working without a server-side router. */
export const parseRoute = (hash: string): string => hash.replace(/^#\/?/, '').split(/[/?]/)[0] || 'home';
const subscribe = (cb: () => void) => { window.addEventListener('hashchange', cb); return () => window.removeEventListener('hashchange', cb); };
export const useRoute = () => parseRoute(useSyncExternalStore(subscribe, () => window.location.hash));
export const navigate = (id: string) => { window.location.hash = `#/${id}`; };
