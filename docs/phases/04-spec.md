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
