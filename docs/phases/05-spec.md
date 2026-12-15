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
