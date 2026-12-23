# Fase 12 — CRM, servicio y proyectos: especificación

## T12.1 — CRM: leads, oportunidades, pipeline, campañas, actividades

**Migración** `0064_crm.sql`: `crm_campaigns`, `crm_stages`, `crm_leads`, `crm_opportunities`, `crm_stage_history` (**append-only**, con secuencia), `crm_activities`. Módulo API `modules/crm` (`/crm/*`), numeración `LD-00001` y `OP-00001`. Licencia: módulo `crm`. Reutiliza `PartiesService` (Datos maestros) para crear clientes.

- **Campañas**: código único, canal, presupuesto, fechas y estado. Resultados por campaña: prospectos, oportunidades, ganadas, monto ganado, **costo por prospecto** y **ROI** = (ganado − presupuesto) / presupuesto (nulo sin presupuesto).
- **Prospectos (leads)**: origen (web, referido, evento, campaña, frío, otro), campaña y responsable. **Puntaje 0–100** determinista: puntos por origen (referido 30 … frío 5) + correo 25 + teléfono 15 + empresa 20; grado A ≥ 70, B ≥ 45, C. Un correo ya usado por un prospecto abierto se rechaza (duplicado). Estados: nuevo → en gestión → calificado / descalificado (exige motivo) → convertido.
- **Conversión** (`POST leads/:id/convert`): solo prospectos *calificados*. Crea el cliente (código `CRM-00001`, empresa o persona según datos) o enlaza un cliente existente con `partyId`; si ya existe una parte con el mismo correo se rechaza con aviso (se resuelve con `partyId` o `forceNew`). Abre la oportunidad en la primera etapa abierta y deja enlazados prospecto, cliente y oportunidad.
- **Pipeline configurable**: etapas por empresa sembradas al primer uso (Nuevo 10 %, Calificado 25 %, Propuesta 50 %, Negociación 75 %, Ganada, Perdida); se puede cambiar nombre y probabilidad de las etapas abiertas. Cada oportunidad hereda la probabilidad de su etapa; **monto ponderado** = monto × probabilidad (decimales exactos, half-even).
- **Oportunidades**: mover de etapa registra un historial **inmutable** (de → a, monto, usuario). Cerrar como *ganada* o *perdida* fija el estado y la fecha de cierre; *perdida* exige motivo; una oportunidad cerrada no se edita ni se mueve.
- **Actividades**: llamada, correo, reunión, tarea o nota (la nota nace completada), ligadas a un prospecto **o** a una oportunidad, con vencimiento, responsable y marca de **vencida**.
- **Tablero** (`GET crm/summary`): pipeline abierto, ponderado por etapa, tasa de cierre (ganadas / cerradas), monto ganado, ciclo de venta promedio en días, embudo de prospectos y actividades vencidas.
- **Permisos**: `crm.leads.read/manage/convert`, `crm.pipeline.read/manage`, `crm.campaigns.read/manage`, `crm.activities.read/manage`. **UI**: módulo «CRM» con tablero Kanban del pipeline y detalle de oportunidad (historial y actividades), Prospectos (alta, calificación, conversión), Campañas (resultados y ROI) y Actividades pendientes.
- **Pruebas** `crm.test.ts` (8): puntaje, ponderación y ROI, etapas por empresa, duplicados, actividades vencidas, conversión (cliente nuevo y existente), pipeline hasta ganada/perdida, resultados de campaña, historial inmutable, aislamiento y autenticación.
- Fuera de alcance (v1): cotización automática desde la oportunidad (se arma en Ventas), envío masivo de correos, captura web de prospectos (formularios), reglas de asignación automática, pronósticos por periodo y productos por oportunidad.

## T12.2 — Servicio: tickets, SLAs, base de conocimiento, garantías

**Migración** `0065_service.sql`: `svc_sla_policies` + `svc_sla_targets`, `svc_warranties`, `svc_tickets`, `svc_ticket_comments` (**append-only**, con secuencia), `svc_articles`. Módulo API `modules/service` (`/svc/*`), numeración `TK-00001`, `KB-0001`, `WR-00001`. Licencia: módulo `svc`.

- **Políticas de SLA**: una por empresa como mínimo (se siembra «Standard» al primer uso: urgente 1 h / 4 h, alta 4 h / 24 h, normal 8 h / 72 h, baja 24 h / 7 d). Cada política define, para las cuatro prioridades, minutos de **primera respuesta** y de **resolución** (resolución ≥ respuesta); una sola es la predeterminada. Los tiempos son de reloj corrido (sin horario laboral).
- **Tickets**: cliente (debe ser cliente de la empresa), producto, canal, categoría, prioridad, responsable y garantía opcional. Al crearlos se calculan los vencimientos de respuesta y resolución según la política; **cambiar la prioridad** los recalcula desde la creación conservando el tiempo pausado. Ciclo: nuevo → abierto ⇄ esperando cliente → resuelto → cerrado (resuelto puede reabrirse; cerrado es final). Resolver exige describir la resolución y permite enlazar un artículo de conocimiento.
- **Relojes de SLA**: la **primera respuesta pública** del equipo (no las notas internas) detiene el reloj de respuesta y pasa el ticket a abierto. **Esperando al cliente** pausa el SLA; al reanudar, los vencimientos se corren por el tiempo pausado. Estados por reloj: cumplido, cumplido tarde, en tiempo, **en riesgo** (≥ 80 % de la ventana usada) e incumplido. Filtro `breached=true`.
- **Conversación**: comentarios públicos e internos, inmutables (append-only); no se comenta un ticket cerrado.
- **Garantías**: por cliente, producto y serie, con inicio y meses; el fin se calcula con ajuste a fin de mes (`2026-01-31` + 1 mes → `2026-02-27`) y cobertura inclusiva. Una serie no puede tener dos garantías activas; se pueden anular con motivo. Al abrir un ticket con garantía se verifica que sea del mismo cliente y se marca **en garantía** si está vigente.
- **Base de conocimiento**: artículos borrador → publicado → archivado, búsqueda por título/contenido/categoría (los comodines se tratan como texto), contador de vistas y votos útil/no útil (solo publicados).
- **Tablero** (`GET svc/summary`): abiertos por estado y prioridad, incumplidos, en riesgo, cumplimiento de SLA de respuesta y de resolución, tiempo medio de resolución y tickets en garantía.
- **Permisos**: `svc.tickets.read/manage`, `svc.sla.read/manage`, `svc.kb.read/manage`, `svc.warranty.read/manage`. **UI**: módulo «Servicio al cliente» con Tickets (tablero, alta, detalle con SLA y conversación), Base de conocimiento, Garantías y Políticas de SLA.
- **Pruebas** `svc.test.ts` (9): reglas de SLA/ciclo/garantía, política estándar y personalizada, garantías, tickets con recálculo, pausa y reanudación, cierre y bitácora inmutable, incumplimientos y cumplimiento, base de conocimiento, aislamiento y autenticación.
- Fuera de alcance (v1): horario laboral y feriados en el SLA, escalamiento y notificaciones automáticas, creación de tickets por correo entrante, portal de autoservicio, plantillas de respuesta y reparaciones/RMA con inventario.

