# Fase 6 — Compras (`proc`) · especificación

## T6.1 — Solicitudes de compra con aprobación

- **Modelo** (migración 0035): `proc_requisitions` (número `PR-{YYYY}-{N:5}`, solicitante, departamento, fecha, fecha requerida, moneda base, justificación, total estimado, `approval_id`, versión) y `proc_requisition_lines` (producto o descripción libre, cantidad, UdM, precio unitario estimado, importe = cantidad × precio redondeado a 2 decimales half-even, proveedor sugerido, almacén, cuenta contable, fecha necesaria, `ordered_qty` reservado para T6.2).
- **Estados**: `draft → pending_approval → approved | rejected`; `rejected` vuelve a editarse (pasa a `draft`) y se reenvía; `cancelled`; `ordered` (lo asignará T6.2 al convertir en órdenes de compra).
- **Aprobación**: usa el motor de T1.9 con `entityType = proc_requisition` y el total estimado como monto. Sin política aplicable se aprueba al instante; con política se crea la solicitud de aprobación y el resultado actualiza el estado por evento (auditado).
- **Control de acceso**: `proc.requisitions.read`; `proc.requisitions.create` permite crear y gestionar **solo las propias**; `proc.requisitions.manage_all` (compradores) actúa sobre las de cualquiera. Cancelar una solicitud pendiente cancela también su solicitud de aprobación; no se puede cancelar si ya hay cantidad ordenada.
- **Validaciones**: al menos una línea; cada línea con producto (comprable y activo) o descripción; fecha requerida no pasada para enviar; proveedor/almacén/cuenta de la misma empresa; bloqueo optimista (`version`).
- **API**: `GET/POST /proc/requisitions`, `GET/PATCH /proc/requisitions/:id`, `POST …/submit`, `POST …/cancel`. **UI**: módulo "Compras" → "Solicitudes de compra" (filtros, creación/edición con líneas, envío, cancelación).

## T6.2 — RFQ, cotizaciones, comparativo, órdenes de compra, contratos marco y órdenes abiertas

- **Modelo** (migración 0036): `proc_rfqs/_lines/_vendors`, `proc_quotes/_lines`, `proc_purchase_orders/proc_po_lines` (con `received_qty` e `invoiced_qty` reservados para T6.3/T6.4) y `proc_agreements/_lines`.
- **RFQ** (`/proc/rfqs`): número `RFQ-{YYYY}-{N:5}`; se crea desde una solicitud **aprobada** (copia solo lo aún no ordenado) o con líneas manuales; proveedores invitados (deben ser proveedores). Estados `draft → sent → awarded | closed | cancelled`. Las cotizaciones (`POST …/quotes`) solo se aceptan con la RFQ enviada y de proveedores invitados; un proveedor puede revisar su oferta (reemplaza la anterior) y dejar líneas sin cotizar.
- **Comparativo** (`GET …/comparison`): por línea el precio de cada oferta y cuál es la más baja; por proveedor el total, si cubre todas las líneas y cuántas líneas gana; `cheapestComplete` = oferta completa más barata.
- **Adjudicación** (`POST …/award`, permiso `proc.rfqs.award`): se elige oferta por línea (adjudicación dividida) y se crea **una orden en borrador por proveedor** con los precios cotizados; las ofertas pasan a `awarded`/`rejected`. Cotizaciones vencidas se rechazan.
- **Órdenes de compra** (`/proc/purchase-orders`, `PO-{YYYY}-{N:5}`): borrador → aprobación (motor T1.9, entidad `proc_purchase_order`, monto = total) → `approved`; `rejected` se corrige y reenvía; `cancelled`; `closed`. El estado `partially_received/received` lo asignará T6.3 (`receiptStatus`). Las líneas con `requisitionLineId` consumen cantidad de la solicitud (nunca más de lo pedido) y la solicitud pasa a `ordered` al cubrirse; cancelar la orden devuelve la cantidad.
- **Contratos marco** (`/proc/agreements`, `BPA-{YYYY}-{N:4}`): proveedor, vigencia, límite de monto opcional, líneas con precio pactado y cantidad máxima opcional. Una orden con `agreementId` (liberación) toma el precio pactado (otro precio se rechaza), exige contrato activo, vigente en la fecha de la orden y del mismo proveedor, y respeta cantidad máxima y límite acumulados; editar o cancelar la liberación ajusta lo consumido. Un contrato activo vencido se informa como `expired`.
- **Órdenes abiertas** (`GET /proc/purchase-orders/open`): líneas de órdenes aprobadas/parcialmente recibidas con cantidad y valor pendientes.
- Limitaciones: los impuestos se calculan en la factura (T6.4/AP), no en la orden; sin multimoneda (moneda base de la empresa).
- Permisos: `proc.rfqs.read/manage/award`, `proc.orders.read/manage`, `proc.agreements.read/manage`. El que envía una orden a aprobación no puede aprobarla (separación de funciones del motor de aprobaciones).

## T6.3 — Recepciones, devoluciones a proveedor y recepciones parciales

- **Modelo** (migración 0037): `proc_receipts/_lines` (inmutables) y `proc_returns/_lines`. Numeración `GR-{YYYY}-{N:6}` y `VR-{YYYY}-{N:5}` (sin garantía de ausencia de huecos).
- **Recepción** (`POST /proc/receipts`, permiso `proc.receipts.post`): sobre una orden `approved` o `partially_received`; por línea cantidad (≤ pendiente; no se permite sobre-recepción), ubicación (por defecto la ubicación `MAIN` del almacén de la línea/orden), lote/vencimiento y series. Las líneas de bienes generan un movimiento `RECEIPT` de inventario **al precio de la orden** (convertido a la unidad base) dentro de la **misma transacción**; las líneas de servicio/sin producto solo avanzan la cantidad recibida. Una recepción fallida no deja nada (stock, número usado salvo hueco, cantidades).
- **Estado de la orden**: tras cada recepción o devolución se recalcula `approved → partially_received → received` (`receiptStatus`); las cerradas/canceladas no cambian. La cantidad devuelta vuelve a quedar pendiente y puede recibirse de nuevo.
- **Contabilidad**: la recepción alimenta la valuación y, vía T5.5, el asiento Dr Inventario / Cr **Recibido no facturado (GRNI)**; la conciliación inventario–mayor se mantiene en 0.00.
- **Devolución a proveedor** (`POST /proc/returns`): por línea de recepción, cantidad ≤ recibida − ya devuelta, motivo obligatorio, lote heredado de la recepción y series explícitas para productos con serie. Genera un movimiento `VENDOR_RETURN` (nuevo tipo de sistema, salida) valorado al costo vigente; su asiento es **Dr GRNI / Cr Inventario** (no costo de ventas). Falla con 409 si ya no hay existencia.
- Consultas: `GET /proc/receipts[?poId&vendorId]`, `/proc/receipts/:id`, `/proc/returns[?poId]`, `/proc/returns/:id`. UI: pestaña "Recepciones" y botón "Recibir mercancía" en la orden.
- Limitaciones: sin tolerancia de sobre-recepción (las tolerancias llegan con el cotejo 3-way, T6.4); una devolución se valora al costo vigente, que puede diferir del precio de la recepción original.
- Permisos: `proc.receipts.read`, `proc.receipts.post`.
