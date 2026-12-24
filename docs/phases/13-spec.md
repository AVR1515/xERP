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

## T13.3 — Tesorería

**Alcance:** flujo de caja proyectado semanal, préstamos con tabla de amortización, inversiones a plazo y contratos forward de divisas con exposición cambiaria.

**Modelo (`0070_treasury.sql`):** `tr_loans` + `tr_loan_payments`, `tr_investments`, `tr_hedges`, `tr_cash_items`. Todos los asientos pasan por el motor de contabilización (`tr.loan.disbursed`, `tr.loan.payment`, `tr.investment.purchased`, `tr.investment.matured`, `tr.hedge.settled`).

**Reglas:**
- **Flujo de caja** (`GET tr/forecast?from&weeks&minCash&arDelayDays`): saldo inicial = saldo contable (base) de las cuentas bancarias activas a la fecha; semanas desde `from`. Entradas: facturas AR (invoice/debit note publicadas) por vencimiento + días de demora de cobro; inversiones al vencimiento (capital + interés). Salidas: facturas AP (neto de retención, aplicado y pagado) por vencimiento, cuotas de préstamo pendientes. Más partidas manuales. Lo vencido cae en la semana 1; lo posterior al horizonte se omite. Devuelve cierre semanal, saldo mínimo y semanas bajo la caja mínima. Importes en moneda base (`exchange_rate` del documento).
- **Préstamos:** anualidad (cuota fija), capital igual o solo interés, cuotas mensuales ancladas a la fecha de inicio (ajuste de fin de mes); la última cuota absorbe el redondeo y el saldo cierra en 0. Desembolso: Dr banco / Cr pasivo y congela la tabla. Pago de cuota: Dr pasivo (capital) + Dr gasto por interés / Cr banco; las cuotas se pagan en orden; al pagar la última el préstamo queda `closed`.
- **Inversiones:** interés simple actual/365; compra (Dr inversión / Cr banco), devengado a la fecha y vencimiento (Dr banco por capital + interés / Cr inversión / Cr ingreso por interés); no vence antes de la fecha pactada y el interés recibido puede ajustarse.
- **Forwards:** compra o venta de divisa extranjera (no la base) con tasa pactada; valuación a mercado con la última tasa de `loc_exchange_rates`; liquidación **neta** de la ganancia/pérdida contra la tasa de liquidación (Dr/Cr banco contra cuenta de ganancia/pérdida cambiaria). Exposición por moneda = por cobrar − por pagar (facturas abiertas en divisa) frente a las posiciones forward (vender cubre posición larga, comprar cubre posición corta).
- Permisos: `tr.forecast.read/manage`, `tr.loans.read/manage/pay`, `tr.investments.read/manage`, `tr.hedges.read/manage`. Licencia: módulo `tr`.

**Límites v1:** sin pagos anticipados ni refinanciamiento de préstamos, sin devengo mensual de intereses (se reconoce al pagar/vencer), sin inversiones de renta variable ni amortización de primas/descuentos, sin contabilidad de cobertura (hedge accounting) ni valuación contable del forward no realizado, liquidación solo neta, y el flujo no incluye nómina, impuestos ni ventas/compras proyectadas sin documento (se cargan como partidas manuales).

## T13.4 — Consolidación multi-entidad

**Alcance:** grupos de consolidación sobre varias empresas (`company_id`), con conversión de moneda, participación, eliminaciones intercompañía y ajustes manuales. Solo lectura sobre el libro mayor: no genera asientos en las empresas.

**Modelo (`0071_consolidation.sql`):** `con_groups` (empresa dueña + moneda de reporte), `con_members` (participación % y método `full`/`proportional`), `con_account_maps` (cuenta de la empresa → código de grupo; sin mapeo se agrupa por código de cuenta), `con_elim_rules`, `con_adjustments`.

