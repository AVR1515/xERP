# Fase 14 — Paquetes de país y cumplimiento (especificación)

## T14.1 — Framework de country-pack

**Idea:** un país es *datos + un archivo*, no código repartido por los módulos. Un `CountryPack` (`apps/api/src/modules/packs/pack-types.ts`) declara sus componentes y el framework los valida, los publica en un catálogo y los instala por empresa de forma idempotente.

**Componentes** (todos opcionales, se instalan en este orden):
| Componente | Qué instala | Destino |
|---|---|---|
| `coa` | plan de cuentas (con jerarquía) y libro principal | `gl_accounts`, `gl_books` |
| `tax` | jurisdicciones, códigos de impuesto y tasas (con cuenta de pasivo resuelta por código) | `tax_*` |
| `payroll` | cifras de retención/aportaciones del año (`defaultTaxConfig`, marcadas como *no verificadas*) | `hcm_tax_years` |
| `reports` | catálogo de reportes legales (código, frecuencia, `implemented`, `handler`) | `cp_items` |
| `payments` | formatos de pago (p. ej. NACHA) | `cp_items` |
| `documents` | documentos imprimibles del país | `cp_items` |
| `settings` | valores regionales: etiqueta de ID fiscal, formato de fecha/dirección/teléfono, idioma, mes fiscal | `cp_items` |

**Reglas:**
- `validatePack` (puro) comprueba código/versión/moneda, duplicados, padres de cuentas inexistentes, tasas fuera de [0, 1], tasas que apuntan a jurisdicciones inexistentes, cuentas de pasivo ausentes del plan, y que lo marcado `implemented` nombre su `handler`. Un paquete inválido **impide arrancar** la API (falla rápido).
- `POST cp/packs/:code/install {components?, taxYear?}`: transaccional, **nunca sobrescribe** lo existente (cuentas, jurisdicciones, tasas, años de nómina, catálogo), por lo que se puede re-aplicar tras una actualización. Registra la versión por componente en `cp_installs` y audita. Exige que la moneda base de la empresa coincida con la del paquete. Si el componente `tax` se instala sin el plan de cuentas, devuelve una advertencia en vez de fallar.
- `GET cp/packs` (catálogo con estado instalado / actualización disponible), `GET cp/packs/:code` (detalle), `GET cp/installs`, `GET cp/items?kind=`, `GET cp/settings` (los paquetes instalados después prevalecen).
- Agregar un país = escribir un `*.pack.ts` y listarlo en `packs.module.ts`.
- Permisos `cp.packs.read/install`. Migración `0073_country_packs.sql`. Pantalla **Paquetes de país** (Administración).

**Paquetes incluidos (base, v0.1.0):** `US` (GAAP, ventas/uso por estado, retenciones federales/estatales, NACHA, plantillas) y `PR` (IVU estatal 10.5 % + municipal 1 %, retención de Hacienda, SINOT/Choferil, ACH, español por defecto). Los reportes legales que aún no existen quedan en el catálogo como *Planificado* (`implemented: false`); T14.2 los implementa.

**Límites v1:** no hay desinstalación ni migración de datos entre versiones de un paquete (solo se añade lo que falta); las tasas y cifras de nómina son valores iniciales que el cliente debe verificar; el componente `documents` y `settings` es catálogo/parámetros: las plantillas de impresión siguen siendo las de T1.x.

## T14.2 — Paquetes US y PR completos (v0.2.0)

**Enfoque:** gran parte de lo legal ya existía en los módulos (941/941-PR, W-2/W-2PR, planilla trimestral PR, 1099, 480.6, NACHA). T14.2 cierra los huecos y **conecta el catálogo del paquete con su implementación**: cada entrada `implemented: true` nombra su `handler` y su `endpoint` y la pantalla puede ejecutarla.

