import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';

export type StatementFormat = 'ofx' | 'csv' | 'bai2';
export interface ParsedLine { date: string; description: string; reference: string | null; amount: string; fitid: string | null; type: string | null }
export interface ParsedStatement { format: StatementFormat; currency: string | null; accountHint: string | null; periodStart: string | null; periodEnd: string | null; openingBalance: string | null; closingBalance: string | null; lines: ParsedLine[]; warnings: string[] }
export interface CsvOptions { dateFormat?: 'ymd' | 'mdy' | 'dmy'; delimiter?: string; dateColumn?: string; descriptionColumn?: string; amountColumn?: string; debitColumn?: string; creditColumn?: string; referenceColumn?: string; balanceColumn?: string; invertSign?: boolean }

export class ParseError extends Error {}
const money = (s: string, ctx: string) => {
  const t = s.trim().replace(/[$,\s]/g, '').replace(/^\((.*)\)$/, '-$1');
  if (!/^[+-]?\d+(\.\d+)?$/.test(t)) throw new ParseError(`${ctx}: "${s}" is not a valid amount`);
  return new Decimal(t);
};
const iso = (y: string, m: string, d: string, ctx: string) => {
  const s = `${y.padStart(4, '0')}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`; const dt = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== s) throw new ParseError(`${ctx}: "${s}" is not a valid date`);
  return s;
};
const clean = (s: string | undefined | null) => (s ?? '').replace(/\s+/g, ' ').trim();

// ---- OFX / QFX (SGML 1.x and XML 2.x) ----------------------------------------------------------
const tag = (block: string, name: string) => { const m = new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(block); return m ? decode(m[1]!.trim()) : null; };
const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const ofxDate = (v: string | null, ctx: string) => { const m = /^(\d{4})(\d{2})(\d{2})/.exec(v ?? ''); if (!m) throw new ParseError(`${ctx}: invalid date "${v ?? ''}"`); return iso(m[1]!, m[2]!, m[3]!, ctx); };

export function parseOfx(text: string): ParsedStatement {
  if (!/<OFX>/i.test(text)) throw new ParseError('Not an OFX file (no <OFX> element)');
  const warnings: string[] = [];
  const lines: ParsedLine[] = [];
  const blocks = text.match(/<STMTTRN>[\s\S]*?(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>|$)/gi) ?? [];
  blocks.forEach((b, i) => {
    const ctx = `Transaction ${i + 1}`;
    const amt = tag(b, 'TRNAMT'); if (amt === null) throw new ParseError(`${ctx}: missing TRNAMT`);
    const name = clean(tag(b, 'NAME')); const memo = clean(tag(b, 'MEMO')); const check = tag(b, 'CHECKNUM');
    lines.push({ date: ofxDate(tag(b, 'DTPOSTED'), ctx), description: clean([name, memo && memo !== name ? memo : ''].filter(Boolean).join(' - ')) || clean(tag(b, 'TRNTYPE')), reference: check ?? tag(b, 'REFNUM'), amount: money(amt, ctx).toFixed(), fitid: tag(b, 'FITID'), type: tag(b, 'TRNTYPE') });
  });
  if (!lines.length) warnings.push('The file has no transactions');
  const ledger = /<LEDGERBAL>[\s\S]*?(?=<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>|$)/i.exec(text)?.[0] ?? '';
  const closing = tag(ledger, 'BALAMT');
  const start = tag(text, 'DTSTART'); const end = tag(text, 'DTEND');
  const dates = lines.map((l) => l.date).sort();
  return { format: 'ofx', currency: tag(text, 'CURDEF')?.toUpperCase() ?? null, accountHint: tag(text, 'ACCTID'), periodStart: start ? ofxDate(start, 'DTSTART') : (dates[0] ?? null), periodEnd: end ? ofxDate(end, 'DTEND') : (dates[dates.length - 1] ?? null), openingBalance: null, closingBalance: closing ? money(closing, 'LEDGERBAL').toFixed() : null, lines, warnings };
}

