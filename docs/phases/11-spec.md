# Fase 11 — Logística y almacén avanzado: especificación

## T11.1 — WMS: picking, packing, olas, putaway, códigos de barras/escáner

**Migración** `0061_wms.sql`: `wms_settings` (ubicación de preparación por almacén), `wms_putaway_rules`, `wms_waves` + `wms_wave_orders`, `wms_pick_tasks`, `wms_packages` + `wms_package_lines` y `wms_moves` (bitácora **append-only** de movimientos del almacén). Módulo API `modules/wms` (`/wms/*`), numeración `WV-0001` y `PK-00001`. Licencia: módulo `wms`.

- **Ubicación de preparación (staging)**: cada almacén define a dónde va lo recolectado hasta que se despacha. El stock sigue siendo del almacén (y de sus reservas): solo cambia de ubicación.
- **Escáner** (`GET wms/scan?code`): resuelve lo que lee el lector — código de barras de producto (`md_barcodes`), SKU o código de ubicación. Todas las confirmaciones aceptan `scanLocation`/`scanProduct`: si se envían deben coincidir exactamente con lo esperado (sin distinguir mayúsculas); si se omiten, vale la captura manual. Se registra si el movimiento fue escaneado.
- **Putaway** (`GET wms/putaway/suggest`, `POST wms/putaway`): ubicaciones sugeridas por (1) reglas del producto, (2) reglas generales, (3) donde ya hay existencia, todas respetando la capacidad máxima de la regla. El movimiento es entre ubicaciones del mismo almacén (entre almacenes se usan transferencias). El lado receptor se contabiliza primero para no dejar el almacén por debajo de sus reservas.
- **Olas** (`POST wms/waves {warehouseId, orderIds}`): toma pedidos de venta aprobados (o parcialmente entregados) del almacén y reparte lo pendiente en ubicaciones: una línea completa va a la primera ubicación (por orden de código = recorrido) que la cubre; si ninguna alcanza, toma primero las más grandes; el stock se descuenta entre líneas para no prometer una unidad dos veces. Genera tareas ordenadas por recorrido. Una línea ya planificada en una ola activa no se vuelve a incluir; sin stock no hay ola.
- **Picking** (`POST wms/tasks/:id/pick`): confirma la cantidad recolectada, valida escaneos y mueve el stock de la ubicación a la de preparación. Cantidad menor a la pedida = **faltante** (la tarea se cierra con lo encontrado). Cuando no quedan tareas pendientes la ola pasa a *recolectada*.
- **Packing** (`POST wms/waves/:id/pack`): arma paquetes de **una sola orden** con lo recolectado (no se puede empacar más de lo recolectado ni repetirlo), con peso opcional. La ola queda *empacada* cuando todo lo recolectado está en paquetes. Una ola sin paquetes se puede cancelar (cierra las tareas pendientes).
- **Indicadores** (`GET wms/stats`): picks, unidades, ubicaciones puestas, faltantes, tareas abiertas y % de movimientos escaneados.
- **Despacho**: la entrega al cliente sigue en Ventas; al registrarla se indica la ubicación de preparación como origen de cada línea.
- **Permisos**: `wms.setup.read/manage`, `wms.waves.read/manage`, `wms.floor.operate`. **UI**: módulo «Almacén (WMS)» con Olas (indicadores, nueva ola, detalle con campos de escaneo y empaque), Ubicación de entradas (consulta con escáner y putaway) y Configuración (staging y reglas).
- **Pruebas** `wms.test.ts` (9): asignación de picks, sugerencias de putaway, escaneos, configuración, creación de ola con recorrido, picking con errores de escaneo y faltante, empaque parcial/total, estadísticas, bitácora inmutable, aislamiento y autenticación.
- Fuera de alcance (v1): productos con lote/serie en picking (se manejan con transferencias de inventario), picking por lotes/zonas y *cluster picking*, reabastecimiento automático, etiquetas imprimibles, app de mano dedicada y generación automática de la entrega desde los paquetes.

## T11.2 — Transporte: rutas, transportistas, fletes, seguimiento

**Migración** `0062_tms.sql`: `tms_carriers`, `tms_routes`, `tms_rates`, `tms_shipments`, `tms_shipment_events` (bitácora **append-only** con secuencia propia). Módulo API `modules/tms` (`/tms/*`), numeración `SH-00001`. Licencia: módulo `tms`.

