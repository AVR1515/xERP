import { useQuery } from '@tanstack/react-query';
import { request, useSession } from '../api/session';

export const d10 = (v: string | null) => (v ? v.slice(0, 10) : '—');
export const money = (v: string | number) => Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const qty = (v: string | number) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 6 });

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return <div className="modal-backdrop" role="dialog" aria-label={title}><div className="modal" style={wide ? { width: 'min(1040px, 96vw)', maxWidth: 'none', maxHeight: '92vh', overflow: 'auto' } : undefined}><div className="panel-head"><h2>{title}</h2><button className="btn-link" onClick={onClose} aria-label="close">✕</button></div><div style={{ padding: 16 }}>{children}</div></div></div>;
}

export interface Product { id: string; sku: string; name: string; type: string; is_purchasable?: boolean }
export interface Vendor { id: string; code: string; legal_name: string; is_supplier: boolean }
export function useProducts() {
  const { companyId } = useSession();
  return useQuery({ queryKey: ['proc-products', companyId], enabled: !!companyId, queryFn: () => request<Product[]>('GET', '/api/v1/catalog/products') });
}
export function useVendors() {
  const { companyId } = useSession();
  const q = useQuery({ queryKey: ['proc-vendors', companyId], enabled: !!companyId, queryFn: () => request<Vendor[]>('GET', '/api/v1/parties') });
  return { ...q, data: (q.data ?? []).filter((v) => v.is_supplier) };
}
export const STATUS_KEY = (prefix: string, s: string) => `${prefix}.${s}`;
