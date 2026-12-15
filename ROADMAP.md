# xERP — Roadmap v3

ERP modular, on-premise, escalable de pyme a gran empresa (referencia: Oracle Fusion, SAP S/4HANA, Dynamics 365).

> **Qué significa "completo"**: un ERP de este nivel nunca se "termina" (Oracle y SAP siguen agregando funciones después de décadas).
> Por eso definimos "100%" como: **todos los pilares de la Matriz de Cobertura (sección final) en estado ✅ y todas las Puertas de Calidad aprobadas**.
> Cada fase tiene un entregable utilizable y criterios de "terminado". Nada se da por hecho hasta cumplirlos.

## Principios de diseño
1. Monolito modular: un despliegue, módulos con fronteras estrictas, comunicación por eventos/API interna.
2. On-premise primero: Docker Compose (pequeña/prueba local) y Kubernetes/Helm (grande). PostgreSQL. Sin dependencias de nube.
3. Multi-empresa, multi-moneda, multi-idioma, multi-país desde el día 1.
4. Contabilidad = libro mayor único; todo módulo operativo contabiliza por eventos.
5. Extensible: campos personalizados, flujos, API REST, webhooks, plugins.
6. Seguridad y auditoría integradas, no añadidas al final.
7. Módulos activables por licencia/instalación.

## Líneas transversales (corren en TODAS las fases)
- **Calidad**: pruebas unitarias/integración/E2E, cobertura mínima, CI obligatorio.
- **Seguridad**: revisión por fase, escaneo de dependencias, cifrado, pentest antes de cada release mayor.
- **Documentación**: usuario, administrador, API, guía de instalación.
- **Localización**: cada fase añade textos traducibles; los países se añaden por paquetes.
- **Datos y migración**: importadores/exportadores por módulo.
- **Rendimiento**: pruebas de carga por módulo antes de cerrar la fase.
- **Operación**: backups, restauración probada, actualizaciones sin pérdida de datos, monitoreo.

---

## Fases

### Fase 0 — Cimientos técnicos (semanas 1–6)
- 0.1 Decisiones: stack, monorepo, convenciones, ADRs
- 0.2 CI/CD, entornos, linting, pruebas base
- 0.3 Esquema de base de datos y migraciones versionadas
- 0.4 Instalador Docker Compose (un comando) + backups básicos
- **Hecho cuando**: `docker compose up` levanta DB + backend + frontend vacíos en una PC limpia.

### Fase 1 — Plataforma y seguridad (semanas 6–14)
- 1.1 Usuarios, roles, permisos (RBAC) y segregación de funciones
- 1.2 Autenticación: local, LDAP/AD, SAML, OIDC, 2FA
- 1.3 Multi-empresa, sucursales, multi-moneda, zonas horarias, i18n
- 1.4 Auditoría de cambios, adjuntos, notificaciones, comentarios
- 1.5 Campos personalizados y numeración de documentos
- 1.6 Motor de aprobaciones/flujos v1
- 1.7 Shell de UI: navegación, búsqueda global, tablas, formularios, temas
- **Hecho cuando**: se puede crear una empresa, usuarios y roles, y todo cambio queda auditado.

### Fase 2 — Datos maestros (semanas 14–20)
- 2.1 Terceros: clientes, proveedores, contactos, direcciones
- 2.2 Productos/servicios, unidades de medida, categorías, variantes
- 2.3 Listas de precios, condiciones de pago, impuestos base
- 2.4 Importación/exportación masiva (CSV/Excel), deduplicación
- **Hecho cuando**: se cargan miles de registros maestros por importación sin errores.

### Fase 3 — Contabilidad general (semanas 20–32)
- 3.1 Plan de cuentas, dimensiones contables flexibles, centros de costo, **contabilidad por fondos** (gobierno/universidades)
- 3.2 Asientos, periodos, cierres mensuales y anuales
- 3.3 Libro mayor, balanza, balance, estado de resultados
- 3.4 Motor de contabilización por eventos (para otros módulos)
- 3.5 Reversos, recurrentes, asientos de ajuste
- **Hecho cuando**: una contabilidad de ejemplo cierra un año y cuadra.

