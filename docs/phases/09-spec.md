# Fase 9 — Capital humano y nómina (`hcm`)

## T9.1 — Empleados, organigrama, puestos, contratos e historial laboral (`modules/hcm`, UI `apps/web/src/hcm`)

- **Migración** `0048_hcm_core.sql`: `hcm_positions`, `hcm_employees`, `hcm_contracts`, `hcm_job_history`. Todo lleva `company_id`; borrado lógico; bloqueo optimista por `version`.
- **Empleado** (`hcm_employees`): número correlativo (`EMP-00001`, serie `HCM_EMPLOYEE` por empresa), datos personales y de contacto, dirección, fecha de ingreso (y de ingreso original, que se conserva en los reingresos), estado `active | on_leave | terminated`, entidad legal, sucursal, departamento (de `org`), puesto, supervisor y usuario vinculado (opcional, único por empresa). **SSN**: se valida (9 dígitos, no `000`/`666`/grupo `00`/serie `0000`), se guarda **cifrado** con índice ciego para detectar duplicados por empresa y solo los últimos 4 dígitos en claro; la API devuelve `***-**-1234`; el número completo solo con `hcm.employees.reveal` (cada revelación queda en auditoría y el SSN nunca se escribe en auditoría ni en logs).
- **Puestos** (`hcm_positions`): código único, título, departamento, grado, plazas (`headcount`), rango salarial mín./máx. y plazas ocupadas; no se elimina un puesto con empleados vigentes.
- **Contratos** (`hcm_contracts`): tipo (indefinido, plazo fijo, temporada, práctica), tipo de empleo (tiempo completo/parcial, temporal, temporada, practicante), pago por **salario** (monto anual) u **hora**, frecuencia (semanal, quincenal, dos veces al mes, mensual), horas semanales, exento FLSA (no aplicable a empleados por hora) y vigencia. **Un solo contrato activo por empleado** (índice único parcial). Un cambio de pago (`POST /hcm/employees/:id/contracts`) termina el contrato anterior el día previo y abre el nuevo; avisa (`warnings`) si el salario cae fuera del rango del puesto.
- **Historial laboral** (`hcm_job_history`): línea de tiempo **append-only** (un trigger rechaza `UPDATE` y `DELETE`) con ingreso, reingreso, transferencia, ascenso, cambio de supervisor, cambio de estado (licencia), contrato/cambio de pago y baja, con fecha efectiva, valores anterior→nuevo (nombres, no ids) y motivo. Los cambios (`POST /hcm/employees/:id/changes`) exigen fecha efectiva ≤ hoy, ≥ fecha de ingreso y ≥ el último cambio registrado, y un cambio real; los datos personales se editan aparte (`PUT`) sin pasar por el historial.
- **Organigrama** (`GET /hcm/org-chart`): árbol por supervisor con la cantidad de personas bajo cada nodo; se **impiden ciclos** (nadie reporta, directa o indirectamente, a sí mismo) y que el supervisor sea un cesado. **Baja** (`POST …/terminate`): tipo (renuncia, despido, jubilación, fin de contrato, fallecimiento), cierra el contrato activo, y si tiene subordinados vigentes **exige** indicar a quién reasignarlos (queda en el historial de cada uno). **Reingreso** (`POST …/rehire`) con nuevo contrato.
- **Privacidad**: sin `hcm.compensation.read` no se devuelven contratos, importes ni montos en el historial; crear contratos exige `hcm.compensation.manage`. Permisos: `hcm.employees.read/manage/reveal`, `hcm.compensation.read/manage`.
- **UI** («Capital humano», atajo `f`): empleados (filtro por estado, tabla exportable), ficha con historial y contratos (acciones: transferir/ascender, cambiar pago, dar de baja, mostrar SSN), organigrama navegable y puestos.
- **Pruebas** `modules/hcm/hcm.test.ts` (12): reglas (SSN, ciclos, árbol, contratos) y API completa (contratación, privacidad, historial inmutable, ciclos, bajas con reasignación, reingreso, aislamiento entre empresas y SSN único por empresa).
- Fuera de alcance (v1): cambios con fecha futura (se aplican hoy o con fecha pasada), documentos adjuntos del empleado, desactivar automáticamente el usuario al dar de baja, campos de EE. UU./PR específicos de nómina (W-4, retenciones: T9.3).

