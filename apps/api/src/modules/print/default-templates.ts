export type DocType = 'ar_invoice' | 'ar_receipt' | 'ap_check';
export const DOC_TYPES: DocType[] = ['ar_invoice', 'ar_receipt', 'ap_check'];

export const BASE_CSS = `
@page { size: letter; margin: 14mm; }
* { box-sizing: border-box; } body { font: 12px/1.45 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color: #1f2933; margin: 0; }
h1 { font-size: 22px; margin: 0; letter-spacing: .02em; } h2 { font-size: 12px; text-transform: uppercase; color: #616e7c; margin: 0 0 4px; letter-spacing: .06em; }
.head { display: flex; justify-content: space-between; border-bottom: 2px solid #1f4e8c; padding-bottom: 10px; margin-bottom: 14px; }
.company { font-size: 16px; font-weight: 700; color: #1f4e8c; } .muted { color: #616e7c; } .right { text-align: right; }
.grid { display: flex; gap: 24px; margin-bottom: 14px; } .grid > div { flex: 1; }
table { width: 100%; border-collapse: collapse; } th { text-align: left; font-size: 11px; text-transform: uppercase; color: #616e7c; border-bottom: 1px solid #9aa5b1; padding: 6px 4px; }
td { padding: 6px 4px; border-bottom: 1px solid #e4e7eb; vertical-align: top; } th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
.totals { margin-left: auto; width: 46%; margin-top: 10px; } .totals td { border: 0; padding: 3px 4px; } .totals .grand td { border-top: 2px solid #1f2933; font-weight: 700; font-size: 14px; }
.stamp { position: fixed; top: 38%; left: 18%; font-size: 90px; color: rgba(179,38,30,.18); transform: rotate(-24deg); font-weight: 800; letter-spacing: .1em; }
.foot { margin-top: 24px; color: #616e7c; font-size: 11px; }
.check { border: 1px solid #9aa5b1; padding: 14px 18px; height: 78mm; position: relative; } .check .amount-box { position: absolute; right: 18px; top: 62px; border: 1px solid #1f2933; padding: 4px 10px; font-weight: 700; font-size: 14px; }
.check .payee { margin-top: 38px; font-size: 14px; } .check .words { margin-top: 12px; border-bottom: 1px solid #9aa5b1; padding-bottom: 4px; } .check .sign { position: absolute; right: 18px; bottom: 16px; width: 200px; border-top: 1px solid #1f2933; text-align: center; font-size: 10px; padding-top: 2px; }
.stub { margin-top: 10mm; }
`;

