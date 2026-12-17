import { z } from 'zod';
import { BASE_CSS, type DocType } from './default-templates';

/**
 * Visual designer model: a document is an ordered list of typed blocks plus a few style settings.
 * It compiles deterministically to the template source + CSS understood by the template engine, so a
 * designed template renders (and is validated) exactly like a hand-written one. Nothing the user types
 * reaches the output unescaped; only known merge fields are allowed inside free text.
 */
type Locale = 'en' | 'es';
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #rrggbb colour');
const LOGO = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
const text = (max: number) => z.string().max(max);

const block = z.discriminatedUnion('type', [
  z.object({ type: z.literal('header'), showLogo: z.boolean().default(true), showCompanyLine: z.boolean().default(true), align: z.enum(['split', 'center']).default('split') }),
  z.object({ type: z.literal('parties'), showDetails: z.boolean().default(true) }),
  z.object({ type: z.literal('lines'), columns: z.array(z.string().max(30)).min(1).max(8) }),
  z.object({ type: z.literal('totals'), rows: z.array(z.string().max(30)).min(1).max(6) }),
  z.object({ type: z.literal('text'), text: text(1000), align: z.enum(['left', 'center', 'right']).default('left'), size: z.enum(['small', 'normal', 'large']).default('normal'), bold: z.boolean().default(false) }),
  z.object({ type: z.literal('spacer'), height: z.number().int().min(4).max(60).default(16) }),
  z.object({ type: z.literal('check') }),
  z.object({ type: z.literal('stub') }),
  z.object({ type: z.literal('footer'), text: text(500) }),
]);
export const designSchema = z.object({
  version: z.literal(1).default(1),
  style: z.object({
    accent: hex.default('#1f4e8c'), font: z.enum(['sans', 'serif', 'mono']).default('sans'), fontSize: z.number().min(9).max(16).default(12),
    margin: z.number().int().min(6).max(30).default(14), paper: z.enum(['letter', 'a4']).default('letter'), zebra: z.boolean().default(false),
  }).default({ accent: '#1f4e8c', font: 'sans', fontSize: 12, margin: 14, paper: 'letter', zebra: false }),
  logo: z.string().max(200_000).regex(LOGO, 'The logo must be an embedded PNG, JPEG, GIF or WebP image').nullable().default(null),
  logoHeight: z.number().int().min(16).max(120).default(48),
  blocks: z.array(block).min(1).max(24),
});
export type Design = z.infer<typeof designSchema>;
type Block = Design['blocks'][number];

export const INVOICE_COLUMNS = ['line', 'description', 'quantity', 'unitPrice', 'amount'];
export const RECEIPT_COLUMNS = ['invoiceNumber', 'appliedOn', 'amount'];
export const TOTAL_ROWS = ['subtotal', 'taxes', 'total', 'applied'];
const ALLOWED: Record<DocType, string[]> = {
  ar_invoice: ['header', 'parties', 'lines', 'totals', 'text', 'spacer', 'footer'],
  ar_receipt: ['header', 'parties', 'lines', 'text', 'spacer', 'footer'],
  ap_check: ['check', 'stub', 'text', 'spacer', 'footer'],
};
const REQUIRED: Record<DocType, string> = { ar_invoice: 'lines', ar_receipt: 'parties', ap_check: 'check' };
/** Scalar merge fields usable inside free text, per document. */
export const TEXT_FIELDS: Record<DocType, string[]> = {
  ar_invoice: ['company.name', 'company.line', 'customer.name', 'customer.code', 'number', 'docDate', 'dueDate', 'poNumber', 'memo', 'currency', 'total', 'balance'],
  ar_receipt: ['company.name', 'company.line', 'customer.name', 'number', 'receiptDate', 'reference', 'bankName', 'amount', 'currency'],
  ap_check: ['company.name', 'checkNumber', 'date', 'payee', 'amount', 'memo', 'bankName'],
};

const DATE_FIELDS = new Set(['docDate', 'dueDate', 'receiptDate', 'date']);
const MONEY_FIELDS = new Set(['total', 'balance', 'amount']);

export class DesignError extends Error {}