- **Transportistas y rutas**: código único por empresa; modo (terrestre, aéreo, marítimo, ferroviario, mensajería); rutas con origen, destino, distancia y días de tránsito.
- **Tarifas**: base fija, por kg o por km, con cargo mínimo y vigencia; pueden ser de una ruta o generales. **Cotización** (`GET tms/quote?routeId&weightKg`): calcula todas las tarifas vigentes y ordena de menor a mayor; para un mismo transportista gana la tarifa específica de la ruta sobre la general, y entre iguales la más reciente. Importes con decimales exactos (half-even a 4 decimales).
- **Envíos**: se crean (opcionalmente desde una entrega de Ventas; una entrega tiene un solo envío activo) con transportista, ruta, peso y fecha; el flete estimado sale de la tarifa del transportista elegido. Si hay número de seguimiento y la entrega no tenía, se copia a la entrega.
- **Seguimiento**: eventos `in_transit`, `exception`, `delivered` con ubicación y nota. Ciclo: planificado → en tránsito ⇄ incidencia → entregado; solo un envío planificado (o con incidencia) se cancela. Cada cambio queda en la bitácora y en auditoría.
- **Flete real**: `PUT tms/shipments/:id/freight` registra lo facturado por el transportista; el tablero compara estimado vs facturado.
- **Desempeño** (`GET tms/report`): por transportista, envíos, entregados, % a tiempo (entrega ≤ fecha planificada + días de tránsito de la ruta) y variación de flete.
- **Permisos**: `tms.setup.read/manage`, `tms.shipments.read/manage`. **UI**: módulo «Transporte» con Envíos (cotización en vivo, detalle con línea de tiempo), Desempeño y Configuración.
- **Pruebas** `tms.test.ts` (6): cargos y cotización, ciclo de vida y puntualidad, ABM y cotización por API, seguimiento completo, cancelación, desempeño, bitácora inmutable, aislamiento y autenticación.
- Fuera de alcance (v1): contabilización automática del flete (se registra el monto; la factura del transportista se maneja en Cuentas por pagar), optimización de rutas multi-parada, integración con APIs de transportistas y tarifas por zona/volumen.

## T11.3 — Comercio exterior: aduanas, incoterms, costos de importación

**Migración** `0063_trade.sql`: `trade_tariffs`, `trade_imports`, `trade_import_lines`, `trade_import_costs`, `trade_import_docs`. Módulo API `modules/trade` (`/trade/*`), numeración `IM-00001`. Licencia: módulo `trade`. Importa `InvModule` para reutilizar el motor de **costos en destino** (`inv/landed-costs`) de T6.3.

- **Incoterms 2020** (`GET trade/incoterms`): EXW, FCA, FAS, FOB, CPT, CFR, CIP, CIF, DAP, DPU, DDP. Cada término define qué grupos de cargos paga el vendedor (origen, flete principal, seguro, destino, agente aduanal); el resto es del comprador. FAS/FOB/CFR/CIF son solo marítimos (se rechazan con aéreo/terrestre/ferroviario). Los cargos del vendedor se registran como informativos y **no** entran al costo puesto. Con **DDP** el vendedor también paga arancel y tasas.
- **Arancel (HTS)**: tarifa por partida (`8712.00.15`) con porcentaje, vigencia y origen opcional; la específica por país gana a la general, y entre iguales la más reciente.
- **Expediente de importación**: estados borrador → declarado en aduana → liberado → costeado (o cancelado). Líneas con producto, partida HTS, cantidad y precio en la moneda del expediente con tipo de cambio; valor aduanero = precio × cambio (valor de transacción, half-even a centavos). El origen debe ser extranjero.
- **Declarar** congela la tasa y calcula el arancel por línea; sin tarifa vigente para una partida se rechaza. Se calculan las tasas de EE. UU.: **MPF** 0.3464 % (mín. $31.67, máx. $614.35 por entrada) y **HMF** 0.125 % solo marítimo.
- **Liberación**: exige los documentos requeridos recibidos (factura comercial, lista de empaque, documento de transporte).
- **Costo puesto**: arancel + tasas + cargos del comprador se reparten por valor entre líneas (`allocateProportional`, sin perder centavos) y se muestra el costo unitario puesto por línea. **Capitalizar** (`POST imports/:id/land` con los movimientos de recepción) llama al motor de costos en destino: lo que sigue en existencia se capitaliza y lo ya vendido va a resultados; el expediente queda enlazado al costo en destino.
- **Permisos**: `trade.tariffs.read/manage`, `trade.imports.read/manage/land`. **UI**: módulo «Comercio exterior» con Importaciones (expediente con costo puesto, cargos, documentos y acciones), Arancel e Incoterms.
- **Pruebas** `trade.test.ts` (8): incoterms, selección de arancel, valores y tasas, reparto, validaciones, ciclo completo con capitalización, DDP y cancelación, aislamiento y autenticación.
- Fuera de alcance (v1): exportaciones, cuotas/antidumping y tratados de libre comercio, transmisión electrónica ACE, fianzas aduanales, reconciliación contra la liquidación oficial de aduana y tasas configurables por empresa.
