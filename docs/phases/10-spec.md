# Fase 10 — Manufactura, calidad y mantenimiento (`mfg`)

## T10.1 — BOM multinivel, rutas, centros de trabajo y versiones (`modules/mfg`, UI `apps/web/src/mfg`)

**Migración** `0054_mfg_bom.sql`: `mfg_work_centers`, `mfg_boms` + `mfg_bom_lines`, `mfg_routings` + `mfg_routing_ops`. Todo con `company_id`; solo bienes (`goods`) activos pueden fabricarse o ser componentes.

- **Centros de trabajo**: capacidad (horas/día), eficiencia % (una eficiencia del 80 % alarga el tiempo de cada operación), tarifa de mano de obra y de indirectos por hora, almacén opcional; código único por empresa; bloqueo optimista.
- **Lista de materiales (BOM)**: versiones numeradas por producto (`v1, v2…`), cantidad base, componentes con cantidad, **merma %** y marca **fantasma**; ruta opcional (debe ser del mismo producto). Ciclo de vida `draft → active → obsolete`: solo un BOM activo por producto (índice único); liberar uno nuevo vuelve obsoleto al anterior y fija las fechas de vigencia. **Una versión liberada es inmutable** (trigger sobre líneas); los cambios se hacen con «nueva versión» (copia en borrador, una a la vez).
- **Estructura multinivel**: `GET mfg/boms/explode?productId&quantity` explota recursivamente los BOM activos — cantidad = cantidad de la línea × (1 + merma) × cantidad padre / cantidad base — y devuelve el árbol y los requerimientos totales de los componentes sin BOM propio; incluye la carga de la ruta. «Dónde se usa» (`where-used/:productId`). **Referencias circulares** se rechazan al liberar (y la explosión se protege con un máximo de niveles).
- **Rutas**: versiones y ciclo de vida igual que el BOM (inmutables al liberar), operaciones con secuencia única, centro de trabajo, tiempo de preparación y de ejecución por unidad. `routings/:id/load?quantity` calcula minutos (ajustados por eficiencia), días de capacidad y **costo de conversión** (mano de obra + indirectos). Liberar un BOM activa su ruta.
- **Permisos**: `mfg.workcenters.read/manage`, `mfg.bom.read/manage/release`, `mfg.routing.read/manage`. Auditoría en cada cambio.
- **UI** («Manufactura», grupo Operaciones): pestañas Listas de materiales (crear/editar, liberar, nueva versión, retirar, explosión con árbol), Rutas y Centros de trabajo.
- **Pruebas** `mfg.test.ts` (7): reglas (explosión con merma/cantidad base, ciclos, carga con eficiencia) y API (versiones, inmutabilidad, aislamiento por empresa, permisos).
- Fuera de alcance (v1): fechas de vigencia futuras, sustitutos/alternativos de componentes, BOM por variante, ingeniería de cambios con aprobación (ECO), costo de materiales (llega en T10.4).