// ---- CSV ------------------------------------------------------------------------------------------
export function splitCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === delimiter) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); if (row.some((x) => x.trim() !== '')) rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (q) throw new ParseError('Unterminated quoted field');
  row.push(cur); if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}
const HEADERS = {
  date: ['date', 'posted date', 'posting date', 'transaction date', 'fecha'],
  description: ['description', 'details', 'memo', 'payee', 'narrative', 'descripcion', 'descripción'],
  amount: ['amount', 'monto', 'importe'], debit: ['debit', 'debits', 'withdrawal', 'withdrawals', 'debito', 'débito'], credit: ['credit', 'credits', 'deposit', 'deposits', 'credito', 'crédito'],
  reference: ['reference', 'ref', 'check number', 'check no', 'check #', 'cheque', 'referencia'], balance: ['balance', 'running balance', 'saldo'],
};
function csvDate(v: string, f: 'ymd' | 'mdy' | 'dmy', ctx: string) {
  const t = v.trim(); let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(t);
  if (m) return iso(m[1]!, m[2]!, m[3]!, ctx);
  m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{2}|\d{4})$/.exec(t);
  if (!m) throw new ParseError(`${ctx}: unrecognised date "${v}"`);
  const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
  return f === 'dmy' ? iso(y, m[2]!, m[1]!, ctx) : iso(y, m[1]!, m[2]!, ctx);
}
export function parseCsv(text: string, o: CsvOptions = {}): ParsedStatement {
  const first = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const delimiter = o.delimiter ?? ([',', ';', '\t', '|'].map((d) => [d, first.split(d).length] as const).sort((a, b) => b[1] - a[1])[0]![0]);
  const rows = splitCsv(text.replace(/^\uFEFF/, ''), delimiter);
  if (rows.length < 2) throw new ParseError('The CSV needs a header row and at least one transaction');
  const head = rows[0]!.map((h) => h.trim().toLowerCase());
  const find = (explicit: string | undefined, names: string[]) => { if (explicit) { const i = head.indexOf(explicit.trim().toLowerCase()); if (i < 0) throw new ParseError(`Column "${explicit}" not found`); return i; } return head.findIndex((h) => names.includes(h)); };
  const cDate = find(o.dateColumn, HEADERS.date), cDesc = find(o.descriptionColumn, HEADERS.description), cAmt = find(o.amountColumn, HEADERS.amount);
  const cDeb = find(o.debitColumn, HEADERS.debit), cCre = find(o.creditColumn, HEADERS.credit), cRef = find(o.referenceColumn, HEADERS.reference), cBal = find(o.balanceColumn, HEADERS.balance);
  if (cDate < 0) throw new ParseError('No date column found (expected a header such as "Date")');
  if (cAmt < 0 && cDeb < 0 && cCre < 0) throw new ParseError('No amount column found (expected "Amount" or "Debit"/"Credit")');
  const f = o.dateFormat ?? 'mdy'; const lines: ParsedLine[] = []; let lastBal: string | null = null;
  rows.slice(1).forEach((r, i) => {
    const ctx = `Row ${i + 2}`; const cell = (c: number) => (c >= 0 ? (r[c] ?? '').trim() : '');
    let amount: Decimal;
    if (cAmt >= 0 && cell(cAmt) !== '') amount = money(cell(cAmt), ctx);
    else { const d = cell(cDeb), c = cell(cCre); if (d === '' && c === '') throw new ParseError(`${ctx}: no amount`); amount = (c ? money(c, ctx).abs() : new Decimal(0)).minus(d ? money(d, ctx).abs() : 0); }
    if (o.invertSign) amount = amount.neg();
    lines.push({ date: csvDate(cell(cDate), f, ctx), description: clean(cell(cDesc)), reference: cell(cRef) || null, amount: amount.toFixed(), fitid: null, type: null });
    if (cBal >= 0 && cell(cBal) !== '') lastBal = money(cell(cBal), ctx).toFixed();
  });
  const dates = lines.map((l) => l.date).sort();
  return { format: 'csv', currency: null, accountHint: null, periodStart: dates[0] ?? null, periodEnd: dates[dates.length - 1] ?? null, openingBalance: null, closingBalance: lastBal, lines, warnings: [] };
}

