# Fase 4 — Cuentas por pagar, por cobrar, bancos e impuestos

## T4.1 — Motor de impuestos (`modules/tax`)

- **Jurisdicciones** (`/tax/jurisdictions`): código jerárquico `US-FL`, `US-FL-MIAMI-DADE`, `US-FL-MIAMI-DADE-MIAMI`; niveles país/estado/condado/ciudad/distrito. Un destino (`shipTo: {state, county, city}`) se traduce a la cadena de códigos que lo cubren; para Puerto Rico se añade siempre `US-PR-MUNICIPAL`.
- **Tasas** (`/tax/rates`): fracción (`0.0625` = 6.25 %), tipo `sales`, `use` o `ivu`, vigencia `valid_from/valid_to`, categorías opcionales (tasa reducida para una categoría) y cuenta de pasivo del GL. **Historial inmutable**: no se edita la tasa; se termina la vigente (`PATCH validTo`) y se crea la siguiente. No se permiten solapamientos (mismo jurisdicción, tipo y categorías).
- **Códigos de impuesto** (`/tax/codes`): categorías de producto (`standard`, `exempt`, `food`…) con bandera `taxable`.
- **Exenciones** (`/tax/exemptions`): certificados por cliente (reventa, gobierno, sin fines de lucro…), por jurisdicción o globales, con vigencia; revocables. La línea sigue mostrando la tasa con importe 0 y el número de certificado (evidencia para auditoría).
- **Cálculo** (`POST /tax/calculate`): `direction` `sale` (tasas `sales`/`ivu`) o `purchase` (impuesto de uso, `use`); redondeo half-even por línea y por tasa a los decimales de la moneda; admite importes negativos (notas de crédito); devuelve líneas, desglose por jurisdicción (para reportes/declaraciones), totales y advertencias (código desconocido, sin jurisdicciones configuradas).
- **IVU de Puerto Rico**: estatal 10.5 % + municipal 1 %, ligados a la cuenta 2310; sales/use tax de EE. UU. a la 2300.
- **Proveedor externo opcional** (`TaxProviderRegistry`, `PUT /tax/settings`): se registra una implementación de `TaxProvider` (estilo Avalara); si falla y `fallbackToInternal` está activo, se usa el motor interno con aviso (`fallbackFrom`).
- **Datos semilla** (`POST /tax/seed-standard`, idempotente): PR, FL (+ Miami-Dade), TX, CA, NY (+ NYC), OR. **Las tasas son ilustrativas; deben verificarse antes de usarse en producción.**
- Permisos: `tax.rates.read/manage`, `tax.exemptions.read/manage`, `tax.settings.manage`, `tax.calc.run`.
- Fuera de alcance de T4.1: precios con impuesto incluido, tasas por producto específico (se resuelve con códigos de impuesto) y reportes (T4.7).

## T4.2 — Cuentas por pagar (`modules/ap`)