## T9.2 — Asistencia, turnos, vacaciones y licencias

**Migración** `0049_hcm_time.sql`: `hcm_leave_types` + `hcm_leave_tiers` (horas por mes según antigüedad), `hcm_leave_ledger` (libro mayor **append-only**; índice único por empleado+tipo+mes hace la acumulación idempotente), `hcm_leave_requests`, `hcm_holidays`, `hcm_shifts`, `hcm_shift_assignments`, `hcm_time_entries`.

**Reglas**
- Acumulación mensual (`POST hcm/leave/accrue {month}`): solo meses completados; prorrateo por días empleados, escalado por jornada semanal (máx. 40 h), redondeo half-even a 2 decimales, respetando el tope (`max_balance`) y el período de espera.
- Solicitudes: el servidor calcula las horas (días laborables lun–vie menos feriados × horas semanales/5); valida solapes, saldo (incl. pendientes), elegibilidad; no se puede aprobar la propia solicitud; tipos sin aprobación se aprueban solos; cancelar una aprobada genera un asiento de reversión.
- Feriados: carga de calendario US/PR (incl. Viernes Santo). **Lista de ejemplo: debe revisarse con asesoría legal.**
- Política inicial sembrada (VAC 6.67 h/mes → 10 tras 60 meses, SICK 8 h/mes, UNPAID) = **ejemplo, no asesoría legal**.
- Asistencia: marcar entrada/salida por usuario vinculado (una entrada abierta por empleado), `work_date` en zona horaria de la compañía, registros manuales/correcciones auditados con borrado lógico.
- Hoja de horas: programado vs trabajado, tardanzas (gracia 5 min), horas extra semanales >40 h solo para no exentos (FLSA), ausencias aprobadas y faltas.

**Permisos**: `hcm.leave.read/request/approve/manage`, `hcm.attendance.read/clock/manage`.
**UI**: módulo «Tiempo y ausencias» (Mi tiempo, Solicitudes, Hojas de horas, Configuración).
**Pruebas**: `time.test.ts` (15).

## T9.3 — Nómina EE. UU. y Puerto Rico

**Migración** `0050_hcm_payroll.sql`: `hcm_tax_years` (configuración fiscal por compañía y año, JSON versionado), `hcm_tax_profiles` (W-4 / Hacienda por empleado), `hcm_pay_runs`, `hcm_pay_lines` (las líneas de una corrida aprobada son inmutables por trigger).

**Motor** `payroll-rules.ts` (puro, `decimal.js`, half-even a 2 decimales):
- Retención federal por el método porcentual anualizado (W-4 2020+): deducción estándar por estado civil, otros ingresos/deducciones, crédito por dependientes, retención adicional, exento.
- FICA: Seguro Social 6.2 % hasta la base salarial (con acumulado del año), Medicare 1.45 % + 0.9 % adicional sobre $200 000. FUTA 0.6 % sobre los primeros $7 000 (sin reducción de crédito). SUTA por estado (tasa y base configurables).
- Retención estatal: tasa plana por estado, configurable (sin tasa configurada → advertencia en la línea, nada retenido).
- Puerto Rico: retención de Hacienda por tramos con exención personal; SINOT (empleado y patrono), Seguro Choferil (patrono, si aplica), Fondo del Seguro (tasa por clasificación, sin configurar → advertencia); sin retención federal ni FUTA.
- **Las cifras son valores iniciales (`verified: false`) y deben verificarse cada año** con IRS Pub. 15-T, agencias estatales y Hacienda; la UI lo muestra y permite marcarlas como verificadas. No es asesoría legal ni fiscal.