## T12.3 — Proyectos

**Alcance:** proyectos con WBS jerárquico (`1`, `1.1`, `1.2.3`), tareas e hitos, recursos con tarifa de costo y de venta, hojas de horas con flujo de aprobación, costos del proyecto, presupuesto vs real, avance, valor ganado y facturación por tiempo o por hitos hacia AR.

**Modelo (`0066_projects.sql`):** `prj_resources`, `prj_projects`, `prj_tasks`, `prj_time_entries`, `prj_costs`, `prj_invoices` (vínculo con `ar_documents`).

**Reglas:**
- Tipos de facturación: `fixed` (hitos), `time_materials` (horas aprobadas + costos facturables), `non_billable`. Un proyecto facturable exige cliente; uno de precio fijo exige valor de contrato; el tipo no cambia una vez facturado.
- WBS: el código se asigna por hermanos; un padre no lleva horas propias (suma de hojas) y su avance es el promedio ponderado por horas. Los hitos no llevan horas ni hijos; en precio fijo requieren monto.
- Horas: solo en proyecto `active`, en tareas hoja; la tarifa de costo/venta se congela al registrar; máximo 24 h por recurso y día. Flujo `draft → submitted → approved | rejected → (re)submitted`; aprobar requiere permiso aparte (`prj.time.approve`). No se puede completar un proyecto con horas pendientes.
- Facturación: `bill-time` agrupa por recurso y tarifa y crea una **factura AR en borrador** (el posteo contable sigue en AR); marca las horas `invoiced`. `bill-milestone` factura una sola vez un hito terminado y nunca supera el valor del contrato.
- Resumen: % avance, horas/costo reales vs presupuesto, EV = presupuesto × avance, CPI, EAC, facturado, por facturar, ingreso ganado (precio fijo), sobrefacturación y margen.

**Límites v1:** sin dependencias entre tareas ni diagrama de Gantt, sin costeo a GL de la mano de obra del proyecto (WIP), sin hojas de horas semanales por empleado de HCM (los recursos pueden enlazar un empleado), sin impuestos por línea más allá del estado indicado, sin gastos de HCM enlazados.

## T12.4 — Contratos y suscripciones

**Alcance:** contratos recurrentes con líneas (servicio, cantidad, precio), período de facturación mensual/trimestral/anual, facturación programada hacia AR, renovaciones manuales y automáticas con escalamiento de precio, suspensión/cancelación e indicadores MRR/ARR.

**Modelo (`0067_contracts.sql`):** `ctr_contracts`, `ctr_lines`, `ctr_invoices` (único por contrato + inicio de período → facturación idempotente), `ctr_events` (historial append-only).

**Reglas:**
- Ciclo: `draft → active ⇄ suspended → cancelled`; `active → expired`. Solo un borrador se edita; los precios cambian por renovación. Activar exige cuenta de ingresos.
- Períodos anclados a la fecha de inicio (`addMonths` con ajuste de fin de mes, sin deriva). Se factura por adelantado: el período *k* vence a partir de su fecha de inicio. El último período se **prorratea por días** si el contrato termina antes.
- `POST ctr/run {asOf}` (tarea diaria): factura los períodos vencidos (hasta 12 por contrato y corrida), renueva automáticamente los contratos con `auto_renew` cuyo fin ya pasó **después** de facturar lo anterior a precios antiguos, factura los nuevos períodos y marca como `expired` los contratos sin renovación ya totalmente facturados. Un error en un contrato no detiene a los demás (se reporta en `errors`).
- Cada factura es un **borrador de AR** (impuesto por estado si el contrato lo indica); el posteo sigue en AR.
- Renovación manual: solo desde `noticeDays` antes del fin; extiende `renewalMonths` y aplica `escalatorPct` a los precios unitarios (half-even, 4 decimales); queda en el historial.
- MRR = total del período / meses; ARR = MRR × 12; resumen con contratos que vencen en 60 días.

**Límites v1:** sin cambios de cantidad a mitad de período (amendments con prorrateo), sin facturación en mora ni reglas de reconocimiento de ingreso diferido (ASC 606), sin notificaciones de renovación, sin cobro automático con tarjeta; reanudar un contrato suspendido factura los períodos acumulados.
