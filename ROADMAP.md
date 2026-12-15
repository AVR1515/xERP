# xERP — Roadmap

ERP modular, on-premise, escalable de pyme a gran empresa (meta: nivel Oracle Fusion / SAP / Dynamics).

## Principios de diseño (deciden todo lo demás)

1. **Monolito modular**: un solo despliegue, módulos con fronteras estrictas y comunicación por eventos/API interna. Se puede partir en servicios después si hace falta.
2. **On-premise primero**: instalación con Docker Compose (pyme) y Kubernetes/Helm (grande). Sin dependencias de nube. PostgreSQL como base de datos.
3. **Multi-empresa desde el día 1**: múltiples entidades legales, sucursales, monedas e idiomas en el modelo de datos.
4. **Escalable por configuración**: módulos activables por licencia/instalación; la pyme usa 3, la corporación usa 30.
5. **Extensible**: campos personalizados, flujos de trabajo configurables, API REST/GraphQL, webhooks, plugins.
6. **Contabilidad como libro mayor único**: todo módulo operativo genera asientos contables vía eventos.
7. **Auditoría y seguridad integradas**: RBAC, trazabilidad de cada cambio, segregación de funciones.

## Stack propuesto (a confirmar)

- Backend: TypeScript (NestJS) o Java/Kotlin (Spring) — decidir según el equipo.
- DB: PostgreSQL (+ Redis para caché/colas).
- Frontend: React + TypeScript, librería de componentes propia.
- Empaquetado: Docker / Helm. CI/CD con pruebas automáticas.
- Reportes: motor propio sobre SQL + exportación PDF/Excel.

---

## Fase 0 — Fundamentos (mes 0–2)
- Decisiones de arquitectura, stack, convenciones, monorepo, CI.
- Instalador on-premise básico (Docker Compose), migraciones de DB, backups.
- Identidad: usuarios, roles, permisos (RBAC), SSO (LDAP/SAML/OIDC).
- Multi-empresa, multi-moneda, multi-idioma (i18n), zonas horarias.
- Registro de auditoría, notificaciones, adjuntos, campos personalizados.
- Framework de módulos y de flujos de aprobación.
- **Entregable**: plataforma vacía pero instalable, con login y administración.

## Fase 1 — Núcleo financiero (mes 2–6)
- Plan de cuentas, libro mayor, asientos, periodos y cierres.
- Cuentas por pagar y por cobrar, bancos y conciliación.
- Impuestos configurables por país (empezar con 1–2 países).
- Reportes: balance, estado de resultados, flujo de caja, mayor.
- **Entregable**: contabilidad usable para una pyme.

## Fase 2 — Ventas, compras e inventario (mes 6–11)
- Maestro de productos, clientes, proveedores, listas de precios.
- Compras: solicitud → orden → recepción → factura (3-way match).
- Ventas: cotización → pedido → entrega → factura.
- Inventario: multi-almacén, lotes/series, movimientos, valoración (FIFO/promedio), conteos.
- Integración automática con contabilidad.
- **Entregable**: ciclo completo comprar–almacenar–vender–cobrar. **Primer MVP vendible.**

## Fase 3 — Personas (mes 11–15)
- RRHH: empleados, estructura organizacional, contratos.
- Nómina (por país), asistencia, vacaciones/permisos.
- Reclutamiento, evaluaciones de desempeño, portal del empleado.
- Gastos y viáticos.

## Fase 4 — Manufactura y cadena de suministro (mes 15–21)
- Listas de materiales (BOM), rutas, órdenes de producción.
- MRP / planificación de materiales, capacidad, costos de producción.
- Control de calidad, mantenimiento de activos.
- Logística: transporte, WMS (ubicaciones, picking, packing).

## Fase 5 — CRM, proyectos y activos (mes 21–26)
- CRM: leads, oportunidades, pipeline, campañas, servicio al cliente/tickets.
- Proyectos: tareas, presupuestos, horas, facturación por proyecto.
- Activos fijos: depreciación, bajas, revalorización.
- Contratos y suscripciones, facturación recurrente.

## Fase 6 — Finanzas avanzadas y cumplimiento (mes 26–32)
- Consolidación multi-entidad, eliminaciones intercompañía.
- Presupuestos, forecasting, centros de costo/rentabilidad.
- Tesorería, gestión de riesgo cambiario, pagos masivos.
- Facturación electrónica y cumplimiento fiscal por país (ampliar países).
- Normas contables IFRS / locales en paralelo.

## Fase 7 — Inteligencia y plataforma (mes 32–38)
- BI integrado: dashboards, cubos, reportes ad-hoc de usuario.
- Constructor de flujos de trabajo y formularios sin código.
- API pública completa, webhooks, marketplace de plugins.
- IA: asistente, conciliación automática, detección de anomalías, previsión de demanda.
- App móvil (aprobaciones, inventario, ventas en campo).

## Fase 8 — Escala empresarial (mes 38+)
- Alta disponibilidad, clustering, particionado de datos, réplicas.
- Rendimiento con millones de transacciones; pruebas de carga.
- Certificaciones de seguridad (ISO 27001, SOC 2), cifrado en reposo.
- Herramientas de migración desde SAP/Oracle/Odoo/Excel.
- Verticales: retail, salud, construcción, distribución, servicios.
- Posible opción cloud/SaaS en el futuro (el diseño on-premise lo permite).

---

## Cómo escala a cada tamaño de empresa

| Tamaño | Módulos típicos | Despliegue |
|---|---|---|
| Pequeña | Finanzas + Ventas + Compras + Inventario | 1 servidor, Docker Compose |
| Mediana | + RRHH, CRM, Proyectos, Manufactura básica | 2–3 servidores, DB dedicada |
| Grande | Todo + consolidación, BI, WMS, integraciones | Kubernetes, HA, réplicas |

## Riesgos principales
- **Alcance**: Oracle/SAP tienen miles de ingenieros-año. Mitigar entregando por fases vendibles (Fase 2 ya es útil).
- **Localización fiscal**: cada país es un proyecto. Empezar por un país objetivo.
- **Migración de datos de clientes**: planificar herramientas desde temprano.

## Decisiones pendientes (para la siguiente conversación)
1. ¿País/mercado inicial (impuestos, facturación electrónica)?
2. ¿Tamaño del equipo y stack preferido?
3. ¿Industria objetivo inicial (comercio, manufactura, servicios)?
4. ¿Código abierto, propietario o híbrido?