**Corrida**: crea líneas para empleados con contrato de esa frecuencia en el período (asalariado = anual/períodos, prorrateado si ingresa o sale a mitad de período; por hora = horas de asistencia, horas extra semanales a 1.5×); acumulado anual (YTD) de corridas aprobadas; ajuste de otros ingresos en borrador; aprobar (permiso aparte `hcm.payroll.approve`) congela; anular solo borradores; no se permiten períodos solapados.
**Planillas**: 941 (EE. UU.) y 941-PR, W-2 / W-2PR por empleado (SSN siempre enmascarado), datos de la planilla trimestral de PR (Hacienda, SINOT, Choferil, Fondo, desempleo).
**Fuera de alcance (T9.4)**: contabilización, pagos ACH, deducciones y beneficios (pre-tax). Fuera de v1: archivos oficiales (EFW2/XML), reducción de crédito FUTA, tablas estatales progresivas, pago de licencias a empleados por hora, correcciones (W-2c).
**Permisos**: `hcm.payroll.read/manage/approve`. **UI**: módulo «Nómina» (corridas, perfiles, configuración, planillas). **Pruebas**: `payroll.test.ts` (11).

## T9.4 — Contabilización de nómina, pagos (ACH), beneficios y deducciones

**Migración** `0051_hcm_payroll_accounting.sql`: `hcm_payroll_settings` (cuentas contables), `hcm_deduction_types`, `hcm_employee_deductions`, `hcm_pay_line_deductions` (inmutables al aprobar), `hcm_employee_bank` (depósito directo; cuenta cifrada, solo últimos 4 visibles); columnas `taxable_wages`/`fica_wages`/`deductions_total` en las líneas y `journal_id`/`payment_journal_id` en la corrida (nuevo estado `paid`).

**Deducciones y beneficios**
- Tratamiento: `pre_tax` (Sec. 125: reduce contributivo y FICA), `pre_tax_income` (retiro tipo 401(k): solo contributivo), `post_tax`.
- Monto fijo o % del bruto, aportación del patrono (% de pareo y/o monto fijo), límite anual con acumulado (YTD).
- Los embargos salariales (post-tax) se limitan al **25 % del ingreso disponible** (regla general CCPA; no incluye los límites por salario mínimo ni topes estatales, ni orden de prioridad) y ninguna deducción deja el neto negativo; cada recorte genera advertencia en la línea.
- Bases: FICA/FUTA/SUTA/SINOT sobre `fica_wages`; retenciones sobre `taxable_wages`; 941/W-2 usan ambas.

**Contabilización (solo por eventos)**: al aprobar, el evento `hcm.payroll.approved` (idempotente por corrida) genera el asiento: Dr gasto de salarios (bruto), Dr gasto de impuestos del patrono, Dr gasto de beneficios (aportaciones del patrono); Cr salarios por pagar (neto), Cr impuestos de nómina por pagar (retenciones + patrono), Cr pasivo por cada tipo de deducción (empleado + patrono). Si faltan cuentas o el período está cerrado, la aprobación falla y la corrida sigue en borrador. Registrar el pago emite `hcm.payroll.paid` (Dr salarios por pagar, Cr banco).
**Pagos**: archivo NACHA (PPD, reutiliza el generador de AP) para empleados con depósito directo; los demás se listan para pago con cheque. El número de cuenta solo se descifra al generar el archivo (auditado, permiso `hcm.payroll.pay`).
**Fuera de alcance**: remisión de los impuestos retenidos a IRS/Hacienda (se paga con AP), prenotes ACH, ajustes retroactivos.
**Permisos**: `hcm.payroll.pay`. **Pruebas**: `payroll.test.ts` (17).

## T9.5 — Reclutamiento, onboarding, evaluaciones y capacitación

**Migración** `0052_hcm_talent.sql`: requisiciones, candidatos, solicitudes (`hcm_applications`) con historial de etapas **append-only**, plantillas y tareas de onboarding, ciclos/evaluaciones/metas, cursos y registros de capacitación (**append-only**); las evaluaciones completadas son inmutables por trigger.

