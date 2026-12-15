import Decimal from 'decimal.js';

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const below1000 = (n: number): string => {
  const h = Math.floor(n / 100), r = n % 100; const parts: string[] = [];
  if (h) parts.push(`${ONES[h]} hundred`);
  if (r) parts.push(r < 20 ? ONES[r]! : TENS[Math.floor(r / 10)]! + (r % 10 ? `-${ONES[r % 10]}` : ''));
  return parts.join(' ');
};
/** "One thousand two hundred thirty-four and 56/100" — the legal-amount line of a check. */
export function amountInWords(amount: string): string {
  const d = new Decimal(amount).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
  if (d.isNeg() || d.gte('1e12')) throw new Error('Amount out of range for a check');
  let n = d.trunc().toNumber(); const cents = d.minus(d.trunc()).times(100).toFixed(0).padStart(2, '0');
  if (n === 0) return `Zero and ${cents}/100`;
  const parts: string[] = [];
  for (const [size, name] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']] as const) { if (n >= size) { parts.push(`${below1000(Math.floor(n / size))} ${name}`); n %= size; } }
  if (n) parts.push(below1000(n));
  const s = parts.join(' ');
  return `${s[0]!.toUpperCase()}${s.slice(1)} and ${cents}/100`;
}

export interface PositiveRow { accountNumber: string; checkNumber: number; issueDate: string; amount: string; payee: string; voided: boolean }
const q = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** Generic positive-pay issue file (account, check, date, amount, payee, I/V). Banks usually need a column mapping; this is the neutral layout. */
export function positivePayCsv(rows: PositiveRow[]): string {
  return ['AccountNumber,CheckNumber,IssueDate,Amount,Payee,Type', ...rows.map((r) => [r.accountNumber, String(r.checkNumber), r.issueDate, new Decimal(r.amount).toFixed(2), q(r.payee), r.voided ? 'V' : 'I'].join(','))].join('\r\n') + '\r\n';
}

/** Default reporting threshold for 1099-NEC/MISC: $600 up to 2025 and $2,000 from payments made in 2026. Configurable per run. */
export const threshold1099 = (year: number) => (year >= 2026 ? '2000' : '600');

export interface PaidItem { supplierId: string; amount: string; docTotal: string; docWithholding: string; payDate: string }
/** Amount paid, gross-equivalent and withheld for a payment item (withholding is proportional to the net paid). */
export function withheldShare(i: PaidItem) {
  const net = new Decimal(i.docTotal).minus(i.docWithholding);
  const gross = net.isZero() ? new Decimal(i.amount) : new Decimal(i.amount).times(i.docTotal).div(net);
  return { paid: new Decimal(i.amount), gross: gross.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN), withheld: gross.minus(i.amount).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN) };
}