### Fase 4 — Cuentas por pagar, por cobrar y bancos (semanas 32–44)
- 4.1 Facturas de proveedor, pagos, anticipos, notas de crédito
- 4.2 Facturas de cliente, cobros, aplicación, estados de cuenta
- 4.3 Bancos: cuentas, conciliación manual y automática, importación de extractos
- 4.4 Impuestos por país (primer país) y retenciones
- 4.5 Antigüedad de saldos, cobranza, recordatorios
- **Hecho cuando**: un ciclo factura→pago→conciliación queda contabilizado y reportado.

### Fase 5 — Inventario y almacenes (semanas 44–56)
- 5.1 Multi-almacén, ubicaciones, movimientos, transferencias
- 5.2 Lotes, series, vencimientos, trazabilidad
- 5.3 Valoración (FIFO, promedio), ajustes, conteos cíclicos
- 5.4 Reservas y disponibilidad
- 5.5 Contabilización automática de inventario
- **Hecho cuando**: el valor del inventario cuadra con la contabilidad en todo momento.

### Fase 6 — Compras (semanas 56–66)
- 6.1 Solicitudes, cotizaciones, órdenes de compra, aprobaciones
- 6.2 Recepciones, devoluciones, costos de importación
- 6.3 Cotejo 3-way (orden–recepción–factura)
- 6.4 Evaluación de proveedores, contratos marco
- **Hecho cuando**: ciclo completo de compra contabilizado y auditable.

### Fase 7 — Ventas y distribución (semanas 66–78)
- 7.1 Cotizaciones, pedidos, disponibilidad prometida
- 7.2 Entregas, facturación, devoluciones, notas de crédito
- 7.3 Precios y descuentos avanzados, comisiones
- 7.4 Punto de venta (POS) básico
- **Hecho cuando**: ciclo cotización→cobro completo. 
- 🎯 **HITO 1 — MVP comercial vendible a pymes (≈ mes 18)**

### Fase 8 — Reportes y analítica base (semanas 78–86)
- 8.1 Motor de reportes (filtros, agrupación, exportar PDF/Excel)
- 8.2 Dashboards por rol, KPIs financieros y operativos
- 8.3 Reportes programados por correo
- 8.4 Diseñador de documentos impresos (facturas, órdenes)

### Fase 9 — Recursos humanos y nómina (semanas 86–104)
- 9.1 Empleados, organigrama, puestos, contratos
- 9.2 Asistencia, turnos, vacaciones, permisos
- 9.3 Nómina (primer país), prestaciones, impuestos laborales
- 9.4 Reclutamiento, onboarding, evaluaciones, capacitación
- 9.5 Portal del empleado, gastos y viáticos
- 9.6 Contabilización de nómina

### Fase 10 — Manufactura (semanas 104–122)
- 10.1 Listas de materiales (BOM), rutas, centros de trabajo
- 10.2 Órdenes de producción, consumo, merma, subproductos
- 10.3 MRP y planificación maestra, capacidad
- 10.4 Costeo de producción y variaciones
- 10.5 Control de calidad, inspecciones, no conformidades
- 10.6 Mantenimiento de activos (preventivo/correctivo)

### Fase 11 — Logística y almacén avanzado (semanas 122–134)
- 11.1 WMS: picking, packing, olas, ubicaciones dinámicas, códigos de barras/RF
- 11.2 Transporte, rutas, fletes, tracking
- 11.3 Comercio exterior: aduanas, incoterms, costos de importación avanzados

### Fase 12 — CRM, servicio y proyectos (semanas 134–150)
- 12.1 Leads, oportunidades, pipeline, campañas
- 12.2 Tickets/soporte, base de conocimiento, SLAs
- 12.3 Proyectos: tareas, presupuesto, horas, facturación por hito
- 12.4 Contratos y suscripciones, facturación recurrente