// ---- BAI2 -----------------------------------------------------------------------------------------
const bai2Date = (v: string, ctx: string) => iso(Number(v.slice(0, 2)) < 70 ? `20${v.slice(0, 2)}` : `19${v.slice(0, 2)}`, v.slice(2, 4), v.slice(4, 6), ctx);
export function parseBai2(text: string): ParsedStatement {
  const raw = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean); const recs: string[] = [];
  for (const l of raw) { if (l.startsWith('88,') && recs.length) recs[recs.length - 1] = `${recs[recs.length - 1]!.replace(/\/$/, '')},${l.slice(3)}`; else recs.push(l); }
  if (!recs[0]?.startsWith('01,')) throw new ParseError('Not a BAI2 file (missing file header 01)');
  const warnings: string[] = []; const lines: ParsedLine[] = []; let currency: string | null = null; let account: string | null = null; let asOf = ''; let opening: string | null = null; let closing: string | null = null; let accounts = 0; let sawTrailer = false;
  for (const [n, rec] of recs.entries()) {
    const f = rec.replace(/\/$/, '').split(','); const ctx = `Record ${n + 1}`;
    if (f[0] === '02') asOf = f[4] ? bai2Date(f[4], ctx) : asOf;
    else if (f[0] === '03') {
      accounts++; account = f[1] ?? null; currency = (f[2] || currency || 'USD').toUpperCase();
      for (let i = 3; i + 1 < f.length; i += 4) { const code = f[i]; const amt = f[i + 1]; if (!amt) continue; const v = money(amt, ctx).div(100).toFixed(); if (code === '010') opening = v; if (code === '015') closing = v; }
    } else if (f[0] === '16') {
      const code = Number(f[1]); const amt = f[2]; if (!Number.isInteger(code) || !amt) throw new ParseError(`${ctx}: malformed transaction detail`);
      const credit = code >= 100 && code <= 399, debit = code >= 400 && code <= 699;
      if (!credit && !debit) { warnings.push(`${ctx}: type code ${code} is neither a credit nor a debit; skipped`); continue; }
      const value = money(amt, ctx).div(100); const bank = f[4] || null; const cust = f[5] || null;
      lines.push({ date: asOf || (() => { throw new ParseError(`${ctx}: transaction before an as-of date`); })(), description: clean(f.slice(6).join(',')) || `Type ${code}`, reference: cust || bank, amount: (credit ? value : value.neg()).toFixed(), fitid: null, type: String(code) });
    } else if (f[0] === '99') sawTrailer = true;
  }
  if (!sawTrailer) warnings.push('The file has no file trailer (99)');
  if (accounts > 1) warnings.push('The file contains several accounts; all transactions were imported into one statement');
  const dates = lines.map((l) => l.date).sort();
  return { format: 'bai2', currency, accountHint: account, periodStart: dates[0] ?? (asOf || null), periodEnd: dates[dates.length - 1] ?? (asOf || null), openingBalance: opening, closingBalance: closing, lines, warnings };
}

export function parseStatement(format: StatementFormat, content: string, csv?: CsvOptions): ParsedStatement {
  if (!content.trim()) throw new ParseError('The file is empty');
  return format === 'ofx' ? parseOfx(content) : format === 'bai2' ? parseBai2(content) : parseCsv(content, csv);
}
/** Stable per-line identity used to skip lines already imported from an overlapping statement. */
export function fingerprint(l: ParsedLine, occurrence: number): string {
  return l.fitid ? `fitid:${l.fitid}` : createHash('sha256').update([l.date, new Decimal(l.amount).toFixed(), l.description.toLowerCase(), l.reference ?? '', occurrence].join('|')).digest('hex').slice(0, 32);
}
export const fileHash = (content: string) => createHash('sha256').update(content).digest('hex');