const INVOICE_EN = `<div class="head"><div><div class="company">{{company.name}}</div><div class="muted">{{company.line}}</div></div><div class="right"><h1>{{title}}</h1><div>{{number}}</div><div class="muted">{{date docDate}}</div></div></div>
<div class="grid"><div><h2>Bill to</h2><strong>{{customer.name}}</strong><br>{{#if customer.line1}}{{customer.line1}}<br>{{/if}}{{customer.cityLine}}</div>
<div><h2>Details</h2>Due date: {{date dueDate}}<br>{{#if poNumber}}PO: {{poNumber}}<br>{{/if}}Currency: {{currency}}{{#if memo}}<br>{{memo}}{{/if}}</div></div>
<table><thead><tr><th>#</th><th>Description</th><th class="num">Qty</th><th class="num">Unit price</th><th class="num">Amount</th></tr></thead><tbody>
{{#each lines}}<tr><td>{{@number}}</td><td>{{description}}</td><td class="num">{{number quantity}}</td><td class="num">{{money unitPrice}}</td><td class="num">{{money amount}}</td></tr>{{/each}}</tbody></table>
<table class="totals"><tr><td>Subtotal</td><td class="num">{{money subtotal}}</td></tr>{{#each taxes}}<tr><td>{{name}} ({{ratePct}}%){{#if exemptCertificate}} — exempt {{exemptCertificate}}{{/if}}</td><td class="num">{{money amount}}</td></tr>{{/each}}
<tr class="grand"><td>Total</td><td class="num">{{money total}}</td></tr>{{#if amountApplied}}<tr><td>Paid / applied</td><td class="num">{{money amountApplied}}</td></tr><tr><td>Balance due</td><td class="num">{{money balance}}</td></tr>{{/if}}</table>
{{#if isVoid}}<div class="stamp">VOID</div>{{/if}}<div class="foot">Thank you for your business.</div>`;
const INVOICE_ES = `<div class="head"><div><div class="company">{{company.name}}</div><div class="muted">{{company.line}}</div></div><div class="right"><h1>{{title}}</h1><div>{{number}}</div><div class="muted">{{date docDate}}</div></div></div>
<div class="grid"><div><h2>Facturar a</h2><strong>{{customer.name}}</strong><br>{{#if customer.line1}}{{customer.line1}}<br>{{/if}}{{customer.cityLine}}</div>
<div><h2>Detalles</h2>Vencimiento: {{date dueDate}}<br>{{#if poNumber}}Orden de compra: {{poNumber}}<br>{{/if}}Moneda: {{currency}}{{#if memo}}<br>{{memo}}{{/if}}</div></div>
<table><thead><tr><th>#</th><th>Descripción</th><th class="num">Cant.</th><th class="num">Precio unit.</th><th class="num">Importe</th></tr></thead><tbody>
{{#each lines}}<tr><td>{{@number}}</td><td>{{description}}</td><td class="num">{{number quantity}}</td><td class="num">{{money unitPrice}}</td><td class="num">{{money amount}}</td></tr>{{/each}}</tbody></table>
<table class="totals"><tr><td>Subtotal</td><td class="num">{{money subtotal}}</td></tr>{{#each taxes}}<tr><td>{{name}} ({{ratePct}}%){{#if exemptCertificate}} — exento {{exemptCertificate}}{{/if}}</td><td class="num">{{money amount}}</td></tr>{{/each}}
<tr class="grand"><td>Total</td><td class="num">{{money total}}</td></tr>{{#if amountApplied}}<tr><td>Pagado / aplicado</td><td class="num">{{money amountApplied}}</td></tr><tr><td>Saldo pendiente</td><td class="num">{{money balance}}</td></tr>{{/if}}</table>
{{#if isVoid}}<div class="stamp">ANULADO</div>{{/if}}<div class="foot">Gracias por su preferencia.</div>`;
const RECEIPT_EN = `<div class="head"><div><div class="company">{{company.name}}</div><div class="muted">{{company.line}}</div></div><div class="right"><h1>Payment receipt</h1><div>{{number}}</div><div class="muted">{{date receiptDate}}</div></div></div>
<div class="grid"><div><h2>Received from</h2><strong>{{customer.name}}</strong></div><div><h2>Payment</h2>Method: {{methodLabel}}<br>{{#if reference}}Reference: {{reference}}<br>{{/if}}Deposited to: {{bankName}}</div><div class="right"><h2>Amount received</h2><h1>{{money amount}}</h1></div></div>
{{#if applications}}<table><thead><tr><th>Applied to invoice</th><th>Date</th><th class="num">Amount</th></tr></thead><tbody>{{#each applications}}<tr><td>{{invoiceNumber}}</td><td>{{date appliedOn}}</td><td class="num">{{money amount}}</td></tr>{{/each}}</tbody></table>{{/if}}
{{#if unapplied}}<p>On account (unapplied): <strong>{{money unapplied}}</strong></p>{{/if}}{{#if isVoid}}<div class="stamp">VOID</div>{{/if}}<div class="foot">Thank you for your payment.</div>`;
const RECEIPT_ES = `<div class="head"><div><div class="company">{{company.name}}</div><div class="muted">{{company.line}}</div></div><div class="right"><h1>Recibo de pago</h1><div>{{number}}</div><div class="muted">{{date receiptDate}}</div></div></div>
<div class="grid"><div><h2>Recibido de</h2><strong>{{customer.name}}</strong></div><div><h2>Pago</h2>Método: {{methodLabel}}<br>{{#if reference}}Referencia: {{reference}}<br>{{/if}}Depositado en: {{bankName}}</div><div class="right"><h2>Importe recibido</h2><h1>{{money amount}}</h1></div></div>
{{#if applications}}<table><thead><tr><th>Aplicado a la factura</th><th>Fecha</th><th class="num">Importe</th></tr></thead><tbody>{{#each applications}}<tr><td>{{invoiceNumber}}</td><td>{{date appliedOn}}</td><td class="num">{{money amount}}</td></tr>{{/each}}</tbody></table>{{/if}}
{{#if unapplied}}<p>A cuenta (sin aplicar): <strong>{{money unapplied}}</strong></p>{{/if}}{{#if isVoid}}<div class="stamp">ANULADO</div>{{/if}}<div class="foot">Gracias por su pago.</div>`;
const CHECK = (es: boolean) => `<div class="check"><div class="right muted">${es ? 'Cheque' : 'Check'} No. {{checkNumber}}<br>{{date date}}</div><div class="company">{{company.name}}</div>
<div class="payee">${es ? 'Páguese a la orden de' : 'Pay to the order of'} <strong>{{payee}}</strong></div><div class="amount-box">{{money amount}}</div>
<div class="words">{{amountInWords}}</div><div class="muted" style="margin-top:14px">${es ? 'Concepto' : 'Memo'}: {{memo}}</div><div class="muted" style="margin-top:4px">{{bankName}} ····{{accountLast4}}</div><div class="sign">${es ? 'Firma autorizada' : 'Authorized signature'}</div>{{#if isVoid}}<div class="stamp">${es ? 'ANULADO' : 'VOID'}</div>{{/if}}</div>
<div class="stub"><h2>${es ? 'Talón' : 'Remittance advice'} · {{payee}} · ${es ? 'Cheque' : 'Check'} {{checkNumber}}</h2><table><thead><tr><th>${es ? 'Documento' : 'Document'}</th><th class="num">${es ? 'Importe' : 'Amount'}</th></tr></thead><tbody>{{#each stub}}<tr><td>{{reference}}</td><td class="num">{{money amount}}</td></tr>{{/each}}</tbody></table></div>`;

export const DEFAULTS: Record<DocType, { en: string; es: string }> = {
  ar_invoice: { en: INVOICE_EN, es: INVOICE_ES }, ar_receipt: { en: RECEIPT_EN, es: RECEIPT_ES }, ap_check: { en: CHECK(false), es: CHECK(true) },
};
