import Decimal from 'decimal.js';

export type Symbology = 'ean13' | 'upca' | 'code128';

/** GS1 check digit over all but the last digit. */
function gs1Valid(code: string): boolean {
  const d = [...code].map(Number);
  const check = d.pop()!;
  const sum = d.reverse().reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === check;
}

export function validateBarcode(code: string, s: Symbology): string | null {
  if (s === 'ean13') return /^\d{13}$/.test(code) && gs1Valid(code) ? null : 'EAN-13 must be 13 digits with a valid check digit';
  if (s === 'upca') return /^\d{12}$/.test(code) && gs1Valid(code) ? null : 'UPC-A must be 12 digits with a valid check digit';
  return /^[\x20-\x7e]{1,48}$/.test(code) ? null : 'Code 128 allows 1–48 printable ASCII characters';
}

/** Variant attribute selection must use exactly the product's variant attributes and allowed options. */
export function validateVariantAttrs(required: string[], defs: Map<string, string[]>, attrs: Record<string, string>): string | null {
  const keys = Object.keys(attrs);
  if (keys.length !== required.length || !required.every((k) => k in attrs)) return `Variant must set exactly: ${required.join(', ') || '(none — product has no variant attributes)'}`;
  for (const k of keys) if (!defs.get(k)?.includes(attrs[k]!)) return `"${attrs[k]}" is not an allowed option of attribute "${k}"`;
  return null;
}

export interface UomNode { id: string; baseId: string | null; factor: string }

/** Quantity of one unit expressed in its root unit, or null when the chain is broken/cyclic. */
function toRoot(units: Map<string, UomNode>, id: string): { root: string; factor: Decimal } | null {
  let cur = units.get(id);
  let f = new Decimal(1);
  for (let hops = 0; cur && hops < 10; hops++) {
    if (!cur.baseId) return { root: cur.id, factor: f };
    f = f.mul(cur.factor);
    cur = units.get(cur.baseId);
  }
  return null;
}

/** Converts between units of the same family (e.g. DOZ → EA). Product packaging overrides add `product` factors to the product's base unit. */
export function convertQty(qty: string, from: string, to: string, units: Map<string, UomNode>, product?: { baseUomId: string; packs: Map<string, string> }): string {
  const asBase = (id: string): { root: string; factor: Decimal } | null => {
    const pack = product?.packs.get(id);
    if (pack && product) { const b = toRoot(units, product.baseUomId); return b && { root: b.root, factor: new Decimal(pack).mul(b.factor) }; }
    return toRoot(units, id);
  };
  const a = asBase(from), b = asBase(to);
  if (!a || !b || a.root !== b.root) throw new Error('Units are not convertible');
  return new Decimal(qty).mul(a.factor).div(b.factor).toDecimalPlaces(10, Decimal.ROUND_HALF_EVEN).toString();
}
