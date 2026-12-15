import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { DataTable } from '../shell/DataTable';
import { FormActions, SelectField, TextField } from '../shell/forms';
import type { Column } from '../shell/table';

interface Product { id: string; sku: string; name: string; type: string; category: string | null; uom: string; status: string; variants: number }
interface Uom { id: string; code: string; name: string }
interface Category { id: string; code: string; name: string }

export function Products() {
  const { t } = useI18n();
  const { companyId, me } = useSession();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const list = useQuery({ queryKey: ['products', companyId], enabled: !!companyId, queryFn: () => request<Product[]>('GET', '/api/v1/catalog/products') });
  const cols: Column<Product>[] = [
    { id: 'sku', header: 'SKU', value: (p) => p.sku },
    { id: 'name', header: t('org.col.name'), value: (p) => p.name },
    { id: 'type', header: t('products.type'), value: (p) => p.type, format: (p) => t(`products.type.${p.type}` as 'products.type.goods') },
    { id: 'cat', header: t('products.category'), value: (p) => p.category },
    { id: 'uom', header: t('products.uom'), value: (p) => p.uom },
    { id: 'variants', header: t('products.variants'), value: (p) => p.variants, align: 'right' },
    { id: 'status', header: t('users.col.status'), value: (p) => p.status, format: (p) => t(p.status === 'active' ? 'common.status.active' : 'common.status.inactive') },
  ];
  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.masterdata')}</div><h1>{t('products.title')}</h1></div>
        {me?.permissions.includes('md.catalog.manage') && <button className="btn btn-primary" onClick={() => setCreating(true)}>{t('products.new')}</button>}</div>
      <div className={creating ? 'split' : ''}>
        <section className="panel"><DataTable rows={list.data ?? []} columns={cols} rowKey={(p) => p.id} exportName="products" /></section>
        {creating && <Create onCancel={() => setCreating(false)} onDone={() => { setCreating(false); void qc.invalidateQueries({ queryKey: ['products'] }); }} />}
      </div>
    </>
  );
}

function Create({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { t } = useI18n();
  const uoms = useQuery({ queryKey: ['uoms'], queryFn: () => request<Uom[]>('GET', '/api/v1/catalog/uoms') });
  const cats = useQuery({ queryKey: ['cats'], queryFn: () => request<Category[]>('GET', '/api/v1/catalog/categories') });
  const [f, setF] = useState({ sku: '', name: '', type: 'goods', baseUomId: '', categoryId: '' });
  const [err, setErr] = useState<string | null>(null);
  const uom = f.baseUomId || uoms.data?.[0]?.id || '';
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    try { await request('POST', '/api/v1/catalog/products', { sku: f.sku, name: f.name, type: f.type, baseUomId: uom, categoryId: f.categoryId || null }); onDone(); } catch (x) { setErr((x as Error).message); }
  };
  return (
    <form className="panel side" onSubmit={submit}>
      <div className="panel-head"><h2>{t('products.new')}</h2></div>
      <div className="panel-body">
        <TextField label="SKU" value={f.sku} onChange={(v) => setF({ ...f, sku: v })} required autoFocus />
        <TextField label={t('org.col.name')} value={f.name} onChange={(v) => setF({ ...f, name: v })} required />
        <SelectField label={t('products.type')} value={f.type} onChange={(v) => setF({ ...f, type: v })} options={['goods', 'service', 'non_stock'].map((x) => ({ value: x, label: t(`products.type.${x}` as 'products.type.goods') }))} />
        <SelectField label={t('products.uom')} value={uom} onChange={(v) => setF({ ...f, baseUomId: v })} options={(uoms.data ?? []).map((u) => ({ value: u.id, label: `${u.code} — ${u.name}` }))} />
        <SelectField label={t('products.category')} value={f.categoryId} onChange={(v) => setF({ ...f, categoryId: v })} options={[{ value: '', label: t('common.none') }, ...(cats.data ?? []).map((c) => ({ value: c.id, label: c.name }))]} />
        {err && <div className="form-error" role="alert">{err}</div>}
        <FormActions><button className="btn btn-primary">{t('common.create')}</button><button type="button" className="btn" onClick={onCancel}>{t('security.cancel')}</button></FormActions>
      </div>
    </form>
  );
}