const L = {
  en: { billTo: 'Bill to', details: 'Details', due: 'Due date', po: 'PO', cur: 'Currency', col: { line: '#', description: 'Description', quantity: 'Qty', unitPrice: 'Unit price', amount: 'Amount', invoiceNumber: 'Applied to invoice', appliedOn: 'Date' }, subtotal: 'Subtotal', total: 'Total', paid: 'Paid / applied', balance: 'Balance due', exempt: 'exempt', receipt: 'Payment receipt', receivedFrom: 'Received from', payment: 'Payment', method: 'Method', reference: 'Reference', deposited: 'Deposited to', received: 'Amount received', onAccount: 'On account (unapplied)', void: 'VOID', check: 'Check', payTo: 'Pay to the order of', memo: 'Memo', sign: 'Authorized signature', stub: 'Remittance advice', doc: 'Document' },
  es: { billTo: 'Facturar a', details: 'Detalles', due: 'Vencimiento', po: 'Orden de compra', cur: 'Moneda', col: { line: '#', description: 'Descripción', quantity: 'Cant.', unitPrice: 'Precio unit.', amount: 'Importe', invoiceNumber: 'Aplicado a la factura', appliedOn: 'Fecha' }, subtotal: 'Subtotal', total: 'Total', paid: 'Pagado / aplicado', balance: 'Saldo pendiente', exempt: 'exento', receipt: 'Recibo de pago', receivedFrom: 'Recibido de', payment: 'Pago', method: 'Método', reference: 'Referencia', deposited: 'Depositado en', received: 'Importe recibido', onAccount: 'A cuenta (sin aplicar)', void: 'ANULADO', check: 'Cheque', payTo: 'Páguese a la orden de', memo: 'Concepto', sign: 'Firma autorizada', stub: 'Talón', doc: 'Documento' },
} as const;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Escapes free text and keeps only `{{known.field}}` merge tokens. */
function freeText(raw: string, docType: DocType): string {
  const allowed = new Set(TEXT_FIELDS[docType]);
  return raw.split(/(\{\{[^{}]*\}\})/).map((part) => {
    const m = /^\{\{\s*([A-Za-z][\w.]*)\s*\}\}$/.exec(part);
    if (m) { if (!allowed.has(m[1]!)) throw new DesignError(`Unknown merge field "${m[1]}" (available: ${[...allowed].join(', ')})`); return `{{${DATE_FIELDS.has(m[1]!) ? 'date ' : MONEY_FIELDS.has(m[1]!) ? 'money ' : ''}${m[1]}}}`; }
    if (part.includes('{{') || part.includes('}}')) throw new DesignError('Malformed merge field in text: use {{field}}');
    return esc(part).replace(/\n/g, '<br>');
  }).join('');
}

function checkDesign(docType: DocType, d: Design) {
  const allowed = ALLOWED[docType];
  for (const b of d.blocks) if (!allowed.includes(b.type)) throw new DesignError(`The "${b.type}" block is not available for this document type`);
  if (!d.blocks.some((b) => b.type === REQUIRED[docType])) throw new DesignError(`This document needs a "${REQUIRED[docType]}" block`);
  for (const t of ['header', 'parties', 'lines', 'totals', 'check', 'stub']) if (d.blocks.filter((b) => b.type === t).length > 1) throw new DesignError(`Only one "${t}" block is allowed`);
  for (const b of d.blocks) {
    if (b.type === 'lines') { const ok = docType === 'ar_invoice' ? INVOICE_COLUMNS : RECEIPT_COLUMNS; const bad = b.columns.find((c) => !ok.includes(c)); if (bad) throw new DesignError(`Unknown column "${bad}"`); if (new Set(b.columns).size !== b.columns.length) throw new DesignError('Duplicate column'); }
    if (b.type === 'totals') { const bad = b.rows.find((c) => !TOTAL_ROWS.includes(c)); if (bad) throw new DesignError(`Unknown totals row "${bad}"`); if (!b.rows.includes('total')) throw new DesignError('The totals block must include the total'); }
  }
}

