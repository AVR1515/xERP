# Fase 2 — Datos maestros (especificación implementada)

## T2.1 Terceros unificados (`/parties`)
- Un registro por persona/empresa con varios roles a la vez (cliente, proveedor, empleado, otro); código único por empresa; soft delete y bloqueo optimista.
- **ID fiscal** (EIN `NN-NNNNNNN`, SSN/ITIN con reglas de validez, u otro): cifrado AES-256-GCM, índice ciego HMAC para búsqueda/duplicados (T2.5), la API solo muestra los últimos 4 (`**-***3456`).
  `POST /parties/:id/reveal-tax-id` (permiso `md.parties.reveal`) devuelve el valor completo y queda auditado. La auditoría nunca contiene el número.
- Contactos, direcciones (principal por tipo) y cuentas bancarias (ruta ABA con dígito verificador; número de cuenta cifrado, solo últimos 4; revelar = permiso + auditoría).
- Clasificaciones: etiquetas (T1.6, `entityType=party`) y campos personalizados (T1.8).
- UI: módulo *Datos maestros → Clientes y proveedores* (lista con filtros por rol, alta, ficha).