**Reglas:**
- Saldos por empresa al corte `asOf` (asientos publicados, base de la empresa). Resultados (ingresos/gastos) del periodo `from` (por defecto 1-ene del año) sin asientos de cierre; el resultado de periodos anteriores se muestra como `RE-PRIOR` en patrimonio, de modo que el balance siempre cuadra.
- **Conversión:** activos/pasivos/patrimonio a la tasa de cierre (`findRate` de la empresa dueña, con respaldo en la de la miembro); ingresos/gastos a la **tasa promedio** de las tasas registradas en el periodo (si no hay, la de cierre). La diferencia se lleva a `CTA` (ajuste acumulado por conversión, patrimonio). Falta de tasa → error 400.
- **Participación:** método `full` suma 100 % y calcula el interés minoritario (memo: (1 − %) × activos netos convertidos); `proportional` multiplica cada saldo por el %.
- **Eliminaciones:** regla = (código a debitar, código a acreditar), p. ej. CxP intercompañía (2200) contra CxC intercompañía (1400). Se elimina el menor de ambos saldos y se informa la diferencia (conciliación intercompañía). **Ajustes manuales** balanceados por código de grupo hasta el corte (inversión vs. patrimonio, utilidades no realizadas, etc.).
- Salida: filas por código con columna por empresa, combinado, eliminaciones, ajustes y consolidado; totales (débito = crédito), estados resumidos y NCI.
- Permisos: `con.groups.read/manage`, `con.adjustments.manage`, `con.reports.read`; el usuario debe tener acceso a todas las empresas miembro. Licencia: módulo `con`.

**Límites v1:** patrimonio de subsidiarias convertido a tasa de cierre (no se guarda tasa histórica); el interés minoritario es un dato informativo (no se reclasifica dentro del patrimonio); sin eliminación automática de inversión en subsidiaria ni de utilidades intercompañía en inventario; una sola jerarquía (sin sub-consolidaciones); sin periodos de comparación.

## T13.5 — Libros paralelos y cierres avanzados

**Alcance:** sobre los libros (`gl_books`, T3.1) y el cierre de año (T3.7) ya existentes: sincronización de libros paralelos con el libro principal, conciliación entre libros y lista de cierre de periodo.

**Libros paralelos:** un libro es de tipo `gaap` (US GAAP/FASB/GASB según el plan de cuentas y fondos), `ifrs`, `fiscal`, `management` u `other`. 
- `POST gl/books/:id/sync {through}` copia al libro paralelo los asientos **publicados** del libro principal (sin asientos de cierre), con las mismas líneas, dimensiones, centros de costo y fondos. Es idempotente por asiento origen (`source = sync:<libro>`, `source_ref` = asiento principal) y respeta los periodos: los que caen en periodos cerrados se informan en `failed`. 
- Los ajustes propios de un libro (p. ej. depreciación fiscal acelerada) son asientos normales con `bookId` del libro paralelo; no se vuelven a sincronizar.
- `GET gl/reports/book-comparison?bookId&asOf&onlyDifferences` compara cuenta por cuenta principal vs paralelo, con el efecto en activos, pasivos, patrimonio y resultado (conciliación GAAP vs fiscal). `GET gl/books-status` muestra cuántos asientos faltan por sincronizar.
- El cierre de año ya genera asientos de cierre por libro y por fondo (T3.7); no cambia.

**Lista de cierre de periodo (opt-in):** `POST gl/close/:periodId/init` crea 7 tareas: 3 **automáticas** evaluadas en vivo (sin asientos sin publicar en el periodo; sin eventos de contabilización fallidos; libros paralelos sincronizados) y 4 **manuales** con firma (conciliaciones bancarias, devengos/depreciación, intercompañía, visto bueno del contralor) que quedan auditadas. `POST gl/close/:periodId/close` cierra el periodo solo si todo está listo; además, **cerrar el periodo por la vía directa también se bloquea** mientras exista una lista incompleta. Permisos: `gl.books.sync/compare`, `gl.close.read/manage`. Migración `0072_gl_close_tasks.sql`.

**Límites v1:** la lista es fija (sin plantillas editables ni asignación de responsables/fechas límite); no hay conversión de políticas contables (p. ej. diferir ingresos distinto por libro) más allá de asientos de ajuste manuales; el mapeo de cuentas entre libros es 1:1 (mismo plan de cuentas); los paquetes de reporte GASB/FASB (formatos legales) llegan con los country-packs de la Fase 14.