function blockHtml(b: Block, docType: DocType, loc: Locale, d: Design): string {
  const t = L[loc];
  switch (b.type) {
    case 'header': {
      const logo = b.showLogo && d.logo ? `<img src="${d.logo}" alt="" style="height:${d.logoHeight}px;display:block;margin-bottom:6px">` : '';
      const company = `<div>${logo}<div class="company">{{company.name}}</div>${b.showCompanyLine ? '<div class="muted">{{company.line}}</div>' : ''}</div>`;
      const title = docType === 'ar_invoice' ? '<h1>{{title}}</h1><div>{{number}}</div><div class="muted">{{date docDate}}</div>' : `<h1>${t.receipt}</h1><div>{{number}}</div><div class="muted">{{date receiptDate}}</div>`;
      return b.align === 'center' ? `<div class="head" style="display:block;text-align:center">${company}<div style="margin-top:8px">${title}</div></div>` : `<div class="head">${company}<div class="right">${title}</div></div>`;
    }
    case 'parties':
      return docType === 'ar_invoice'
        ? `<div class="grid"><div><h2>${t.billTo}</h2><strong>{{customer.name}}</strong><br>{{#if customer.line1}}{{customer.line1}}<br>{{/if}}{{customer.cityLine}}</div>${b.showDetails ? `<div><h2>${t.details}</h2>${t.due}: {{date dueDate}}<br>{{#if poNumber}}${t.po}: {{poNumber}}<br>{{/if}}${t.cur}: {{currency}}{{#if memo}}<br>{{memo}}{{/if}}</div>` : ''}</div>`
        : `<div class="grid"><div><h2>${t.receivedFrom}</h2><strong>{{customer.name}}</strong></div>${b.showDetails ? `<div><h2>${t.payment}</h2>${t.method}: {{methodLabel}}<br>{{#if reference}}${t.reference}: {{reference}}<br>{{/if}}${t.deposited}: {{bankName}}</div>` : ''}<div class="right"><h2>${t.received}</h2><h1>{{money amount}}</h1></div></div>`;
    case 'lines': {
      const num = new Set(['quantity', 'unitPrice', 'amount']); const head = b.columns.map((c) => `<th${num.has(c) ? ' class="num"' : ''}>${t.col[c as keyof typeof t.col]}</th>`).join('');
      const cell: Record<string, string> = { line: '{{@number}}', description: '{{description}}', quantity: '{{number quantity}}', unitPrice: '{{money unitPrice}}', amount: '{{money amount}}', invoiceNumber: '{{invoiceNumber}}', appliedOn: '{{date appliedOn}}' };
      const row = b.columns.map((c) => `<td${num.has(c) ? ' class="num"' : ''}>${cell[c]}</td>`).join('');
      if (docType === 'ar_invoice') return `<table><thead><tr>${head}</tr></thead><tbody>{{#each lines}}<tr>${row}</tr>{{/each}}</tbody></table>`;
      return `{{#if applications}}<table><thead><tr>${head}</tr></thead><tbody>{{#each applications}}<tr>${row}</tr>{{/each}}</tbody></table>{{/if}}{{#if unapplied}}<p>${t.onAccount}: <strong>{{money unapplied}}</strong></p>{{/if}}`;
    }
    case 'totals': {
      const r: Record<string, string> = {
        subtotal: `<tr><td>${t.subtotal}</td><td class="num">{{money subtotal}}</td></tr>`,
        taxes: `{{#each taxes}}<tr><td>{{name}} ({{ratePct}}%){{#if exemptCertificate}} — ${t.exempt} {{exemptCertificate}}{{/if}}</td><td class="num">{{money amount}}</td></tr>{{/each}}`,
        total: `<tr class="grand"><td>${t.total}</td><td class="num">{{money total}}</td></tr>`,
        applied: `{{#if amountApplied}}<tr><td>${t.paid}</td><td class="num">{{money amountApplied}}</td></tr><tr><td>${t.balance}</td><td class="num">{{money balance}}</td></tr>{{/if}}`,
      };
      return `<table class="totals">${TOTAL_ROWS.filter((k) => b.rows.includes(k)).map((k) => r[k]).join('')}</table>`;
    }
    case 'text': return `<div style="text-align:${b.align};font-size:${b.size === 'small' ? '0.85em' : b.size === 'large' ? '1.35em' : '1em'};${b.bold ? 'font-weight:700;' : ''}margin:6px 0">${freeText(b.text, docType)}</div>`;
    case 'spacer': return `<div style="height:${b.height}px"></div>`;
    case 'footer': return `<div class="foot">${freeText(b.text, docType)}</div>`;
    case 'check': return `<div class="check"><div class="right muted">${t.check} No. {{checkNumber}}<br>{{date date}}</div><div class="company">{{company.name}}</div><div class="payee">${t.payTo} <strong>{{payee}}</strong></div><div class="amount-box">{{money amount}}</div><div class="words">{{amountInWords}}</div><div class="muted" style="margin-top:14px">${t.memo}: {{memo}}</div><div class="muted" style="margin-top:4px">{{bankName}} ····{{accountLast4}}</div><div class="sign">${t.sign}</div>{{#if isVoid}}<div class="stamp">${t.void}</div>{{/if}}</div>`;
    case 'stub': return `<div class="stub"><h2>${t.stub} · {{payee}} · ${t.check} {{checkNumber}}</h2><table><thead><tr><th>${t.doc}</th><th class="num">${t.col.amount}</th></tr></thead><tbody>{{#each stub}}<tr><td>{{reference}}</td><td class="num">{{money amount}}</td></tr>{{/each}}</tbody></table></div>`;
  }
}

const FONTS = { sans: '-apple-system, "Segoe UI", Helvetica, Arial, sans-serif', serif: 'Georgia, "Times New Roman", serif', mono: '"Courier New", Courier, monospace' };

/** Compiles a design into template source and CSS. A void stamp is always added (except on checks, which carry it inside the check). */
export function compileDesign(docType: DocType, input: unknown, loc: Locale = 'en'): { source: string; css: string; design: Design } {
  const parsed = designSchema.safeParse(input);
  if (!parsed.success) throw new DesignError(parsed.error.issues.map((i) => `${i.path.join('.') || 'design'}: ${i.message}`).join('; '));
  const d = parsed.data; checkDesign(docType, d);
  const body = d.blocks.map((b) => blockHtml(b, docType, loc, d)).join('\n');
  const source = docType === 'ap_check' ? body : `${body}\n{{#if isVoid}}<div class="stamp">${L[loc].void}</div>{{/if}}`;
  const paper = d.style.paper === 'a4' ? 'A4' : 'letter';
  let css = BASE_CSS.replace('@page { size: letter; margin: 14mm; }', `@page { size: ${paper}; margin: ${d.style.margin}mm; }`).replace(/#1f4e8c/g, d.style.accent)
    .replace(/font: 12px\/1\.45 [^;]+;/, `font: ${d.style.fontSize}px/1.45 ${FONTS[d.style.font]};`);
  if (d.style.zebra) css += '\ntbody tr:nth-child(even) td { background: #f5f7fa; }';
  return { source, css, design: d };
}

/** Starting design for a document type (mirrors the built-in template). */
export function defaultDesign(docType: DocType): Design {
  const blocks: Record<DocType, unknown[]> = {
    ar_invoice: [{ type: 'header' }, { type: 'parties' }, { type: 'lines', columns: INVOICE_COLUMNS }, { type: 'totals', rows: TOTAL_ROWS }, { type: 'footer', text: 'Thank you for your business.' }],
    ar_receipt: [{ type: 'header' }, { type: 'parties' }, { type: 'lines', columns: RECEIPT_COLUMNS }, { type: 'footer', text: 'Thank you for your payment.' }],
    ap_check: [{ type: 'check' }, { type: 'stub' }],
  };
  return designSchema.parse({ blocks: blocks[docType] });
}
export const DESIGN_META = { allowedBlocks: ALLOWED, textFields: TEXT_FIELDS, invoiceColumns: INVOICE_COLUMNS, receiptColumns: RECEIPT_COLUMNS, totalRows: TOTAL_ROWS };
