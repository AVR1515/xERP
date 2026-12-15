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

## T3.3 — Asientos manuales

- **Modelo**: `gl_journals` + `gl_journal_lines`; una línea es débito **o** crédito (> 0). Cada asiento tiene moneda propia y **tipo de cambio único** hacia la moneda base de la compañía (explícito o el último de `loc_exchange_rates` anterior a la fecha). Los importes se guardan en moneda del asiento y en base; la conversión usa half-even y, si el redondeo deja una diferencia de hasta una unidad mínima por línea, la absorbe la línea mayor del lado deficitario (en caso contrario el asiento está realmente descuadrado). Se respeta la cantidad de decimales de la moneda (p. ej. JPY = 0).
- **Flujo**: `draft → (submit) → approved | pending_approval → approved | rejected → (post) → posted`. Si existe una política activa de `gl_journal` que cubra el monto (débito total en base), `submit` crea la solicitud de aprobación (T1.9); si no hay política, el asiento queda aprobado directamente. La decisión llega por `ApprovalsService.onDecision`; un asiento rechazado vuelve a borrador al editarse. **Contabilizar** (`gl.journals.post`, permiso distinto de crear) re-valida todo, asigna el **número correlativo sin huecos** (serie `GL_JOURNAL`, formato por defecto `JE-{YYYY}-{N:6}`, creada si falta) y fija el periodo.
- **Validaciones** (`submit`, `post`, `GET /gl/journals/:id/check`): ≥ 2 líneas, débitos = créditos > 0, periodo abierto para `gl` (T3.2), cuentas contabilizables y activas, **cuentas de control** rechazadas en asientos manuales, centro de costo/fondo/dimensiones (T3.1).
- **Inmutabilidad**: triggers de base de datos impiden modificar o borrar un asiento contabilizado y sus líneas (solo se permite enlazar `reversed_by_id`, para T3.5). Los borradores se eliminan de forma lógica.
- **Adjuntos**: mediante el servicio de plataforma (`/records/gl_journal/:id/attachments`).
- **Preparado para T3.4**: columnas `source`/`source_ref` con índice único (idempotencia por evento) y `reverses_id`/`reversed_by_id` para T3.5.
- Permisos: `gl.journals.read|create|post`.

## T3.4 — Motor de contabilización por eventos

- **Principio**: los módulos de negocio nunca escriben asientos; emiten **eventos** (`POST /gl/events` o `PostingService.emit`) y el motor los convierte en asientos según **reglas configurables**.
- **Reglas** (`gl_posting_rules`, `/gl/posting-rules`): por `eventType`, `priority` y `conditions` (`eq, ne, gt, gte, lt, lte, exists, in` sobre rutas del payload); gana la primera regla activa que coincide. Cada línea: lado, cuenta (`accountId` fija o `accountPath` = código de cuenta tomado del payload), **monto como expresión** (`invoice.subtotal + invoice.tax?`, `+ − × ÷`, paréntesis, `ruta?` = 0 si falta; evaluada con decimales exactos por un parser propio, sin `eval`), memo y descripción con plantilla, centro de costo/fondo (id o código del payload) y dimensiones desde el payload. Al guardar se valida sintaxis, cuentas contabilizables y que haya al menos un débito y un crédito.
- **Evento** (`gl_events`): `eventType`, `sourceModule`, `sourceRef` (clave de idempotencia), fecha, moneda/tipo de cambio opcional y payload (con hash). Estados: `posted`, `failed` (con motivo), `skipped`.
- **Idempotencia y reproducibilidad**: único por (compañía, tipo, `sourceRef`) + bloqueo asesor por clave: reenviar o enviar en paralelo el mismo evento devuelve el mismo asiento sin duplicar; el mismo `sourceRef` con payload distinto → 409. Los asientos llevan `source = event:<tipo>` y `source_ref` con índice único. Mismas reglas + mismo evento ⇒ mismas líneas.
- **Contabilización**: `JournalsService.postSystem` crea, valida (periodo abierto, cuentas, dimensiones, balance), aprueba y contabiliza en un paso (sin aprobación humana; los asientos del sistema pueden usar cuentas de control). Si falla algo, el evento queda `failed` con el motivo y **no queda ningún asiento**; tras corregir (abrir periodo, crear cuenta, ajustar regla) se reintenta con `POST /gl/events/:id/retry` o `/gl/events/retry-failed`.
- **Vista previa** sin escribir nada: `POST /gl/events/preview` devuelve líneas, balance y si se aceptaría hoy.
- **Rechazos**: regla que no cuadra para el evento, montos negativos (usar el lado opuesto), cuenta/centro/fondo inexistente, ninguna regla aplicable.
- Permisos: `gl.posting.read|manage`, `gl.events.read|submit`.

## T3.5 — Reversos, recurrentes, ajustes, reclasificaciones y revaluación