- **Documentos** (`/ap/documents`): `invoice`, `debit_note` (cargo adicional del proveedor), `credit_note` y `prepayment` (anticipo). Estados: borrador → pendiente de aprobación → aprobado → contabilizado (o rechazado / anulado).
- **Cabecera y líneas**: proveedor (debe tener el rol de proveedor y estar activo), número del proveedor (`supplier_ref`), fechas de documento, contable y de vencimiento (calculada con las condiciones de pago o igual a la fecha), moneda y tipo de cambio, líneas con cuenta del GL, centro de costo, fondo y dimensiones. **Factura duplicada**: el mismo proveedor no puede repetir número (sin distinguir mayúsculas) para el mismo tipo de documento.
- **Impuestos**: el impuesto cobrado por el proveedor se captura por línea (`taxAmount`) y forma parte del costo y de lo que se debe al proveedor. Con `selfAssessUseTax` + `shipTo` se autoliquida el **use tax** con el motor de T4.1 (Dr gasto / Cr cuenta del impuesto por pagar); no se permite combinar ambos en la misma línea.
- **Retención**: `withholdingRate` (fracción) sobre el subtotal; el pasivo con el proveedor se reduce y se acredita la cuenta de retenciones por pagar.
- **Aprobaciones**: política de flujo de trabajo `ap_document` por monto; sin política se aprueba automáticamente. Quien envía no puede aprobar.
- **Contabilización**: solo por eventos. El motor de T3.4 ahora acepta eventos de subauxiliares con su asiento en `payload._journal` (`ap.document.posted`), de modo que siguen siendo idempotentes (por documento), auditables y reintentables. Numeración correlativa sin huecos `AP-{YYYY}-{N:6}` al contabilizar. Las notas de crédito reflejan el asiento de la factura; el anticipo debita *Anticipos a proveedores*.
- **Aplicaciones** (`POST /ap/applications`): una nota de crédito o un anticipo se aplica contra facturas del mismo proveedor y moneda; no puede exceder el crédito disponible ni el saldo abierto. Nota de crédito: solo subauxiliar (ambos están en CxP). Anticipo: asiento `ap.prepayment.applied` (Dr CxP / Cr Anticipos). El anticipo en sí sigue pendiente de pago (T4.3).
- **Anulación**: un documento contabilizado sin aplicaciones ni pagos se anula revirtiendo su asiento.
- **Partidas abiertas** (`GET /ap/suppliers/:id/open-items`): saldos por pagar y créditos disponibles, base de los lotes de pago (T4.3) y de la antigüedad (T4.7).
- Configuración (`/ap/settings`): cuenta de control de CxP, de anticipos y de retenciones. Permisos: `ap.settings.manage`, `ap.documents.read/create/post/void`, `ap.applications.manage`.
- Pendiente / fuera de alcance: deshacer aplicaciones, diferencias cambiarias realizadas, recepción de tres vías (Fase de compras).

## T4.3 — Pagos a proveedores (`modules/ap/payments.*`)

- **Cuentas bancarias de la empresa** (`/ap/bank-accounts`; base de T4.6): cuenta de mayor (activo), ABA validado, número de cuenta cifrado (solo últimos 4 visibles), identificación y nombre ACH, siguiente número de cheque.
- **Lotes de pago** (`/ap/payment-batches`): se arman con las partidas abiertas (todas, hasta una fecha de vencimiento, un proveedor o una lista con importes parciales); un pago por proveedor con sus renglones por documento. Un documento no puede estar en dos lotes sin liberar (evita pagos dobles). Métodos: `ach`, `check`, `wire`, `other`; la moneda del lote es la de la cuenta bancaria. Ciclo: borrador → (aprobación `ap_payment_batch` por monto) → aprobado → **liberado**.
- **Liberación**: bloquea el lote y los documentos, vuelve a validar los saldos abiertos, asigna números de cheque consecutivos y número de lote correlativo (`PAY-{YYYY}-{N:5}`), contabiliza **un asiento por pago** (Dr CxP / Cr banco) por el motor de eventos (`ap.payment.issued`) y marca los documentos como pagados. Los anticipos también se pueden pagar. Los saldos abiertos descuentan la retención.
- **ACH (NACHA)** (`GET …/ach-file`): archivo CCD de solo créditos (registros de 94 caracteres, bloques de 10, hash de entradas y totales de control) con las cuentas bancarias del proveedor (el número se descifra solo para generar el archivo; la generación queda en auditoría). Rechaza rutas ABA inválidas, cuentas o importes inválidos. Los nombres se limpian a los caracteres admitidos.
- **Cheques** (`GET …/checks`): datos imprimibles (importe en letras, talón con referencias); el diseño imprimible llega en T4.8. **Positive pay** (`GET …/positive-pay`): CSV neutro (cuenta, cheque, fecha, importe, beneficiario, I/V) incluyendo anulados; cada banco suele requerir su propio mapeo de columnas.
- **Anulación** (`POST /ap/payments/:id/void`): revierte el asiento y reabre los documentos; no se permite en pagos ACH cuyo archivo ya se generó (corresponde registrar una devolución).
- **Perfil fiscal del proveedor** (`/ap/suppliers/:id/profile`): formulario 1099 (NEC/MISC, casilla) y 480.6 (A/B, concepto).
- **1099** (`GET /ap/tax-forms/1099?year=`): pagos efectuados en el año calendario a proveedores marcados, sobre el umbral (por defecto $600 hasta 2025 y $2,000 desde pagos de 2026; configurable con `threshold`, verificar contra la norma vigente). **480.6A/B** (`GET /ap/tax-forms/480?year=`): 480.6A (sujetos a retención) con monto bruto, pagado y retenido (retención proporcional al pago); 480.6B (no sujetos) sobre un umbral configurable (500 por defecto). Los números de identificación salen enmascarados; solo con `ap.taxforms.export` se obtiene CSV con el número completo (auditado). Los pagos anulados se excluyen y se avisa de proveedores sin número fiscal.
- Permisos: `ap.bank.read/manage`, `ap.payments.read/create/release/void`, `ap.taxforms.read/manage/export`.
- Fuera de alcance: descuentos por pronto pago, devoluciones ACH (T4.6 conciliación), cuentas de ahorro (código 32), archivos específicos de cada banco, e-file de 1099/480.6 (SURI).

