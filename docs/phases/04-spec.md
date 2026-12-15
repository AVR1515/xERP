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
