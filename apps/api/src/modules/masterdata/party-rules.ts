export type TaxIdType = 'ein' | 'ssn' | 'other';

const digits = (s: string) => s.replace(/\D/g, '');

/** Validates and normalises a tax ID. EIN `NN-NNNNNNN`, SSN/ITIN `NNN-NN-NNNN`; `other` is free text (foreign IDs). */
export function normalizeTaxId(type: TaxIdType, raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const v = raw.trim();
  if (type === 'ein') {
    const d = digits(v);
    return /^\d{9}$/.test(d) && /^[\d-]+$/.test(v) ? { ok: true, value: `${d.slice(0, 2)}-${d.slice(2)}` } : { ok: false, error: 'EIN must be 9 digits (NN-NNNNNNN)' };
  }
  if (type === 'ssn') {
    const d = digits(v);
    if (!/^\d{9}$/.test(d) || !/^[\d-]+$/.test(v)) return { ok: false, error: 'SSN/ITIN must be 9 digits (NNN-NN-NNNN)' };
    if (d.startsWith('000') || d.startsWith('666') || d.slice(3, 5) === '00' || d.slice(5) === '0000') return { ok: false, error: 'SSN is not a valid number' };
    return { ok: true, value: `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` };
  }
  return v.length >= 3 && v.length <= 30 ? { ok: true, value: v } : { ok: false, error: 'Tax ID must be 3–30 characters' };
}

export const lastFour = (s: string) => s.replace(/[^A-Za-z0-9]/g, '').slice(-4);

export function maskTaxId(type: TaxIdType | null, last4: string | null): string | null {
  if (!last4) return null;
  return type === 'ein' ? `**-***${last4}` : type === 'ssn' ? `***-**-${last4}` : `****${last4}`;
}

/** US ABA routing number checksum. */
export function validRouting(r: string): boolean {
  if (!/^\d{9}$/.test(r)) return false;
  const d = [...r].map(Number);
  return (3 * (d[0]! + d[3]! + d[6]!) + 7 * (d[1]! + d[4]! + d[7]!) + (d[2]! + d[5]! + d[8]!)) % 10 === 0;
}