- **Reverso** (`POST /gl/journals/:id/reverse {date}`, `gl.journals.reverse`): solo asientos contabilizados, una vez, nunca sobre otro reverso ni antes de la fecha original; publica el espejo (débito↔crédito, misma moneda y tipo de cambio, `kind = reversal`, `reverses_id`) y enlaza el original (`reversed_by_id`, único cambio permitido por el trigger de inmutabilidad). Si el periodo destino no está abierto falla sin dejar nada.
- **Reverso automático**: `auto_reverse_on` en el asiento (accruals): `processAutoReversals` publica los vencidos (cada 15 min fuera de pruebas y `POST /gl/journals/process-auto-reversals`); si la fecha original ya no se puede usar, reintenta con la fecha actual; los que fallan se informan y se reintentan.
- **Ajustes**: `kind = adjusting` + `adjustmentPeriod` publican en el **periodo 13** de ajustes (T3.2), nunca en el regular.
- **Reclasificación** (`POST /gl/journals/reclass`): mueve un monto entre cuentas/centros de costo/fondos/dimensiones; el sentido (débito/crédito) se deduce del saldo normal de la cuenta origen; queda como borrador y sigue el flujo normal de aprobación.
- **Recurrentes** (`gl_recurring_templates`, `/gl/recurring`): semanal/mensual/trimestral/anual con día ancla (31 → 28/29 en meses cortos), fecha fin, pausa, `autoPost` (publica) o borrador para revisión, `autoReverse` (reverso el primer día del mes siguiente). `run` pone al día las ocurrencias vencidas en orden; cada una es idempotente (`recurring` + `<plantilla>:<fecha>`); un fallo (p. ej. periodo cerrado) se guarda en `last_error`, no avanza `next_run` y se reintenta.
- **Revaluación de moneda extranjera** (`POST /gl/revaluation`): cuentas marcadas `is_fx_revalue` se reexpresan por moneda al tipo de cierre (`valor extranjero × tasa − saldo base`); asiento `revaluation` contra la cuenta de ganancia/pérdida no realizada, con reverso automático al día siguiente (cada corrida parte del saldo a tipo histórico). Garantías: `dryRun`, idempotente por (`asOf`, libro), bloquea si existe una revaluación anterior sin revertir y falla explícitamente si falta algún tipo de cambio.
- Permisos: `gl.journals.reverse`, `gl.recurring.read|manage`, `gl.revaluation.run`.

## T3.6 — Libro mayor, balanza y estados financieros

Todos los reportes leen **solo asientos contabilizados** (`posted`), en moneda base de la compañía, y admiten filtros por libro (`bookId`), fondo (`fundId`) y centro de costo (`costCenterId`). Permiso: `gl.reports.read`.

| Endpoint | Descripción |
|---|---|
| `GET /gl/reports/trial-balance?from&to` | Balanza de comprobación: saldo inicial, débitos, créditos y saldo final por cuenta; `balanced` verifica que débitos = créditos. `includeZero` muestra cuentas sin movimiento. |
| `GET /gl/reports/ledger?accountId&from&to` | Mayor de una cuenta con saldo inicial, saldo corrido, origen (`source`, `sourceRef`), moneda original e importe en moneda extranjera. Paginado (`limit`, `offset`, `truncated`). |
| `GET /gl/reports/income-statement?from&to` | Estado de resultados jerárquico; comparativo opcional (`compareFrom`/`compareTo`). |
| `GET /gl/reports/balance-sheet?asOf` | Balance general jerárquico. Incluye `unclosedEarnings` (resultado del ejercicio aún no cerrado) para que activos = pasivos + patrimonio. |
| `GET /gl/reports/drilldown/:journalId` | Asiento con sus líneas y su origen: `manual` o el evento contable (con payload) que lo generó. |

Reglas (`report-rules.ts`): saldo natural según el balance normal de la cuenta (las cuentas contra-activo salen en negativo), acumulación jerárquica hijo→padre, ramas sin importe omitidas salvo `includeZero`.

## T3.7 — Cierres mensual y anual

- **Cierre mensual**: ya cubierto por T3.2 (`POST /gl/periods/:id/close`, en orden, por módulo). Un período cerrado rechaza asientos (400 al enviar/contabilizar).
- **Cierre anual** (`POST /gl/fiscal-years/:id/close`, permiso `gl.periods.close_year`; `{ retainedEarningsAccountId?, dryRun? }`, por defecto cuenta 3200):
  1. Precondiciones: el año anterior está cerrado; no hay asientos sin contabilizar en el año; todos los períodos regulares salvo el último están cerrados; el período de ajuste (si existe) o el último período regular está abierto para recibir los asientos de cierre.
  2. Por **libro** y por **fondo** se genera un asiento `kind = 'closing'` (fuente `gl.year_close`, idempotente) con fecha de fin de año: cada cuenta de ingreso/gasto se lleva a cero (conservando fondo, centro de costo y dimensiones) y la diferencia va a utilidades retenidas bajo el mismo fondo.
  3. Se cierran los períodos restantes y el año pasa a `closed` (no se pueden reabrir períodos); se registra en `gl_year_closings` con auditoría. `dryRun` solo muestra el plan y la utilidad neta.
  4. Reintentar tras un fallo parcial es seguro (asientos idempotentes).
- Los **estados** no cambian: el estado de resultados excluye los asientos de cierre (sigue mostrando el año), el balance muestra la utilidad en `3200` y `unclosedEarnings = 0`; el mayor sí muestra los asientos de cierre.
- **Saldos iniciales** (`GET /gl/fiscal-years/:id/opening-balances`): saldos de activos, pasivos y patrimonio arrastrados desde todo lo anterior al primer día del año; `balanced` y `unclosedPriorYears` (años previos sin cerrar con resultados pendientes). Las cuentas de resultados inician en cero.
- Fuera de alcance (T13.5): reapertura de un año cerrado y cierres avanzados entre libros paralelos.
