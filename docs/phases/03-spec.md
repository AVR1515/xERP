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
