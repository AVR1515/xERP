import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { CheckField, SelectField, TextField } from '../shell/forms';

type DocType = 'ar_invoice' | 'ar_receipt' | 'ap_check';
type Block = { type: string; [k: string]: unknown };
export interface Design { version: 1; style: { accent: string; font: string; fontSize: number; margin: number; paper: string; zebra: boolean }; logo: string | null; logoHeight: number; blocks: Block[] }
interface Info { design: Design; allowedBlocks: string[]; textFields: string[]; columns: string[]; totalRows: string[] }
type Msg = Parameters<ReturnType<typeof useI18n>['t']>[0];
const k = (s: string) => s as Msg;
const MAX_LOGO = 150_000;
const ONLY_ONE = ['header', 'parties', 'lines', 'totals', 'check', 'stub'];

export function TemplateDesigner({ docType, locale, initial, name, setName, isDefault, setIsDefault, onSave, onSaveNew, onDelete, canSaveNew, saved, error, setError }: {
  docType: DocType; locale: 'en' | 'es'; initial: Design | null; name: string; setName: (v: string) => void; isDefault: boolean; setIsDefault: (v: boolean) => void;
  onSave: (d: Design) => void; onSaveNew: (d: Design) => void; onDelete?: () => void; canSaveNew: boolean; saved: boolean; error: string | null; setError: (m: string | null) => void;
}) {
  const { t } = useI18n(); const { companyId } = useSession();
  const info = useQuery({ queryKey: ['print-design', docType], enabled: !!companyId, queryFn: () => request<Info>('GET', `/api/v1/print/templates/design/${docType}`) });
  const [d, setD] = useState<Design | null>(initial); const [html, setHtml] = useState('');
  useEffect(() => { setD(initial ?? info.data?.design ?? null); }, [initial, info.data]);
  useEffect(() => {
    if (!d) return;
    const h = setTimeout(() => { request<{ html: string }>('POST', '/api/v1/print/templates/preview', { docType, locale, design: d }).then((r) => { setHtml(r.html); setError(null); }).catch((e: Error) => setError(e.message)); }, 350);
    return () => clearTimeout(h);
  }, [d, docType, locale, setError]);
  if (!d || !info.data) return <p className="muted">…</p>;
  const meta = info.data;
  const set = (p: Partial<Design>) => setD({ ...d, ...p });
  const style = (p: Partial<Design['style']>) => set({ style: { ...d.style, ...p } });
  const upd = (i: number, p: Partial<Block>) => set({ blocks: d.blocks.map((b, j) => (j === i ? { ...b, ...p } : b)) });
  const move = (i: number, dir: -1 | 1) => { const j = i + dir; if (j < 0 || j >= d.blocks.length) return; const bl = [...d.blocks]; [bl[i], bl[j]] = [bl[j]!, bl[i]!]; set({ blocks: bl }); };
  const remove = (i: number) => set({ blocks: d.blocks.filter((_, j) => j !== i) });
  const defaults: Record<string, Block> = {
    header: { type: 'header', showLogo: true, showCompanyLine: true, align: 'split' }, parties: { type: 'parties', showDetails: true }, lines: { type: 'lines', columns: meta.columns }, totals: { type: 'totals', rows: meta.totalRows },
    text: { type: 'text', text: '', align: 'left', size: 'normal', bold: false }, spacer: { type: 'spacer', height: 16 }, check: { type: 'check' }, stub: { type: 'stub' }, footer: { type: 'footer', text: '' },
  };
  const addable = meta.allowedBlocks.filter((b) => !ONLY_ONE.includes(b) || !d.blocks.some((x) => x.type === b));
  const logo = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_LOGO) { setError(t('dz.logoTooBig')); return; }
    const r = new FileReader(); r.onload = () => set({ logo: String(r.result) }); r.readAsDataURL(f);
  };

  const editor = (b: Block, i: number) => {
    const cols = b.columns as string[] | undefined; const rows = b.rows as string[] | undefined;
    return (
      <div className="muted small" style={{ padding: '6px 0 2px' }}>
        {b.type === 'header' && <><CheckField label={t('dz.showLogo')} checked={!!b.showLogo} onChange={(v) => upd(i, { showLogo: v })} /><CheckField label={t('dz.showCompanyLine')} checked={!!b.showCompanyLine} onChange={(v) => upd(i, { showCompanyLine: v })} /><SelectField label={t('dz.align')} value={String(b.align)} onChange={(v) => upd(i, { align: v })} options={[{ value: 'split', label: t('dz.split') }, { value: 'center', label: t('dz.center') }]} /></>}
        {b.type === 'parties' && <CheckField label={t('dz.showDetails')} checked={!!b.showDetails} onChange={(v) => upd(i, { showDetails: v })} />}
        {b.type === 'lines' && meta.columns.map((c) => <CheckField key={c} label={t(k(`dz.col.${c}`))} checked={!!cols?.includes(c)} onChange={() => { const n = meta.columns.filter((x) => (x === c ? !cols?.includes(c) : cols?.includes(x))); if (n.length) upd(i, { columns: n }); }} />)}
        {b.type === 'totals' && meta.totalRows.map((c) => <CheckField key={c} label={t(k(`dz.row.${c}`))} checked={!!rows?.includes(c)} onChange={() => { if (c === 'total') return; upd(i, { rows: meta.totalRows.filter((x) => (x === c ? !rows?.includes(c) : rows?.includes(x))) }); }} />)}
        {(b.type === 'text' || b.type === 'footer') && <>
          <label className="field"><span className="field-label">{t('dz.text')}</span><textarea className="code-area" rows={3} value={String(b.text ?? '')} onChange={(e) => upd(i, { text: e.target.value })} /></label>
          <div style={{ fontSize: 11 }}>{t('dz.fields')}: {meta.textFields.map((f) => <button key={f} className="btn-link" onClick={() => upd(i, { text: `${String(b.text ?? '')}{{${f}}}` })}>{`{{${f}}}`} </button>)}</div>
        </>}
        {b.type === 'text' && <div style={{ display: 'flex', gap: 8 }}>
          <SelectField label={t('dz.align')} value={String(b.align)} onChange={(v) => upd(i, { align: v })} options={['left', 'center', 'right'].map((v) => ({ value: v, label: t(k(`dz.a.${v}`)) }))} />
          <SelectField label={t('dz.size')} value={String(b.size)} onChange={(v) => upd(i, { size: v })} options={['small', 'normal', 'large'].map((v) => ({ value: v, label: t(k(`dz.s.${v}`)) }))} />
          <CheckField label={t('dz.bold')} checked={!!b.bold} onChange={(v) => upd(i, { bold: v })} /></div>}
        {b.type === 'spacer' && <TextField label={t('dz.height')} type="number" value={String(b.height)} onChange={(v) => upd(i, { height: Math.max(4, Math.min(60, Number(v) || 16)) })} />}
      </div>
    );
  };

  return (
    <div className="tpl-grid">
      <section className="panel">
        <div className="panel-head"><h2>{t('dz.title')}</h2></div>
        <div style={{ padding: 16 }}>
          <TextField label={t('org.col.name')} value={name} onChange={setName} />
          <div className="panel-head" style={{ padding: 0, marginTop: 8 }}><h2 style={{ fontSize: 13 }}>{t('dz.blocks')}</h2></div>
          {d.blocks.map((b, i) => (
            <details key={`${b.type}-${i}`} className="panel" style={{ margin: '6px 0', padding: '6px 10px' }}>
              <summary style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}>
                <strong style={{ flex: 1 }}>{i + 1}. {t(k(`dz.block.${b.type}`))}</strong>
                <button className="btn btn-small" aria-label={t('dz.up')} disabled={i === 0} onClick={(e) => { e.preventDefault(); move(i, -1); }}>↑</button>
                <button className="btn btn-small" aria-label={t('dz.down')} disabled={i === d.blocks.length - 1} onClick={(e) => { e.preventDefault(); move(i, 1); }}>↓</button>
                <button className="btn btn-small" aria-label={t('print.delete')} onClick={(e) => { e.preventDefault(); remove(i); }}>✕</button>
              </summary>
              {editor(b, i)}
            </details>
          ))}
          {!!addable.length && <SelectField label={t('dz.add')} value="" onChange={(v) => v && set({ blocks: [...d.blocks, structuredClone(defaults[v]!)] })} options={[{ value: '', label: '—' }, ...addable.map((v) => ({ value: v, label: t(k(`dz.block.${v}`)) }))]} />}

          <div className="panel-head" style={{ padding: 0, marginTop: 12 }}><h2 style={{ fontSize: 13 }}>{t('dz.style')}</h2></div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <label className="field"><span className="field-label">{t('dz.accent')}</span><input type="color" value={d.style.accent} onChange={(e) => style({ accent: e.target.value })} /></label>
            <SelectField label={t('dz.font')} value={d.style.font} onChange={(v) => style({ font: v })} options={['sans', 'serif', 'mono'].map((v) => ({ value: v, label: t(k(`dz.f.${v}`)) }))} />
            <TextField label={t('dz.fontSize')} type="number" value={String(d.style.fontSize)} onChange={(v) => style({ fontSize: Math.max(9, Math.min(16, Number(v) || 12)) })} />
            <TextField label={t('dz.margin')} type="number" value={String(d.style.margin)} onChange={(v) => style({ margin: Math.max(6, Math.min(30, Math.round(Number(v)) || 14)) })} />
            <SelectField label={t('dz.paper')} value={d.style.paper} onChange={(v) => style({ paper: v })} options={[{ value: 'letter', label: 'Letter' }, { value: 'a4', label: 'A4' }]} />
          </div>
          <CheckField label={t('dz.zebra')} checked={d.style.zebra} onChange={(v) => style({ zebra: v })} />
          {docType !== 'ap_check' && <div style={{ margin: '8px 0' }}>
            <span className="field-label">{t('dz.logo')}</span>{' '}
            <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(e) => logo(e.target.files?.[0])} />
            {d.logo && <><img src={d.logo} alt="" style={{ height: 32, marginLeft: 8, verticalAlign: 'middle' }} /> <button className="btn-link" onClick={() => set({ logo: null })}>{t('dz.removeLogo')}</button></>}
          </div>}
          <CheckField label={t('print.makeDefault')} checked={isDefault} onChange={setIsDefault} />
          {error && <p className="field-error" role="alert">{error}</p>}{saved && <p className="muted">{t('print.saved')}</p>}
          <div className="row form-actions">
            <button className="btn btn-primary" onClick={() => onSave(d)}>{canSaveNew ? t('print.save') : t('print.saveNew')}</button>
            {canSaveNew && <button className="btn" onClick={() => onSaveNew(d)}>{t('print.saveAsNew')}</button>}
            {onDelete && <button className="btn-link" onClick={onDelete}>{t('print.delete')}</button>}
          </div>
        </div>
      </section>
      <section className="panel">
        <div className="panel-head"><h2>{t('print.preview')}</h2></div>
        <iframe title="preview" className="preview-frame" sandbox="" srcDoc={html} />
      </section>
    </div>
  );
}