### Fase 13 — Activos fijos y finanzas avanzadas (semanas 150–166)
- 13.1 Activos fijos: altas, depreciación, bajas, revalorización
- 13.2 Presupuestos, forecast, control presupuestal
- 13.3 Tesorería, flujo de caja proyectado, pagos masivos, divisas
- 13.4 Consolidación multi-entidad e intercompañía
- 13.5 IFRS y normas locales en paralelo, cierres avanzados

### Fase 14 — Localización multi-país y facturación electrónica (semanas 166–182)
- 14.1 Framework de paquetes por país; **paquete EE. UU. + Puerto Rico completo** (impuestos, IVU, nómina, 1099, 480.6)
- 14.2 Facturación electrónica por país (según mercado objetivo)
- 14.3 Nómina y reportes fiscales por país adicional
- **Se repite por cada país nuevo.**

### Fase 15 — Plataforma de extensibilidad (semanas 182–196)
- 15.1 API pública REST completa + documentación + SDKs
- 15.2 Webhooks, bus de eventos, conectores (bancos, e-commerce, correo)
- 15.3 Constructor de flujos y formularios sin código
- 15.4 Sistema de plugins/extensiones y marketplace
- 15.5 Portales: clientes, proveedores, empleados

### Fase 16 — Inteligencia y movilidad (semanas 196–212)
- 16.1 BI avanzado: cubos, reportes ad-hoc de usuario final
- 16.2 IA: asistente conversacional, conciliación automática, detección de anomalías, previsión de demanda
- 16.3 App móvil: aprobaciones, inventario, ventas en campo, gastos

### Fase 17 — Escala empresarial y endurecimiento (semanas 212–230)
- 17.1 Alta disponibilidad, Kubernetes/Helm, réplicas, particionado
- 17.2 Pruebas de carga (millones de transacciones, miles de usuarios)
- 17.3 Cifrado en reposo, gestión de llaves, hardening
- 17.4 Pentest externo, preparación ISO 27001 / SOC 2
- 17.5 Herramientas de migración desde SAP/Oracle/Odoo/QuickBooks/Excel
- 17.6 Actualizaciones sin parada, DR (recuperación ante desastres)

### Fase 18 — Verticales y madurez (semana 230+, continua)
- 18.1 Paquetes por industria: gobierno, universidades, seguros, sin fines de lucro, salud, retail, construcción, servicios profesionales
- 18.2 Programa de partners/implementadores, certificaciones, capacitación
- 18.3 Opción SaaS/cloud (el diseño on-premise lo permite)
- 🎯 **HITO 2 — Plataforma empresarial completa (≈ mes 52)**

---

## Hitos
| Hito | Cuándo | Qué se puede hacer |
|---|---|---|
| Alpha interna | Fin Fase 4 | Contabilidad y AP/AR funcionando |
| **MVP comercial** | Fin Fase 7 (≈ mes 24–30 solo) | Pyme comercial opera completa |
| Beta ampliada | Fin Fase 12 | Mediana empresa con RRHH, manufactura, CRM |
| 1.0 empresarial | Fin Fase 17 | Gran empresa, HA, seguridad certificable |
| Plataforma madura | Fase 18 | Verticales, partners, ecosistema |

*Los tiempos de las fases asumen ~8–15 personas. Para un solo desarrollador ver "Plan realista para un desarrollador".*

## Puertas de calidad (una fase no cierra sin esto)
- [ ] Pruebas automáticas pasan y cobertura ≥ umbral acordado
- [ ] Contabilidad cuadra (débitos = créditos) en todos los escenarios de la fase
- [ ] Permisos y auditoría verificados en cada pantalla/endpoint nuevo
- [ ] Prueba de carga del módulo
- [ ] Importadores/exportadores y reportes del módulo
- [ ] Documentación de usuario y administrador
- [ ] Instalación limpia y actualización desde versión anterior probadas
- [ ] Demo con datos realistas aceptada