**Reportes nuevos** (`apps/api/src/modules/packs/return-rules.ts`, `pack-reports.service.ts`; permiso `cp.reports.read`):
- `GET cp/reports/sales-tax-return?from&to` (US) y `GET cp/reports/ivu-return?from&to` (PR, planilla mensual de IVU/SURI): a partir de los documentos de CxC **publicados** en el periodo y su desglose por jurisdicción (`ar_document_taxes`): ventas gravadas e impuesto cobrado por jurisdicción/tasa (IVU estatal 10.5 % y municipal 1 % por separado), ventas exentas (con certificado), ventas brutas, impuesto de uso autoliquidado de CxP, impuesto pagado a proveedores (informativo) y **total a pagar**. Las notas de crédito restan. Importes en moneda base. La región PR se determina por jurisdicción `US-PR*` o por `shipTo.state = PR`.
- `GET cp/reports/form-940?year`: pagos totales, pagos sobre la base salarial, salarios sujetos a FUTA (tope por empleado, base de la configuración del año), impuesto FUTA y pasivo por trimestre, desde corridas aprobadas. Los empleados de PR quedan fuera de FUTA.

**Catálogo conectado:** US — sales-tax-return, 941, 940, W-2/W-3, 1099-NEC/MISC, estados financieros, NACHA, plantillas. PR — IVU (SURI), 941-PR, 499R-1 (planilla trimestral: retención, SINOT, Choferil, Fondo), W-2PR/499R-2, 480.6A/B, estados financieros, NACHA, plantillas, español por defecto. Los reportes del catálogo se **actualizan con la versión del paquete** al re-aplicarlo (los parámetros regionales del cliente nunca se sobrescriben). Ambos paquetes suben a **0.2.0**, por lo que las empresas con 0.1.0 verán «actualización disponible».

**Pantalla:** en *Paquetes de país*, cada reporte disponible tiene **Ejecutar** (parámetros año / trimestre / desde-hasta) y muestra totales y tablas.

**Límites v1 (declarados, no ocultos):** los reportes entregan los **datos** de cada formulario; no generan el PDF oficial ni el archivo de presentación electrónica (e-file del IRS, SURI, SSA/EFW2) — eso depende de credenciales y esquemas que cambian cada año; el número de seguro social sale siempre enmascarado (el archivo e-file requeriría descifrarlo con auditoría); el IVU/impuesto de ventas no aplica créditos por impuesto pagado en compras ni topes de «sourcing» multi-estado; FUTA usa la tasa neta y no modela estados con reducción de crédito; tasas, tramos y cifras de nómina son valores iniciales a verificar cada año; el Fondo del Seguro del Estado de PR queda sin tasa configurada (advertencia en nómina) hasta que el cliente la ingrese.

## T14.3 — Cumplimiento (SOX, privacidad, retención, auditoría externa)

Módulo `modules/grc` (migración `0074_grc.sql`, permisos `grc.*`, pantalla *Gobierno, riesgo y cumplimiento*).

- **Segregación de funciones (SoD):** matriz por defecto de 13 reglas (AP, compras, GL, banco, AR, nómina, IAM) sobre códigos de permiso reales (una prueba verifica que existan). Un conflicto = un usuario activo que posee al menos un permiso de cada lado, calculado con sus roles globales y los de la empresa. Reglas propias por empresa; **excepciones** aprobadas con motivo/control compensatorio, vencimiento opcional (vencida = vuelve a abrirse) y nunca autoaprobadas. `GET grc/sod/simulate` muestra los conflictos nuevos *antes* de asignar un rol.
- **Controles internos:** matriz por defecto de 10 controles (P2P, R2R, nómina, TI), alta de controles propios y **pruebas** con resultado; una prueba fallida exige clasificar la deficiencia (menor/significativa/material).
- **Privacidad (CCPA/CPRA y estatales):** solicitudes de acceso, eliminación, corrección y exclusión de venta/compartición, con plazo de **45 días** y marca de vencida. Flujo: recibida → identidad verificada → cumplida/rechazada. *Acceso* exporta todo lo guardado del titular (cliente/proveedor o empleado) con NIF/SSN y cuentas **siempre enmascarados**. *Eliminación* **anonimiza** en lugar de borrar (los asientos y la nómina conservan importes sin identificadores) y se **rechaza con motivo** mientras haya retención legal: 7 años desde el último documento financiero de un tercero, 4 años desde la baja de un empleado (activo = bloqueado) o saldos abiertos.
- **Retención:** política por empresa para pista de auditoría (mínimo 2,555 días = 7 años, no se puede bajar), notificaciones leídas e importaciones. **Retención legal** suspende la purga; hay vista previa (dry-run) y cada ejecución queda registrada y auditada.
- **Auditoría externa:** `grc/audit/journal-testing` (asientos en fin de semana, contabilizados con >30 días de atraso, montos redondos ≥ 10,000, mismo preparador y contabilizador, manuales; con muestra) y `grc/audit/package?year` (paquete de evidencia: accesos y cambios de roles, SoD, resultado de pruebas de controles, cambios de periodo, solicitudes de privacidad, ejecuciones de retención).