## T4.4 — Cuentas por cobrar (AR)

**Migración** `0026_ar.sql`: `ar_settings`, `ar_documents` (factura, nota de débito, nota de crédito), `ar_document_lines`, `ar_document_taxes` (con certificado de exención), `ar_receipts`, `ar_applications`.

**Flujo**: borrador → validar → (aprobación opcional, entidad `ar_document`) → contabilizar → anular (reversa). El impuesto de venta/IVU se calcula con el motor T4.1 (`direction: 'sale'`, dirección de envío, exenciones del cliente); `taxMode: 'none'` lo omite.

**Contabilización** (solo por eventos): `ar.document.posted` (Dr CxC / Cr ingresos por línea / Cr impuesto por tasa; las notas de crédito se espejan) y `ar.receipt.posted` (Dr banco / Cr CxC). Numeración `INV-{YYYY}-{N:6}`, `CN-…`, `RCP-…`.

**Aplicaciones**: recibos y notas de crédito se aplican a facturas (`/ar/applications`) sin efecto en el mayor; se pueden desaplicar. No se anula un documento con aplicaciones.

**Estado de cuenta** `GET /ar/customers/:id/statement?from&to`: saldo inicial por moneda, líneas con saldo corrido, facturas abiertas con antigüedad (corriente, 1–30, 31–60, 61–90, 90+), créditos sin aplicar y saldo adeudado.

**Permisos**: `ar.settings.manage`, `ar.documents.read/create/post/void`, `ar.receipts.read/create/void`, `ar.applications.manage`.
**Pruebas**: `modules/ar/ar.test.ts` (10).

## T4.5 — Cobranza

**Migración** `0027_ar_collections.sql`: `ar_collection_settings`, `ar_credit_limits`, `ar_reminders`, `ar_late_fees`.

**Antigüedad de saldos** `GET /ar/aging?asOf&customerId`: por cliente y moneda, cubetas corriente / 1–30 / 31–60 / 61–90 / 90+, total y créditos sin aplicar (recibos y notas de crédito); totales por moneda.

**Lista de trabajo** `GET /ar/collections/worklist`: clientes con saldo vencido, ordenados por días de mora, con nivel de cobranza, último recordatorio, bloqueo y exposición de crédito.

**Recordatorios**: `PUT /ar/collections/settings` define el calendario (niveles y días de mora, p. ej. 1/15/30/60). `POST /ar/collections/reminders/run {asOf, dryRun, locale}` encola un recordatorio por factura y nivel (idempotente; solo escala a niveles superiores), con texto en inglés o español y tono creciente. Se marcan `sent`/`cancelled`; el envío real (correo) queda fuera del núcleo y consume la cola.

