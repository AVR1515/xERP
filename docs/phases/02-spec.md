# Fase 2 — Datos maestros (especificación implementada)

## T2.1 Terceros unificados (`/parties`)
- Un registro por persona/empresa con varios roles a la vez (cliente, proveedor, empleado, otro); código único por empresa; soft delete y bloqueo optimista.
- **ID fiscal** (EIN `NN-NNNNNNN`, SSN/ITIN con reglas de validez, u otro): cifrado AES-256-GCM, índice ciego HMAC para búsqueda/duplicados (T2.5), la API solo muestra los últimos 4 (`**-***3456`).
  `POST /parties/:id/reveal-tax-id` (permiso `md.parties.reveal`) devuelve el valor completo y queda auditado. La auditoría nunca contiene el número.
- Contactos, direcciones (principal por tipo) y cuentas bancarias (ruta ABA con dígito verificador; número de cuenta cifrado, solo últimos 4; revelar = permiso + auditoría).
- Clasificaciones: etiquetas (T1.6, `entityType=party`) y campos personalizados (T1.8).
- UI: módulo *Datos maestros → Clientes y proveedores* (lista con filtros por rol, alta, ficha).

## T2.2 Catálogo de productos y servicios (`/catalog`)
- **Unidades**: familias con una unidad raíz y unidades derivadas con factor exacto (decimal.js, redondeo half-even a 10 decimales); sin cadenas; `GET /catalog/convert` convierte dentro de una familia y rechaza entre familias. Empaques por producto (`caja = 24 EA`) sobrescriben la conversión genérica.
- **Categorías** jerárquicas y **atributos** con lista de opciones.
- **Productos**: tipos `goods | service | non_stock`, SKU único (insensible a mayúsculas, compartido con variantes), compra/venta, soft delete, bloqueo optimista.
- **Variantes**: el producto declara sus atributos de variante; cada variante debe fijar exactamente esos atributos con opciones válidas y la combinación es única. Los atributos y la unidad base quedan congelados cuando ya existen variantes/empaques/códigos.
- **Códigos de barras**: EAN-13 / UPC-A con dígito verificador GS1, Code 128; únicos por empresa; `GET /catalog/barcodes/:code` para lectores.

## T2.3 Condiciones comerciales (`/commercial`)
- **Condiciones de pago**: días de vencimiento, fin de mes (EOM), descuento por pronto pago (% y ventana); `GET /payment-terms/:id/dates?date=` calcula vencimiento y fecha de descuento (calendario UTC, años bisiestos).
- **Métodos de pago** (efectivo, cheque, ACH, wire, tarjeta, otro) y **términos de entrega** (carga de Incoterms® 2020 con un clic).
- **Listas de precios** de venta/compra: moneda, vigencia, una predeterminada por tipo; precios por producto/variante/unidad con **escalones por cantidad**.
  `GET /commercial/price` resuelve: lista del tercero → predeterminada, vigencia por fecha, variante > producto, unidad exacta > convertida (razón exacta), escalón más alto alcanzado.
- **Valores por defecto del tercero** (`PUT /commercial/parties/:id/defaults`): condiciones de pago, método, entrega y listas de precios de venta/compra.

## T2.4 — Importación / exportación masiva

- **Flujo**: `POST /data/imports/:entity/preview?format=csv|xlsx` (cuerpo = bytes del archivo) valida todo y guarda un *job* (`md_import_jobs`) sin escribir datos → `POST /data/imports/:id/commit` crea las filas válidas una a una usando los servicios normales (todas las reglas y auditoría aplican) → `POST /data/imports/:id/undo` elimina (soft delete) lo creado, salvo registros editados después (versión ≠ 1), que se conservan y se informan. `DELETE /data/imports/:id` cancela una previsualización.
- **Entidades**: `parties` y `products`. Plantilla CSV en `GET /data/templates/:entity`. Cabeceras normalizadas (mayúsculas/espacios tolerados); columnas desconocidas se ignoran y se informan.
- **Errores por fila**: formato, referencias (categoría/unidad por código), duplicados contra la base y dentro del archivo. Máx. 5000 filas por importación.
- **Exportación**: `GET /data/export/:entity?format=csv|xlsx`. Los NIF/SSN **nunca** se exportan en claro (solo `***1234`). Las celdas que empiezan con `= + - @` se prefijan con `'` (inyección de fórmulas).
- **Permisos**: `md.data.import` (más `md.parties.manage` / `md.catalog.manage` según la entidad) y `md.data.export`.
- **Auditoría**: preview, commit, undo, cancel y export quedan registrados.

## T2.5 — Duplicados y fusión

- **Detección** (`GET /data/duplicates/parties?threshold=`): pares por mismo NIF/SSN (índice ciego, nunca se compara en claro), mismo correo, mismo nombre normalizado (sin acentos, puntuación ni sufijos legales: Inc, LLC, Corp…) y nombres parecidos (coeficiente de Dice sobre bigramas ≥ 0.88, solo dentro de bloques con las mismas 3 primeras letras para escalar). Los pares se agrupan por componentes conexas y se ordenan por puntuación.
- **Fusión** (`POST /data/duplicates/parties/merge {survivorId, sourceId}`), una sola transacción con bloqueo de ambas filas: contactos/direcciones/cuentas bancarias pasan al sobreviviente (sin ser principales), **toda clave foránea hacia `md_parties`** (también de módulos futuros) se reapunta por catálogo del sistema, el sobreviviente completa los campos vacíos (correo, teléfono, términos por defecto, NIF…) y une los roles; el origen queda con `deleted_at`, `merged_into`, inactivo y sin NIF.
- **Trazabilidad**: `md_merge_log` guarda instantánea del origen (sin secretos), ids movidos por tabla y campos rellenados; auditoría `merge` (sobreviviente) y `merged_into` (origen); `GET /data/duplicates/parties/:id/history`.
- **Permiso**: `md.parties.merge`. La fusión no es reversible por diseño (los datos originales quedan en la instantánea).
- Productos: la detección/fusión de productos queda fuera de alcance de esta fase (variantes, códigos de barras y precios requieren reglas propias); la importación ya rechaza SKU duplicados.