**Límites v1:** las reglas SoD miran permisos, no la combinación real de transacciones; la anonimización no toca copias de seguridad ni adjuntos; las solicitudes no se reciben por un portal público (las registra el personal); el paquete de auditoría se entrega como JSON/CSV por tabla, no como PDF firmado; «SOX» aquí significa soporte de controles — no es una certificación.

## T14.4 — EDI X12 y formatos bancarios

Módulo `modules/edi` (migración `0075_edi.sql`: `edi_partners`, `edi_messages`, `edi_counters`; permisos `edi.*`; pantalla *EDI (X12)*).

- **Motor X12 4010** (`x12.ts`, funciones puras): sobre ISA/GS/ST…SE/GE/IEA con ISA de ancho fijo (terminador en la posición 106), separadores saneados, números de control por empresa. Constructores **850** (orden de compra), **810** (factura y nota de crédito; TDS en centavos, impuesto en TXI), **856** (aviso de embarque con jerarquía HL Embarque→Orden→Artículo) y **997**; analizador con validación de conteos y números de control de SE/GE/IEA **por documento** (un documento malo no oculta a los demás).
- **Socios comerciales:** un cliente o proveedor se configura con sus IDs de intercambio (calificador:ID, el suyo y el nuestro), documentos habilitados y modo prueba/producción. Clientes: 850/810/856; proveedores: 850.
- **Salientes:** `POST edi/purchase-orders/:id/850` (OC aprobada), `edi/invoices/:id/810` (factura o nota de crédito contabilizada), `edi/deliveries/:id/856`; cada mensaje queda en el registro con su número de control y se audita.
- **Entrantes:** `POST edi/inbound` identifica al socio por el ISA, valida el sobre y procesa cada documento: **850 → pedido de venta en borrador** (artículos por SKU, unidad X12→unidad del sistema, precio del socio, `customer_po` = nº de OC); rechaza duplicados (mismo intercambio o misma OC), SKU desconocidos y cantidades inválidas, **sin crear nada parcial**; devuelve un **997** (A/R) para el socio. Un **997** recibido marca como acusado/rechazado el documento enviado.
- **Formatos bancarios:** ya existían NACHA (pagos ACH), importación OFX/CSV/BAI2 y cheques; se añade **Positive Pay** (`GET edi/bank/positive-pay?batchId`, CSV con cuenta, nº de cheque, fecha, importe, beneficiario y marca V para anulados) para lotes de cheques liberados; el número de cuenta se descifra solo ahí y la exportación se audita.

**Límites v1:** no hay transporte (AS2/SFTP/VAN): el archivo se descarga/pega y el cliente lo entrega por su canal; solo 850 entrante (810/856 entrantes de proveedores quedan fuera); sin mapeos por socio ni cambios 860/865; la facturación electrónica gubernamental (p. ej. CFDI, Factur-X) no aplica al mercado US/PR; el formato exacto de Positive Pay varía por banco (columnas configurables en una versión posterior).