## Matriz de cobertura (referencia Oracle Fusion) — checklist de "100%"
| Pilar | Fases | Estado |
|---|---|---|
| Plataforma, seguridad, multi-empresa | 0–1 | ⬜ |
| Datos maestros | 2 | ⬜ |
| Finanzas (GL, AP, AR, bancos, activos, tesorería, consolidación) | 3, 4, 13 | ⬜ |
| Compras / Procurement | 6 | ⬜ |
| Ventas y distribución / Order Mgmt | 7 | ⬜ |
| Inventario y almacenes | 5, 11 | ⬜ |
| Manufactura y calidad | 10 | ⬜ |
| Mantenimiento | 10 | ⬜ |
| Cadena de suministro y logística | 11 | ⬜ |
| Capital humano (HCM) y nómina | 9 | ⬜ |
| CRM / Servicio al cliente | 12 | ⬜ |
| Gestión de proyectos | 12 | ⬜ |
| Contratos y suscripciones | 12 | ⬜ |
| Presupuestos y planificación (EPM) | 13 | ⬜ |
| Cumplimiento fiscal y localización | 4, 14 | ⬜ |
| Reportes, BI y analítica | 8, 16 | ⬜ |
| IA y automatización | 16 | ⬜ |
| Integraciones, API, plugins | 15 | ⬜ |
| Móvil y portales | 15, 16 | ⬜ |
| Escala, HA, seguridad certificable | 17 | ⬜ |
| Migración e implementación | 17, 18 | ⬜ |

## Riesgos
- **Alcance**: mitigado con fases vendibles y puertas de calidad.
- **Localización fiscal**: cada país es un mini-proyecto; elegir país inicial pronto.
- **Deuda técnica**: reservar ~15 % de cada fase para refactor y pruebas.
- **Dependencia de pocas personas**: documentar decisiones (ADRs) desde la Fase 0.

## Decisiones tomadas (15-dic-2026)
| Tema | Decisión |
|---|---|
| Mercado inicial | Estados Unidos y Puerto Rico |
| Equipo | 1 desarrollador (tú) + Claude como asistente de programación |
| Industria | **Horizontal**: un núcleo único + paquetes por industria (universidad, gobierno, seguros, empresa privada, sin fines de lucro, etc.) |
| Licenciamiento | Propietario, código cerrado |
| Despliegue | On-premise primero; cloud queda para más adelante |

## Stack tecnológico (el estándar de la industria para un ERP moderno)
| Capa | Tecnología | Por qué |
|---|---|---|
| Lenguaje | **TypeScript** en backend y frontend | Un solo lenguaje = ideal para un desarrollador; ecosistema enorme |
| Backend | **NestJS** (Node.js) | Arquitectura modular nativa, encaja con "monolito modular" |
| Base de datos | **PostgreSQL** | Transaccional, robusta, sin costo de licencia, particionado y JSONB |
| ORM / migraciones | Prisma o Drizzle | Migraciones versionadas y tipado |
| Caché y colas | **Redis** + BullMQ | Trabajos en segundo plano, reportes, correos |
| Búsqueda | PostgreSQL full-text (OpenSearch si hace falta) | |
| Frontend | **React + TypeScript**, Vite, TanStack Table/Query | Tablas y formularios densos típicos de ERP |
| API | REST (OpenAPI) + webhooks; GraphQL opcional | |
| Almacenamiento de archivos | Disco/NFS o compatible S3 (MinIO) on-premise | |
| Reportes/PDF | Motor propio + Puppeteer/PDFKit, exportación Excel | |
| Despliegue | Docker Compose → Kubernetes/Helm | |
| Observabilidad | Prometheus + Grafana, logs estructurados | |
| Pruebas | Vitest/Jest, Playwright (E2E), k6 (carga) | |

**Protección del código (propietario + on-premise):** se entrega como imágenes Docker compiladas/empaquetadas, con **licencias firmadas** (clave por cliente, módulos habilitados, vencimiento, funcionamiento sin internet), acuerdo EULA y registro de instalaciones.

