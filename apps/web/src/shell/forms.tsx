import type { ReactNode } from 'react';

/** Labelled form controls with consistent error display, shared by every module's forms. */
interface FieldProps { label: string; error?: string; hint?: string; children: ReactNode }
export function Field({ label, error, hint, children }: FieldProps) {
  return (
    <label className={`field${error ? ' has-error' : ''}`}>
      <span>{label}</span>
      {children}
      {hint && !error && <small className="muted">{hint}</small>}
      {error && <small className="field-error" role="alert">{error}</small>}
    </label>
  );
}

export function TextField({ label, value, onChange, error, hint, type = 'text', required, autoFocus }: { label: string; value: string; onChange: (v: string) => void; error?: string; hint?: string; type?: string; required?: boolean; autoFocus?: boolean }) {
  return <Field label={label} error={error} hint={hint}><input type={type} value={value} required={required} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)} /></Field>;
}

export function SelectField({ label, value, onChange, options, error }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; error?: string }) {
  return <Field label={label} error={error}><select value={value} onChange={(e) => onChange(e.target.value)}>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></Field>;
}

export function CheckField({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {label}</label>;
}

export function FormActions({ children }: { children: ReactNode }) { return <div className="row form-actions">{children}</div>; }
