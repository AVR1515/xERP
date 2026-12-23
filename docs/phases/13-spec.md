# Fase 13 — Activos fijos y finanzas avanzadas

## T13.1 — Activos fijos

**Alcance:** registro de activos por clase con cuentas contables propias, varios **libros de depreciación** (uno principal que contabiliza en GL y otros solo informativos, p. ej. fiscal), depreciación mensual por corrida, transferencias, revalorización y baja con ganancia/pérdida.

**Modelo (`0068_fixed_assets.sql`):** `fa_books` (un único libro principal por compañía, `CORP` creado al primer uso), `fa_classes`, `fa_assets`, `fa_asset_books` (método, vida, residual, costo por libro), `fa_runs`, `fa_depreciation` (append-only), `fa_transactions` (historial append-only).

**Reglas:**
- Convención de mes completo: se deprecia desde el mes del `in_service_date`; no se deprecia en el mes de la baja.
- Métodos: línea recta (restante depreciable ÷ meses restantes, así continúa correctamente tras una revalorización), saldo decreciente con factor (cambia a línea recta cuando esta es mayor) y suma de dígitos. Nunca baja del valor residual; el último mes absorbe el redondeo (half-even) para que el total sea exactamente costo − residual.
- `POST fa/depreciation/run {period}`: calcula todos los meses pendientes hasta el período en **todos** los libros; el libro principal genera un asiento por mes (agrupado por clase y centro de costo: Dr gasto / Cr depreciación acumulada) vía eventos de contabilización (`fa.depreciation.posted`, idempotente). No se puede depreciar un mes sin los anteriores.
- La capitalización (costo) se contabiliza por CxP o asiento manual; poner en servicio solo inicia la depreciación. Cada activo hereda método/vida/residual de la clase, con anulación por libro.
- Transferencia: cambia centro de costo y/o ubicación (la depreciación futura usa el nuevo centro); sin asiento.
- Revalorización (libro principal): ajusta el costo contra una cuenta de superávit; la depreciación acumulada se conserva y el nuevo valor se deprecia en la vida restante. No puede quedar bajo depreciación acumulada + residual.
- Baja: exige depreciación al día hasta el mes anterior; asiento Dr depreciación acumulada, Dr cuenta de ingreso (si hay precio), Dr pérdida / Cr ganancia, Cr costo. El activo queda `disposed`.
- Permisos: `fa.setup.read/manage`, `fa.assets.read/manage/revalue/dispose`, `fa.depreciation.run`. Licencia: módulo `fa`.

**Límites v1:** sin convenciones de medio mes/trimestre ni tablas MACRS (el libro fiscal usa los métodos genéricos), sin depreciación por unidades de producción, sin cambio de clase con traspaso de acumulada, sin adquisición automática desde líneas de CxP, sin bajas parciales ni activos componentes, y la revalorización solo afecta al libro principal.

## T13.2 — Presupuestos, forecast, control presupuestal y compromisos

**Alcance:** presupuestos anuales por cuenta (y centro de costo opcional) y mes, versiones, pronóstico, variación contra real, control de disponibilidad y compromisos (*encumbrances*) alimentados desde órdenes de compra.

**Modelo (`0069_budgets.sql`):** `bud_budgets` (año, tipo `budget`/`forecast`, estado `draft/approved/archived`, modo de control `none/warn/block`), `bud_lines` (único por presupuesto + cuenta + centro + mes), `bud_encumbrances` (único por origen).

**Reglas:**
- Solo cuentas postables de ingreso o gasto. Un borrador se edita por líneas (`PUT lines`) o con `spread` de un monto anual (mes parejo o con pesos; el reparto en centavos es exacto, resto al mayor residuo). Aprobar bloquea las líneas y **archiva** el presupuesto aprobado anterior del mismo año y tipo; para cambiar se copia (`copy`, con factor %, también para el año siguiente).
- Real = asientos **contabilizados** (excluye cierres de año), en moneda base, por el lado normal de la cuenta. `GET bud/variance`: presupuesto acumulado al mes vs real vs comprometido; gasto favorable si queda por debajo, ingreso si supera; agrupable por cuenta o cuenta + centro de costo.
- `GET bud/forecast`: real de los meses transcurridos + presupuesto restante, o + ritmo actual (promedio mensual), con resultado neto proyectado.
- Control: `GET bud/check` calcula disponible = presupuesto anual − real − compromisos abiertos para una cuenta de gasto (y centro). Al comprometer, `block` rechaza lo que exceda lo disponible y `warn` lo permite con advertencia; solo aplica si hay presupuesto aprobado con línea para esa cuenta.
- Compromisos: manuales o espejo de OC (`from-po/:id`, `sync-pos`): una línea por renglón de OC con cuenta, solo en estados aprobada/recibida parcial/recibida; la cantidad facturada **liquida** el compromiso y una OC cancelada o cerrada lo libera. Se pueden liquidar parcialmente o cancelar.
- Permisos: `bud.budgets.read/manage/approve`, `bud.encumbrances.read/manage`. Licencia: módulo `bud`.

**Límites v1:** el control bloquea compromisos, **no** el posteo de asientos ni facturas directas en el GL; sin flujo de aprobación multinivel del presupuesto, sin presupuestos por fondo/dimensión ni por proyecto, sin conversión de moneda en presupuestos (moneda base), y la sincronización de OC es por llamada (sin disparo automático desde Compras).