- **Reclutamiento**: requisición (`REQ-0001`, borrador → abierta → cubierta/cerrada); candidatos deduplicados por email; etapas applied → screening → interview → offer (rechazo/retiro en cualquier punto, no se pueden saltar etapas; control de versión). **Contratar** (permiso aparte `hcm.recruiting.hire`) crea el empleado con su contrato mediante `HcmService`, cierra la requisición al cubrir las vacantes e inicia el onboarding si se elige plantilla. No se guardan datos sensibles (SSN) del candidato.
- **Onboarding**: plantillas con tareas (rol: RR. HH., supervisor, empleado, TI; días de vencimiento) → tareas con fecha desde el ingreso; el empleado completa solo sus propias tareas; resumen con vencidas.
- **Desempeño**: ciclo (borrador → abierto → cerrado); al abrir se crea una evaluación por empleado activo con el supervisor como evaluador; autoevaluación → evaluación del supervisor (1–5), no se evalúa a sí mismo, visibilidad: el propio empleado, su evaluador y quien tenga `hcm.performance.read`; metas ponderadas con avance y puntaje.
- **Capacitación**: cursos (obligatorio, vigencia en meses), registros con vencimiento calculado (ajustado a fin de mes), cumplimiento (obligatorios no realizados o vencidos) y próximos vencimientos (solo cuenta la última realización).
- **Fuera de alcance (v1)**: portal público de empleo, adjuntar CV, agenda de entrevistas, evaluaciones 360°, calibración, asignación de cursos con fecha límite.
**Permisos**: `hcm.recruiting.read/manage/hire`, `hcm.onboarding.read/manage/self`, `hcm.performance.self/read/manage`, `hcm.training.read/manage`. **UI**: módulo «Talento». **Pruebas**: `talent.test.ts` (9).


## T9.6 — Portal del empleado y gastos/viáticos con reembolso

**Migración** `0053_hcm_expenses.sql`: categorías de gasto (cuenta contable, tope sin recibo, tarifa de viático), informes y líneas (las líneas de un informe enviado son inmutables por trigger), cuenta de reembolsos por pagar en `hcm_payroll_settings`.

**Gastos**: el empleado crea informes (`EXP-0001`) con líneas; los viáticos se calculan **tarifa × días** en el servidor (se ignora el monto escrito). Política al enviar: recibo obligatorio sobre el tope de la categoría (por defecto $75), sin fechas futuras, sin líneas repetidas en el informe; avisa si una línea parece estar ya en otro informe. Aprobación por el supervisor directo (`hcm.expenses.review`) o un aprobador general (`hcm.expenses.approve`); **nadie aprueba su propio informe**; rechazar exige nota y devuelve el informe al empleado para corregir y reenviar. Al aprobar se contabiliza por evento (`hcm.expense.approved`: Dr cuentas de gasto por categoría, Cr reembolsos por pagar); registrar el reembolso (`hcm.expenses.pay`, ACH/cheque/efectivo) emite `hcm.expense.paid` (Dr reembolsos por pagar, Cr banco). Si falta la cuenta o el período está cerrado, la aprobación falla y el informe sigue enviado.

**Portal** (`hcm.portal.self`): resumen propio (puesto, supervisor, pago, SSN enmascarado, vacaciones, solicitudes, tareas de incorporación, evaluaciones y capacitación por vencer, gastos pendientes y reembolsos), talonarios de pago de corridas aprobadas (solo las líneas del propio empleado; otros reciben 404) y edición de **datos de contacto únicamente** (teléfono, correo personal, dirección); nombre, pago, puesto y SSN siguen bajo control de RR. HH.

**Fuera de alcance (v1)**: adjuntar imágenes de recibos (solo se marca si hay recibo y su referencia), tarifas GSA/IRS precargadas (las tarifas de viático las define la empresa), kilometraje, tarjetas corporativas, adelantos, reembolso dentro de la nómina.

**Permisos**: `hcm.portal.self`, `hcm.expenses.submit/review/approve/read/manage/pay/admin`. **UI**: módulos «Mi portal» y «Gastos». **Pruebas**: `expense.test.ts` (7).
