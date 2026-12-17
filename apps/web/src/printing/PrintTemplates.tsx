import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { request, useSession } from '../api/session';
import { useI18n } from '../i18n';
import { CheckField, SelectField, TextField } from '../shell/forms';
import { type Design, TemplateDesigner } from './TemplateDesigner';

type DocType = 'ar_invoice' | 'ar_receipt' | 'ap_check';
interface Tpl { id: string; docType: DocType; name: string; locale: 'en' | 'es'; source: string; css: string; design: Design | null; isDefault: boolean; version: number }
interface Builtin { source: string; css: string; variables: string[] }

const SYNTAX = '{{field}}  {{money amount}}  {{date value}}  {{number value}}  {{#each list}}…{{/each}}  {{#if field}}…{{else}}…{{/if}}  {{@number}}';

export function PrintTemplates() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { companyId } = useSession();
  const [docType, setDocType] = useState<DocType>('ar_invoice');
  const [locale, setLocale] = useState<'en' | 'es'>('en');
  const [sel, setSel] = useState<string>('builtin');
  const [name, setName] = useState(''); const [source, setSource] = useState(''); const [css, setCss] = useState(''); const [isDefault, setIsDefault] = useState(false);
  const [mode, setMode] = useState<'visual' | 'html'>('visual'); const [html, setHtml] = useState(''); const [error, setError] = useState<string | null>(null); const [saved, setSaved] = useState(false);
  const list = useQuery({ queryKey: ['print-templates', companyId, docType], enabled: !!companyId, queryFn: () => request<Tpl[]>('GET', `/api/v1/print/templates?docType=${docType}`) });
  const builtin = useQuery({ queryKey: ['print-builtin', docType, locale], enabled: !!companyId, queryFn: () => request<Builtin>('GET', `/api/v1/print/templates/builtin/${docType}?locale=${locale}`) });
  const mine = (list.data ?? []).filter((x) => x.locale === locale);
  const current = mine.find((x) => x.id === sel);

  useEffect(() => {
    if (current) { setName(current.name); setSource(current.source); setCss(current.css); setIsDefault(current.isDefault); }
    else if (builtin.data) { setName(''); setSource(builtin.data.source); setCss(builtin.data.css); setIsDefault(false); }
    setError(null); setSaved(false);
    setMode(current && !current.design ? 'html' : 'visual');
  }, [current?.id, current?.version, builtin.data, sel]);

  useEffect(() => {
    if (!source || mode !== 'html') return;
    const h = setTimeout(() => { request<{ html: string }>('POST', '/api/v1/print/templates/preview', { docType, locale, source, css }).then((r) => { setHtml(r.html); setError(null); }).catch((e: Error) => setError(e.message)); }, 350);
    return () => clearTimeout(h);
  }, [source, css, docType, locale, mode]);

  const refresh = () => qc.invalidateQueries({ queryKey: ['print-templates'] });
  const save = async (asNew: boolean, design?: Design) => {
    setError(null); setSaved(false);
    try {
      const body = { docType, locale, name: name.trim() || t('print.untitled'), ...(design ? { design } : { source, css }), isDefault };
      const r = asNew || !current ? await request<Tpl>('POST', '/api/v1/print/templates', body) : await request<Tpl>('PUT', `/api/v1/print/templates/${current.id}`, { ...body, version: current.version });
      await refresh(); setSel(r.id); setSaved(true);
    } catch (e) { setError((e as Error).message); }
  };
  const remove = async () => { if (!current) return; try { await request('DELETE', `/api/v1/print/templates/${current.id}`); await refresh(); setSel('builtin'); } catch (e) { setError((e as Error).message); } };
  const types: { value: DocType; label: string }[] = [{ value: 'ar_invoice', label: t('print.type.ar_invoice') }, { value: 'ar_receipt', label: t('print.type.ar_receipt') }, { value: 'ap_check', label: t('print.type.ap_check') }];

  return (
    <>
      <div className="page-head"><div><div className="breadcrumb">{t('nav.finance')}</div><h1>{t('nav.printTemplates')}</h1></div></div>
      <div className="data-toolbar">
        <SelectField label={t('print.docType')} value={docType} onChange={(v) => { setDocType(v as DocType); setSel('builtin'); }} options={types} />
        <SelectField label={t('print.language')} value={locale} onChange={(v) => { setLocale(v as 'en' | 'es'); setSel('builtin'); }} options={[{ value: 'en', label: 'English' }, { value: 'es', label: 'Español' }]} />
        <SelectField label={t('print.template')} value={current ? sel : 'builtin'} onChange={setSel} options={[{ value: 'builtin', label: t('print.builtin') }, ...mine.map((x) => ({ value: x.id, label: `${x.name}${x.isDefault ? ' ★' : ''}` }))]} />
      </div>
      <div className="tabs">{(['visual', 'html'] as const).map((m) => <button key={m} className={`tab${mode === m ? ' active' : ''}`} onClick={() => setMode(m)}>{t(m === 'visual' ? 'dz.modeVisual' : 'dz.modeHtml')}</button>)}</div>
      {mode === 'visual' && <>
        {current && !current.design && <p className="muted">{t('dz.replacesHtml')}</p>}
        <TemplateDesigner docType={docType} locale={locale} initial={current?.design ?? null} name={name} setName={setName} isDefault={isDefault} setIsDefault={setIsDefault}
          onSave={(d) => void save(false, d)} onSaveNew={(d) => void save(true, d)} onDelete={current ? () => void remove() : undefined} canSaveNew={!!current} saved={saved} error={error} setError={setError} />
      </>}
      {mode === 'html' && <div className="tpl-grid">
        <section className="panel">
          <div className="panel-head"><h2>{t('print.editor')}</h2></div>
          <div style={{ padding: 16 }}>
            <TextField label={t('org.col.name')} value={name} onChange={setName} />
            <label className="field"><span className="field-label">{t('print.source')}</span><textarea className="code-area" rows={16} value={source} onChange={(e) => setSource(e.target.value)} spellCheck={false} /></label>
            <label className="field"><span className="field-label">{t('print.css')}</span><textarea className="code-area" rows={5} value={css} onChange={(e) => setCss(e.target.value)} spellCheck={false} /></label>
            <CheckField label={t('print.makeDefault')} checked={isDefault} onChange={setIsDefault} />
            {error && <p className="field-error" role="alert">{error}</p>}{saved && <p className="muted">{t('print.saved')}</p>}
            <div className="row form-actions">
              <button className="btn btn-primary" onClick={() => save(false)}>{current ? t('print.save') : t('print.saveNew')}</button>
              {current && <button className="btn" onClick={() => save(true)}>{t('print.saveAsNew')}</button>}
              {current && <button className="btn-link" onClick={remove}>{t('print.delete')}</button>}
            </div>
            {builtin.data && <details className="muted small" style={{ marginTop: 12 }}><summary>{t('print.variables')}</summary><ul>{builtin.data.variables.map((v) => <li key={v}><code>{v}</code></li>)}</ul><p>{t('print.syntax')}: <code>{SYNTAX}</code></p></details>}
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>{t('print.preview')}</h2><button className="btn btn-small" onClick={() => { const w = window.open('', '_blank'); if (w) { w.document.write(html); w.document.close(); w.focus(); w.print(); } }}>{t('print.print')}</button></div>
          <iframe title="preview" className="preview-frame" sandbox="" srcDoc={html} />
        </section>
      </div>}
    </>
  );
}
