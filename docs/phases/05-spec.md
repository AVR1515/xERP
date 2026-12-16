# Fase 5 — Inventario y almacenes

## T5.1 — Almacenes, ubicaciones, movimientos y transferencias (`modules/inv/*`, UI `apps/web/src/inventory`)

- **Almacenes** (`/inv/warehouses`): código único por empresa (mayúsculas), dirección, bandera `allowNegative` (por defecto **no** se permite existencia negativa), estado activo/inactivo y bloqueo optimista (`version`). Al crear uno se genera la ubicación `MAIN`. No se puede desactivar un almacén con existencias.
- **Ubicaciones** (`/inv/locations`): jerarquía (`parentId` dentro del mismo almacén) con clase `zone/aisle/rack/bin/receiving/shipping/quarantine`; `isStorable` decide si admite existencias.
- **Almacén en tránsito**: almacén de sistema (`TRANSIT`, `is_transit`) creado de forma perezosa por empresa; solo lo mueven las transferencias. No admite ubicaciones nuevas ni edición.
- **Tipos de movimiento** (`/inv/movement-types`): sembrados por empresa: `RECEIPT` (entrada), `ISSUE` (salida), `ADJUSTMENT` (ajuste con signo), `TRANSFER_OUT/IN` (solo transferencias). Se pueden añadir tipos propios `in/out/adjust` y desactivarlos.
- **Libro de existencias** (`inv_stock_moves`): **solo se agrega** (triggers rechazan UPDATE/DELETE/TRUNCATE). Cada fila tiene producto, variante, ubicación, cantidad con signo en la **unidad base** del producto, fecha, tipo, origen (`source_type/source_id`) y usuario. `inv_stock_levels` se mantiene en la misma transacción con un upsert atómico; si el saldo resultante es negativo y el almacén no lo permite, se revierte todo el movimiento (todas las líneas).
- **Movimientos** (`POST /inv/moves`): líneas con `uomId` opcional (se convierte a la unidad base con la lógica de empaques de T2.2); solo productos de tipo `goods`; precisión máxima 6 decimales tras la conversión. Consultas: `GET /inv/moves` (filtros), `GET /inv/stock`, `GET /inv/stock/summary`.
- **Transferencias entre almacenes** (`/inv/transfers`): borrador → **en tránsito** → **recibida** (o cancelada). Numeración `TRF-{YYYY}-{N:6}`. *Enviar* descarga el origen y carga el almacén en tránsito; *recibir* admite recepciones **parciales** por línea (no más de lo enviado) y la transferencia pasa a recibida al completarse; *cancelar* un borrador no mueve nada y cancelar una transferencia en tránsito devuelve lo no recibido a su ubicación de origen. Todo queda en el libro con referencia a la transferencia.
- Permisos: `inv.warehouses.read/manage`, `inv.moves.read/post`, `inv.transfers.read/manage`. Auditoría de cada creación, movimiento y cambio de estado.
- Fuera de alcance de T5.1: lotes/series (T5.2), valoración y contabilización (T5.3/T5.5), reservas y conteos (T5.4). El módulo web usa el atajo `v` y la licencia `inv`.

## T5.2 — Lotes, series, vencimientos y trazabilidad (`modules/inv/*`, pestaña «Lotes y series»)

- **Control por producto** (`PUT /inv/tracking/:productId`): `none`, `lot` o `serial`, con `requiresExpiry` y `shelfLifeDays`. No se puede cambiar el modo mientras haya existencias.
- **Lotes** (`inv_lots`): número único por producto (sin distinguir mayúsculas), fechas de fabricación y vencimiento, estado `active`/`quarantine`. Un número de lote nuevo en una entrada crea el lote; si el producto exige vencimiento se requiere la fecha o se calcula como fabricación + vida útil. Los saldos (`inv_stock_levels`) y el libro llevan `lot_id`.
- **Bloqueos**: una **salida** (`ISSUE`) de un lote en cuarentena o vencido (a la fecha del movimiento) se rechaza; los **ajustes** sí se permiten para dar de baja ese stock.
- **Series** (`inv_serials`): cada unidad con estado `in_stock`/`out` y ubicación actual; la cantidad debe ser entera e igual al número de series; una serie en existencia no puede volver a entrar; reingresa tras una salida (p. ej. devolución). Cada movimiento enlaza sus series (`inv_move_serials`).
- **Transferencias**: las líneas llevan lote/series; las series se reciben **completas** (sin recepción parcial).
- **Trazabilidad**: `GET /inv/lots/:id/trace` (dónde está, de dónde vino, a dónde fue, historial completo) y `GET /inv/serials/trace` (historial de una serie). Selección **FEFO** (`GET /inv/pick-suggestions`): primero lo que vence antes, sin lotes en cuarentena/vencidos ni stock en tránsito. `GET /inv/lots?expiringWithinDays=N` lista lotes por vencer (incluye los ya vencidos).
- Permisos: `inv.lots.read/manage`. La genealogía hacia producción/ventas (documentos origen) se completa cuando existan esos módulos; el libro ya guarda `source_type/source_id`.

