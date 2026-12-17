import { strToU8, zipSync } from 'fflate';
import type { OutColumn } from './report-rules';

export interface ReportData { title: string; columns: OutColumn[]; rows: Record<string, unknown>[]; totals: Record<string, unknown> | null; generatedAt: string }
const isNum = (t: OutColumn['type']) => t === 'number' || t === 'money';
/** Spreadsheet programs run text that starts with = + - @ as a formula; a leading quote keeps data inert. */
export const safeText = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const cell = (c: OutColumn, v: unknown): string => (v === null || v === undefined ? '' : isNum(c.type) ? String(v) : safeText(String(v)));

export function toCsv(d: ReportData): string {
  const q = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const out = [d.columns.map((c) => q(safeText(c.label))).join(',')];
  for (const r of d.rows) out.push(d.columns.map((c) => q(cell(c, r[c.key]))).join(','));
  if (d.totals) out.push(d.columns.map((c, i) => q(i === 0 && d.totals![c.key] === undefined ? 'Total' : cell(c, d.totals![c.key]))).join(','));
  return `\uFEFF${out.join('\r\n')}\r\n`;
}

const esc = (s: string) => s.replace(/[<>&"']/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[ch]!).split('').filter((ch) => { const c = ch.charCodeAt(0); return c >= 32 || c === 9 || c === 10 || c === 13; }).join('');
const colName = (i: number) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

/** A minimal, valid .xlsx workbook: one sheet, bold header, numeric cells with a two-decimal format for money. */
export function toXlsx(d: ReportData): Uint8Array {
  const rows: string[] = [];
  const text = (ref: string, s: string, style: number) => `<c r="${ref}" t="inlineStr" s="${style}"><is><t xml:space="preserve">${esc(s)}</t></is></c>`;
  rows.push(`<row r="1">${d.columns.map((c, i) => text(`${colName(i)}1`, c.label, 1)).join('')}</row>`);
  const body = (r: Record<string, unknown>, rn: number, style: (c: OutColumn) => number) => `<row r="${rn}">${d.columns.map((c, i) => {
    const v = r[c.key]; const ref = `${colName(i)}${rn}`;
    if (v === null || v === undefined || v === '') return '';
    if (isNum(c.type) && Number.isFinite(Number(v))) return `<c r="${ref}" s="${style(c)}"><v>${Number(v)}</v></c>`;
    return text(ref, safeText(String(v)), 0);
  }).join('')}</row>`;
  d.rows.forEach((r, i) => rows.push(body(r, i + 2, (c) => (c.type === 'money' ? 2 : 0))));
  if (d.totals) {
    const rn = d.rows.length + 2;
    const t = { ...d.totals }; if (t[d.columns[0]!.key] === undefined) t[d.columns[0]!.key] = 'Total';
    rows.push(body(t, rn, (c) => (c.type === 'money' ? 4 : 3)));
  }
  const widths = d.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, Math.max(10, c.label.length + 2, ...d.rows.slice(0, 200).map((r) => String(r[c.key] ?? '').length + 2)))}" customWidth="1"/>`).join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData>${rows.join('')}</sheetData></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/></cellXfs></styleSheet>`;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(d.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Report')}" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(styles), 'xl/worksheets/sheet1.xml': strToU8(sheet),
  };
  return zipSync(files);
}

// ---- PDF (landscape letter, Helvetica, paginated table) -------------------------------------------------
const W = 792, H = 612, M = 36, FS = 8, LEAD = 12;
const CHAR = 0.5 * FS; // average Helvetica glyph width
const latin1 = (s: string) => s.replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
const pdfStr = (s: string) => `(${latin1(s).replace(/[\\()]/g, '\\$&')})`;
const clip = (s: string, w: number) => { const max = Math.max(1, Math.floor(w / CHAR)); return s.length > max ? `${s.slice(0, Math.max(1, max - 1))}.` : s; };

export function toPdf(d: ReportData): Uint8Array {
  const avail = W - 2 * M;
  const want = d.columns.map((c) => Math.min(40, Math.max(c.label.length, ...d.rows.slice(0, 300).map((r) => String(r[c.key] ?? '').length), 6)));
  const sum = want.reduce((a, b) => a + b, 0);
  const widths = want.map((w) => (w / sum) * avail);
  const x0 = widths.reduce<number[]>((acc, w, i) => { acc.push(i === 0 ? M : acc[i - 1]! + widths[i - 1]!); return acc; }, []);
  const rowsAll: { cells: string[]; bold: boolean }[] = d.rows.map((r) => ({ cells: d.columns.map((c) => (r[c.key] === null || r[c.key] === undefined ? '' : String(r[c.key]))), bold: false }));
  if (d.totals) rowsAll.push({ cells: d.columns.map((c, i) => (d.totals![c.key] !== undefined ? String(d.totals![c.key]) : i === 0 ? 'Total' : '')), bold: true });
  const perPage = Math.floor((H - 2 * M - 40) / LEAD) - 2;
  const pages: string[] = [];
  const total = Math.max(1, Math.ceil(rowsAll.length / perPage));
  const text = (x: number, y: number, s: string, bold: boolean, right = false, w = 0) => {
    const tx = right ? x + w - latin1(s).length * CHAR - 2 : x + 2;
    return `BT /${bold ? 'F2' : 'F1'} ${FS} Tf ${tx.toFixed(2)} ${y.toFixed(2)} Td ${pdfStr(s)} Tj ET\n`;
  };
  for (let p = 0; p < total; p++) {
    let c = `BT /F2 12 Tf ${M} ${H - M} Td ${pdfStr(d.title)} Tj ET\n`;
    c += `BT /F1 7 Tf ${M} ${H - M - 12} Td ${pdfStr(`Generated ${d.generatedAt} · ${d.rows.length} row${d.rows.length === 1 ? '' : 's'}`)} Tj ET\n`;
    let y = H - M - 34;
    d.columns.forEach((col, i) => { c += text(x0[i]!, y, clip(col.label, widths[i]! - 4), true, isNum(col.type), widths[i]!); });
    c += `0.6 w ${M} ${y - 3} m ${W - M} ${y - 3} l S\n`; y -= LEAD + 2;
    for (const r of rowsAll.slice(p * perPage, (p + 1) * perPage)) {
      if (r.bold) c += `0.4 w ${M} ${y + LEAD - 3} m ${W - M} ${y + LEAD - 3} l S\n`;
      r.cells.forEach((s, i) => { c += text(x0[i]!, y, clip(s, widths[i]! - 4), r.bold, isNum(d.columns[i]!.type), widths[i]!); });
      y -= LEAD;
    }
    c += `BT /F1 7 Tf ${W - M - 60} ${M - 14} Td ${pdfStr(`Page ${p + 1} of ${total}`)} Tj ET\n`;
    pages.push(c);
  }
  const objs: string[] = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  pages.forEach((content, i) => {
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${Buffer.byteLength(latin1x(content), 'latin1')} >>\nstream\n${latin1x(content)}\nendstream`);
  });
  let out = '%PDF-1.4\n'; const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}
const latin1x = (s: string) => s.split('').map((ch) => (ch.charCodeAt(0) > 255 ? '?' : ch)).join('');
