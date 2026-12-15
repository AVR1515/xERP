# Fase 3 — Contabilidad general (`gl`) · especificación implementada

## T3.1 — Plan de cuentas, libros, dimensiones, centros de costo y fondos

- **Libros** (`gl_books`, `/gl/books`): GAAP, IFRS, fiscal, gerencial u otro; exactamente uno **primario** por compañía (índice único parcial). El primero creado es primario; el primario no puede desactivarse. Todos los libros comparten el mismo plan de cuentas; las diferencias entre libros se registran con asientos de ajuste por libro (T3.3/T3.5).
- **Plan de cuentas** (`gl_accounts`, `/gl/accounts`): jerárquico (`parent_id`), tipo (activo, pasivo, patrimonio, ingreso, gasto), **saldo normal** derivado del tipo y sobrescribible para cuentas de contrapartida (depreciación acumulada, provisión de incobrables, descuentos en ventas). Reglas: el hijo tiene el mismo tipo que el padre; una cuenta con hijos no es contabilizable y una contabilizable no puede tener hijos; sin ciclos; código único por compañía; bloqueo optimista (`version`); borrado lógico solo sin hijos. `is_control` marca cuentas de control de subauxiliares (se hará cumplir en T3.3). Plantilla estándar US (`POST /gl/accounts/seed-standard`, idempotente) con cuentas para sales/use tax, IVU de Puerto Rico y activos netos con/sin restricciones de donante.
- **Dimensiones configurables** (`gl_dimensions` + valores): p. ej. PROYECTO, REGIÓN. Cada cuenta puede **exigir** o **prohibir** dimensiones (`PUT /gl/accounts/:id/dimensions`).
- **Centros de costo** jerárquicos y **fondos** (sin restricción / temporalmente / permanentemente restringido, con vigencia).
- **Validación de líneas** (`GlService.validateLine`, `POST /gl/check-line`): cuenta contabilizable y activa, centro de costo/fondo activos, fecha dentro de la vigencia del fondo, valores de dimensión existentes y reglas requeridas/prohibidas. Es el punto único que usarán los asientos (T3.3).
- **Permisos**: `gl.chart.read`, `gl.chart.manage`. Todo cambio se audita.

## T3.2 — Calendario contable y periodos

- **Año fiscal** (`gl_fiscal_years`) con 12 periodos mensuales a partir del mes de inicio de la compañía (`fiscal_year_start_month`) o uno indicado; opcionalmente un **periodo 13 de ajustes** (mismas fechas que el último periodo; se contabiliza solo al pedirlo explícitamente). El año se nombra por el año calendario en que termina (`FY2026`). Sin solapamientos (bloqueo asesor por compañía).
- **Estados de periodo**: `future → open → closed → (reopen) open`, `closed → locked` (definitivo). Cierre **en orden**: no se cierra un periodo regular si hay uno anterior (incluso de otro año) abierto o futuro. Reabrir requiere `gl.periods.reopen` y no es posible si el año está cerrado; bloquear requiere `gl.periods.lock`. `POST /gl/fiscal-years/:id/lock` bloquea todo el año solo si todos sus periodos están cerrados.
- **Estado por módulo** (`gl_period_modules`): un periodo abierto puede cerrarse para `ap`, `ar`, `inventory`, etc. (`PUT /gl/periods/:id/modules/:module`).
- **Punto único de verificación**: `PeriodsService.check/assertPostable(companyId, date, module, adjustment)` y `GET /gl/period-check`; lo usarán asientos y subauxiliares (T3.3+).
- Permisos: `gl.periods.read|manage|reopen|lock`. Cada transición queda auditada (estado anterior y nuevo).