## Localización inicial: Estados Unidos y Puerto Rico
- **Contabilidad**: US GAAP; contabilidad por fondos para gobierno/universidades/sin fines de lucro (GASB/FASB).
- **Impuestos**: sales & use tax por estado/condado (integración tipo Avalara o tablas propias); **IVU de Puerto Rico** (11.5 % estatal+municipal) y reportes a Hacienda (SURI).
- **Nómina**: federal (941, W-2, W-4, FICA, FUTA), estatal, y **Puerto Rico** (planilla trimestral, Seguro Choferil, SINOT, Seguro Social, Hacienda, Fondo del Seguro del Estado).
- **Pagos a terceros**: formularios 1099 (EE. UU.) y 480.6A/480.6B (PR); pagos ACH, cheques, positive pay.
- **Facturación**: formato EE. UU./PR, idiomas inglés y español, moneda USD.
- **Cumplimiento**: SOX, CCPA/leyes estatales de privacidad, HIPAA (si se usa en salud), FERPA (universidades), Single Audit / 2 CFR 200 (fondos federales, gobierno y universidades).

## Estrategia de industrias (núcleo común + paquetes)
El núcleo (Fases 0–8) es igual para todos. Cada industria se añade como **paquete de módulos y configuración** en la Fase 18, reutilizando el núcleo:
| Industria | Módulos específicos clave |
|---|---|
| Gobierno | Contabilidad por fondos, presupuesto público, compromisos/obligaciones, compras públicas y licitaciones, subvenciones |
| Universidades | Subvenciones y fondos restringidos, matrícula y cobros estudiantiles, ayudas financieras, nómina académica |
| Seguros | Pólizas, primas, reclamaciones, comisiones de agentes, reaseguro, reservas |
| Empresa privada (comercio/manufactura/servicios) | Ya cubierto por Fases 5–12 |
| Sin fines de lucro | Donaciones, subvenciones, contabilidad por fondos |
| Salud | Facturación de servicios, inventario clínico, HIPAA |

> Recomendación: **diseñar el núcleo con contabilidad por fondos y dimensiones flexibles desde la Fase 3**. Es lo que permite servir a gobierno y universidades sin reescribir. Agregarlo después es muy costoso.

## Plan realista para un desarrollador
Los tiempos de las fases asumen un equipo de 8–15. Trabajando solo (con Claude acelerando la programación), la estimación honesta es:
| Etapa | Fases | Duración estimada (solo) |
|---|---|---|
| Fundación | 0–2 | 5–7 meses |
| Finanzas núcleo | 3–4 | 7–10 meses |
| Operaciones (inventario, compras, ventas) | 5–7 | 10–14 meses |
| **MVP comercial** | Fin Fase 7 | **≈ mes 24–30** |
| Reportes + RRHH/nómina | 8–9 | 8–12 meses |
| Manufactura, logística, CRM, proyectos | 10–12 | 14–20 meses |
| Finanzas avanzadas, localización, extensibilidad | 13–15 | 12–18 meses |
| IA, móvil, escala, verticales | 16–18 | 18–24 meses |
Total aproximado: **6–8 años** para el 100 % trabajando solo. Cómo acortarlo:
1. **Vender el MVP al llegar a la Fase 7** (o antes, con finanzas + compras para un primer cliente piloto) y financiar contratar ayuda.
2. **Primer cliente piloto temprano** (Fase 4–5) para validar con datos reales.
3. **Contratar** primero: QA, frontend, y un especialista en contabilidad/nómina de EE. UU. y PR.
4. **No reinventar**: usar librerías para PDF, auth, tablas, y servicios (Avalara, Plaid) para lo no diferenciador.
5. **Automatizar pruebas desde el día 1**: es lo único que permite a una persona sostener un sistema tan grande.

## Decisiones pendientes
1. ¿Primer vertical para el cliente piloto (aunque el núcleo sea horizontal)? Define qué se construye primero tras la Fase 7.
2. ¿Presupuesto/financiamiento para contratar ayuda en algún momento?
3. ¿Se necesita soporte offline/instalación sin internet desde el inicio (típico en gobierno)?