## T5.3 — Valoración, costos landed y revaluaciones (`modules/inv/valuation*.ts`, pestaña «Valuación»)

- **Método por producto** (`PUT /inv/valuation/:productId`): `fifo` (PEPS), `avg` (promedio móvil, por defecto) o `standard` (con costo estándar). Solo se cambia con existencia cero; el costo estándar de un producto con stock se cambia por revaluación.
- **Posición valorizada** (`inv_valuation_positions`): cantidad y valor por producto, a nivel empresa (todas las ubicaciones, incluido el tránsito) en moneda base con 2 decimales (half-even). **Las transferencias no se costean** (no cambian cantidad ni valor totales). Invariante probado: cantidad valorizada = suma de `inv_stock_levels`; valor = suma del subledger.
- **Capas** (`inv_cost_layers`): una por entrada, con `qty_remaining` y `value_remaining`. Las salidas consumen siempre las capas más antiguas (para el costo FIFO real y para repartir costos landed); con promedio/estándar el valor liberado sale de la posición y la última unidad libera el valor restante exacto.
- **Costo de las entradas**: `unitCost` por unidad de la línea (se convierte a unidad base si se usa otra unidad); si falta, se usa el costo vigente (promedio o último costo). Con costo estándar, el inventario entra al estándar y la diferencia se registra como **variación de precio de compra** (`variance`). No se permite salir más de la existencia valorizada total de la empresa.
- **Subledger** (`inv_cost_entries`, solo se agrega): `receipt`, `issue`, `adjust_in/out`, `landed`, `revaluation`, con `value` (efecto en inventario) y `variance` (efecto en resultados: PPV, landed ya consumido). Es la base de la contabilización de T5.5.
- **Costos landed** (`/inv/landed-costs`): cargos (flete, aranceles, seguro…) prorrateados por cantidad o por valor sobre entradas elegidas; el reparto suma exactamente (el residuo va al mayor peso). Lo que aún está en existencia se capitaliza; lo ya consumido se envía a resultados (`expensed_part`); con costo estándar todo va a variación. Numeración `LC-{YYYY}-{N:5}`.
- **Revaluación** (`POST /inv/valuation/:id/revalue`): estándar → nuevo costo y ajuste de lo existente; FIFO/promedio → ajuste total repartido entre las capas vigentes (no puede dejar el valor negativo).
- Reportes: `GET /inv/valuation` (valor total y por producto), `/valuation/:id/layers`, `/valuation/entries`.
- Permisos: `inv.valuation.read/manage`, `inv.landed.manage`. El stock previo a T5.3 se migra con valor cero (capa de apertura) hasta que se revalúe.
- Limitaciones: costos en moneda base; sin costeo por lote; el promedio reparte landed con la mecánica de capas (aproximación documentada).

## T5.4 — Disponibilidad, reservas y conteos (`modules/inv/availability.service.ts`, `counts.service.ts`, pestañas «Disponibilidad» y «Conteos»)

- **Disponibilidad** (`GET /inv/availability`): por producto y almacén: existencia, parte bloqueada (lotes en cuarentena o vencidos), reservado y **disponible para prometer** = utilizable − reservado. El stock en tránsito no cuenta.
- **Reservas** (`/inv/reservations`): por producto y almacén (opcionalmente un lote), con origen (`sourceType/sourceId`: pedido de venta, orden de producción…), referencia y vencimiento. Reservar más de lo disponible se rechaza; un bloqueo asesor por producto/almacén evita carreras. Se pueden **liberar** (total o parcial), **cumplir** (`/fulfill` emite el `ISSUE` y consume la reserva en la misma transacción) y **vencer** (`/expire`; las vencidas dejan de contar de inmediato).
- **Protección del stock reservado**: una salida o transferencia que deje la existencia del almacén por debajo de lo reservado se rechaza; los ajustes (realidad física) no se bloquean.
- **Conteos** (`/inv/counts`): completo (almacén/ubicación) o **cíclico** (productos elegidos). Al crear se toma una **foto** de las existencias (se excluyen productos con serie); se capturan cantidades (`PUT lines`), se pueden añadir hallazgos (`POST lines`), y hay modo **ciego** (oculta cantidades del sistema mientras se cuenta). La diferencia se valora al costo vigente.
- **Contabilización** (`POST /post`, permiso `inv.counts.post` separado de `inv.counts.manage`): un `ADJUSTMENT` por línea con diferencia = contado − foto, de modo que los movimientos ocurridos durante el conteo se conservan; exige todas las líneas contadas salvo `skipUncounted`. Cada ajuste pasa por la valoración (T5.3) y queda enlazado a la línea.
- **Plan cíclico** (`GET /inv/counts/cycle-suggestions`): clasificación **ABC** por valor (80 % A, 15 % B, resto C) y frecuencia 30/90/180 días según la fecha del último conteo contabilizado.
- Permisos: `inv.reservations.read/manage`, `inv.counts.read/manage/post`.