**Cargos por mora**: `POST /ar/collections/late-fees/run`. Cargo = máx(monto fijo, % del saldo abierto), con tope y días de gracia; una vez por factura y mes (`UNIQUE(invoice_id, period_key)`); redondeo half-even. Se generan **notas de débito en borrador** (sin impuesto) para revisión y contabilización normal; las notas de débito nunca generan cargos propios. Requiere cuenta de ingreso postable.

**Límites de crédito**: `PUT /ar/customers/:id/credit {creditLimit, onHold, holdReason}`; `GET` devuelve exposición (facturas y notas de débito abiertas − notas de crédito − recibos sin aplicar, en moneda base), disponible y permiso. Al validar/enviar una factura se rechaza si el cliente está en retención o si la excede el límite; `creditEnforcement=false` lo desactiva. Las notas de crédito no se bloquean.

**Permisos**: `ar.collections.read`, `ar.collections.manage`. **Pruebas**: `modules/ar/collections.test.ts` (10).

## T4.6 — Bancos y conciliación (`modules/bank/*`, UI `apps/web/src/banking`)

**Migración** `0028_bank_recon.sql`: `bank_statements`, `bank_statement_lines`, `bank_matches`, `bank_rules`. Las cuentas bancarias son las de T4.3 (`/ap/bank-accounts`).

**Importación** (`POST /bank/accounts/:id/statements {format, content}`): **OFX/QFX** (SGML y XML), **CSV** (detecta separador y columnas Date/Description/Amount o Debit/Credit/Reference/Balance, o mapeo explícito; formato de fecha ymd/mdy/dmy; paréntesis = negativo) y **BAI2** (códigos 100–399 abonos, 400–699 cargos, registros 88 de continuación, saldos 010/015). Valida moneda y últimos dígitos de la cuenta, rechaza el mismo archivo (hash) y omite líneas ya importadas en extractos que se traslapan (`fitid` o huella fecha+importe+texto+ocurrencia). Importes exactos (Decimal). Solo cuentas en moneda base.

**Conciliación contra el mayor**: las partidas a conciliar son las líneas contables posteriores de la cuenta bancaria (primary book, asientos contabilizados; los pares asiento/reversa sin conciliar se ocultan). `GET /bank/lines/:id/candidates` sugiere por importe exacto, cercanía de fecha y referencia/n.º de cheque. `POST …/match` acepta una o varias líneas del mayor cuya suma iguale el importe; `DELETE …/match` deshace; `ignore/unignore`. `POST …/adjust` contabiliza (evento `bank.adjustment.posted`, idempotente por línea) una comisión/interés contra una cuenta y lo concilia.

**Reglas** (`/bank/rules`): texto, dirección (retiro/depósito) y rango de importe → cuenta contraria. `POST /bank/accounts/:id/auto-match` concilia solo coincidencias inequívocas (única o ganadora por referencia) y luego aplica reglas; admite `dryRun`.

**Conciliación del extracto** (`GET /bank/statements/:id/reconciliation`): saldo del extracto + depósitos en tránsito − cheques pendientes = saldo contable + partidas del banco no registradas; diferencia 0 requerida. `POST …/finalize` exige cero líneas sin conciliar y diferencia 0; el extracto queda `reconciled` y sus líneas bloqueadas. Saldos del extracto ajustables con `PUT …/balances` mientras esté abierto.

**Permisos**: `bank.statements.read/import`, `bank.recon.match/adjust/finalize`, `bank.rules.manage`. **Pruebas**: `modules/bank/bank.test.ts` (13). **UI**: módulo Bancos (atajo `b`) con pestañas Conciliar / Extractos / Reglas, importación por archivo, conciliación asistida y registro de asientos; i18n en/es.

## T4.7 — Reportes financieros (`modules/finreports/*`, UI `apps/web/src/finreports`)

Permiso único `reports.finance.read`; endpoints bajo `/reports`.

