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
