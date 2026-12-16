# Fase 6 — Compras (`proc`) · especificación

## T6.1 — Solicitudes de compra con aprobación

- **Modelo** (migración 0035): `proc_requisitions` (número `PR-{YYYY}-{N:5}`, solicitante, departamento, fecha, fecha requerida, moneda base, justificación, total estimado, `approval_id`, versión) y `proc_requisition_lines` (producto o descripción libre, cantidad, UdM, precio unitario estimado, importe = cantidad × precio redondeado a 2 decimales half-even, proveedor sugerido, almacén, cuenta contable, fecha necesaria, `ordered_qty` reservado para T6.2).
- **Estados**: `draft → pending_approval → approved | rejected`; `rejected` vuelve a editarse (pasa a `draft`) y se reenvía; `cancelled`; `ordered` (lo asignará T6.2 al convertir en órdenes de compra).
- **Aprobación**: usa el motor de T1.9 con `entityType = proc_requisition` y el total estimado como monto. Sin política aplicable se aprueba al instante; con política se crea la solicitud de aprobación y el resultado actualiza el estado por evento (auditado).
- **Control de acceso**: `proc.requisitions.read`; `proc.requisitions.create` permite crear y gestionar **solo las propias**; `proc.requisitions.manage_all` (compradores) actúa sobre las de cualquiera. Cancelar una solicitud pendiente cancela también su solicitud de aprobación; no se puede cancelar si ya hay cantidad ordenada.
- **Validaciones**: al menos una línea; cada línea con producto (comprable y activo) o descripción; fecha requerida no pasada para enviar; proveedor/almacén/cuenta de la misma empresa; bloqueo optimista (`version`).
- **API**: `GET/POST /proc/requisitions`, `GET/PATCH /proc/requisitions/:id`, `POST …/submit`, `POST …/cancel`. **UI**: módulo "Compras" → "Solicitudes de compra" (filtros, creación/edición con líneas, envío, cancelación).