- **Impuesto de ventas / IVU** (`GET /reports/sales-tax?from&to`): por jurisdicción y tasa, ventas gravadas, ventas exentas (certificado en archivo) e impuesto cobrado, **neto de notas de crédito** y convertido a moneda base; incluye impuesto de uso autoevaluado de CxP. Los totales (ventas netas, gravadas, exentas, no gravadas, IVU cobrado vs. impuesto de ventas) cuentan cada línea de venta una sola vez aunque varias jurisdicciones la graven. Solo documentos contabilizados (los anulados quedan fuera).
- **Antigüedad CxC** (`GET /reports/ar-aging`, reutiliza T4.5) y **CxP** (`GET /reports/ap-aging?asOf&supplierId`): cubetas corriente/1–30/31–60/61–90/90+ por cliente o proveedor y moneda, con créditos disponibles; el saldo de CxP descuenta retenciones, aplicaciones y pagos.
- **Flujo de efectivo** (`GET /reports/cash-flow?from&to`): método directo a partir de los asientos de las cuentas contables de los bancos; cada movimiento se clasifica por la cuenta contraria (ingresos/gastos, cuentas por cobrar/pagar y pasivo corriente → operación; activos desde 1500 → inversión; pasivos desde 2500 y patrimonio → financiamiento). Saldo inicial + cambio neto = saldo final (`reconciles`). La clasificación por códigos del plan estándar es una heurística; un atributo por cuenta llegará con la tesorería (T13.3).
- **UI**: módulo «Reportes financieros» (atajo `r`) con cuatro pestañas, tarjetas resumen y exportación CSV; i18n en/es.
- **Pruebas**: `modules/finreports/finreports.test.ts` (5).

## T4.8 — Plantillas de documentos imprimibles (`modules/print/*`, UI `apps/web/src/printing`)

**Migración** `0029_doc_templates.sql`: `doc_templates` (tipo de documento, nombre, idioma, HTML, CSS, predeterminada por empresa+tipo+idioma, versión).

**Documentos**: `ar_invoice` (facturas, notas de débito y crédito), `ar_receipt` (recibos de cobro) y `ap_check` (cheque con talón y monto en letras). Cada uno trae plantilla predefinida en **inglés y español** (carta, estilo sobrio de un solo acento).

**Motor de plantillas** (`template-engine.ts`, sin ejecución de código): `{{campo.ruta}}` (siempre escapado), formateadores `money`, `date`, `number`, `upper` (según idioma y moneda del documento), `{{#each}}`, `{{#if}}…{{else}}…{{/if}}`, `{{@number}}`, acceso solo a propiedades propias (sin prototipos), límites (200 KB de plantilla, 1000 filas, 2 MB de salida, anidación máxima 8). Los errores de sintaxis indican la línea. Se rechaza al guardar marcado peligroso (`script`, `iframe`, `on*=`, `javascript:`, `@import`, `url()` externo en CSS).

**API**: `GET/POST/PUT/DELETE /print/templates` (bloqueo optimista por versión; nombre único por tipo; una predeterminada por tipo e idioma), `GET /print/templates/builtin/:docType` (base y campos disponibles), `POST /print/templates/preview` (vista previa con datos de ejemplo). Impresión: `GET /print/ar-documents/:id`, `/print/ar-receipts/:id`, `/print/ap-payments/:id/check` (`?locale=&templateId=`). Responden HTML con `Content-Security-Policy: default-src 'none'; sandbox` y `nosniff`; solo se imprimen documentos aprobados/contabilizados (los anulados llevan sello VOID/ANULADO); cada impresión queda en auditoría (`print`, `print_check`). El PDF se obtiene con «Imprimir» del navegador (CSS `@page` carta).

**Permisos**: `print.templates.read/manage` (la impresión usa `ar.documents.read`, `ar.receipts.read`, `ap.payments.read`). **UI**: «Plantillas de documentos» (atajo `t`): editor HTML/CSS con vista previa en vivo en un iframe aislado, plantilla predeterminada, guardar como nueva, eliminar. **Pruebas**: `modules/print/print.test.ts` (10).
- Fuera de alcance: datos fiscales/dirección de la empresa y logotipo gestionados (hoy se pueden incrustar como `data:image`), PDF generado en servidor, plantillas de estados de cuenta y cartas de cobranza (T8.4: diseñador visual).
