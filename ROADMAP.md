# xERP — Roadmap de implementación (para agente de IA)

> **Lector objetivo: un agente de IA que implementa el sistema de forma autónoma, tarea por tarea.**
> No hay estimaciones de tiempo, equipo ni presupuesto. El orden lo define el grafo de dependencias.
> Idioma de este documento: español. Idioma del código, identificadores, commits y API: inglés. Textos de UI: i18n (en-US y es-PR/es-US).

---

## 0. Qué se construye (léelo primero)

**xERP**: ERP modular, **propietario (código cerrado)**, **on-premise**, comparable a Oracle Fusion / SAP S/4HANA / Dynamics 365.
- Mercado inicial: **Estados Unidos y Puerto Rico** (moneda USD, inglés/español).
- **Horizontal**: un núcleo único sirve a cualquier industria (empresa privada, gobierno, universidades, seguros, sin fines de lucro, salud…). Lo específico de cada industria se agrega como **paquetes** (Fase 18) sin modificar el núcleo.
- Debe escalar de una empresa pequeña (1 servidor, Docker Compose) a una grande (Kubernetes, alta disponibilidad).
- Cada empresa activa solo los módulos que licencia.

## 1. Protocolo de trabajo del agente

Repite este ciclo hasta que todas las tareas estén en `[x]`:

1. Lee este archivo y `docs/DECISIONS.md` (ADRs). Respeta las decisiones ya tomadas.
2. Elige la **primera tarea `[ ]` cuyas dependencias (`needs:`) estén todas en `[x]`**.
3. Si es la primera tarea de una fase, crea `docs/phases/NN-spec.md` con el diseño detallado (modelo de datos, endpoints, pantallas, eventos, casos de prueba) y confírmalo contra los principios de la sección 2.
4. Implementa la tarea completa: migraciones, backend, frontend, permisos, auditoría, i18n, pruebas, documentación.
5. Verifica todos los criterios de **Done when** de la tarea y la **Definition of Done global** (sección 4). Si algo falla, corrige antes de continuar.
6. Marca la tarea `[x]`, actualiza `docs/DECISIONS.md` si tomaste una decisión de diseño, haz commit (un commit por tarea, mensaje `feat(<modulo>): <tarea-id> <resumen>`) y sigue con la siguiente.
7. Al terminar todas las tareas de una fase, ejecuta la **Puerta de fase** (sección 5) y actualiza la Matriz de Cobertura (sección 7).
8. **Nunca** saltes tareas, ni marques `[x]` algo sin pruebas pasando. Si una tarea es ambigua, elige la opción más estándar de la industria, regístrala en `docs/DECISIONS.md` y continúa. Detente a preguntar solo ante: decisiones legales/fiscales con riesgo real, borrado de datos, o cambios que rompan decisiones previas.

## 2. Principios de arquitectura (inviolables)

1. **Monolito modular**: un solo despliegue; cada módulo en `apps/api/src/modules/<modulo>` con su propia API pública interna. Un módulo **no** importa tablas ni servicios internos de otro; se comunican por servicios exportados o por **eventos de dominio**.
2. **Multi-tenant lógico por empresa**: toda tabla de negocio lleva `company_id` (y `legal_entity_id` cuando aplique); todo query se filtra por él. Una instalación on-premise puede alojar varias empresas.
3. **Contabilidad = libro mayor único**: los módulos operativos nunca escriben asientos directamente; emiten eventos (`InvoicePosted`, `GoodsReceived`, …) y el **motor de contabilización** genera los asientos. Débitos = créditos siempre, validado en DB y en código.
4. **Dimensiones contables flexibles y contabilidad por fondos desde el inicio** (necesario para gobierno, universidades y sin fines de lucro).
5. **Dinero**: tipo decimal exacto (`numeric(20,6)` en DB, `Decimal` en código), nunca floats. Cada importe guarda moneda; tasas de cambio con fecha.
6. **Inmutabilidad contable**: documentos contabilizados no se editan; se corrigen con reversos/notas. Periodos cerrados no aceptan asientos.
7. **Auditoría total**: cada creación/cambio/borrado lógico registra quién, cuándo, antes/después. Borrado físico prohibido en datos de negocio (soft delete).
8. **Seguridad por defecto**: RBAC + permisos por acción y por empresa; segregación de funciones; secretos fuera del código; validación de entrada en toda API; consultas parametrizadas.
9. **Todo configurable por datos, no por código**: numeraciones, impuestos, flujos de aprobación, campos personalizados, plantillas de documentos.
10. **API primero**: toda funcionalidad de UI existe como endpoint REST documentado (OpenAPI) con permisos.
11. **Idempotencia y concurrencia**: operaciones de posteo idempotentes; bloqueo optimista (`version`) en documentos editables.
12. **On-premise real**: sin servicios cloud obligatorios; funciona sin internet (licencias firmadas verificables offline).

## 3. Stack y estructura del repositorio

| Capa | Tecnología |
|---|---|
| Lenguaje | TypeScript (strict) en todo |
| Backend | NestJS (Node LTS), arquitectura modular |
| Base de datos | PostgreSQL (última estable); migraciones versionadas (Prisma o Drizzle; decidir en T0.1 y registrar ADR) |
| Caché / colas | Redis + BullMQ |
| Frontend | React + Vite, TanStack Query/Table, componentes propios |
| API | REST + OpenAPI generado; webhooks |
| Archivos | Disco/NFS o S3-compatible (MinIO) |
| PDF/Excel | Puppeteer o PDFKit; ExcelJS |
| Pruebas | Vitest/Jest, Playwright (E2E), k6 (carga) |
| Despliegue | Docker Compose → Helm/Kubernetes |
| Observabilidad | logs JSON, Prometheus, Grafana |

```
xerp/
├─ apps/
│  ├─ api/            # NestJS; src/modules/<modulo>/{domain,application,infrastructure,api}
│  ├─ web/            # React
│  └─ worker/         # procesos en segundo plano
├─ packages/          # shared-types, ui, i18n, country-packs/<pais>, industry-packs/<industria>
├─ deploy/            # docker-compose, helm, scripts de instalación/backup/restore
├─ docs/              # DECISIONS.md, phases/NN-spec.md, user/, admin/, api/
├─ ROADMAP.md  CLAUDE.md
```

Convenciones: nombres de tablas `snake_case` plural con prefijo de módulo (`gl_journal_entries`); IDs UUID v7; fechas UTC `timestamptz`; endpoints `/api/v1/<modulo>/<recurso>`; permisos `<modulo>.<recurso>.<accion>`; eventos `<Modulo>.<Hecho>`.

## 4. Definition of Done global (aplica a CADA tarea)

- [ ] Migración de DB incluida, reversible y probada.
- [ ] Endpoints con validación, permisos, auditoría y documentación OpenAPI.
- [ ] UI con i18n (en-US + es), estados de carga/error/vacío, accesible (teclado, ARIA).
- [ ] Pruebas unitarias + integración; E2E para flujos principales; cobertura de la lógica de dominio ≥ 80 %.
- [ ] Si toca dinero: pruebas de redondeo, multimoneda y balance débito=crédito.
- [ ] Lint, typecheck, build y CI en verde.
- [ ] Datos semilla/demo y documentación de usuario en `docs/user/`.
- [ ] Sin secretos ni datos personales en el código ni en los logs.

## 5. Puerta de fase (al cerrar cada fase)

- [ ] Todas las tareas de la fase en `[x]`.
- [ ] Instalación limpia (`docker compose up` en máquina vacía) y **actualización desde la versión previa** funcionan, con datos conservados.
- [ ] Prueba de carga del módulo (k6) documentada y sin regresiones.
- [ ] Revisión de seguridad: permisos en todos los endpoints nuevos, dependencias sin vulnerabilidades críticas.
- [ ] Backup y restauración probados.
- [ ] Escenario demo de punta a punta documentado y ejecutable con datos semilla.
- [ ] `docs/phases/NN-spec.md` refleja lo realmente implementado.

---

## 6. Fases y tareas

Formato: `[ ] ID — descripción` · `needs:` dependencias · **Done when:** criterio verificable.

### FASE 0 — Cimientos técnicos
- [x] **T0.1** Inicializar monorepo (pnpm workspaces), TypeScript strict, ESLint, Prettier, commit hooks; escribir `docs/DECISIONS.md` con ADR de stack y ORM. · **Done when:** `pnpm build && pnpm lint && pnpm test` pasan en limpio.
- [ ] **T0.2** *(workflow escrito en `.github/workflows/ci.yml`; falta verlo en verde en GitHub)* CI (GitHub Actions): lint, typecheck, pruebas, build de imágenes, escaneo de dependencias. · needs: T0.1 · **Done when:** pipeline verde en cada push.
- [x] **T0.3** API NestJS base: configuración por entorno, logging JSON, manejo global de errores, healthchecks, OpenAPI. · needs: T0.1 · **Done when:** `/health` y `/docs` responden.
- [ ] **T0.4** *(runner SQL up/down con pruebas locales listo; falta DB efímera en CI)* PostgreSQL + migraciones + pruebas de integración con DB efímera (testcontainers). · needs: T0.3 · **Done when:** migración up/down automatizada en CI.
- [ ] **T0.5** *(shell inicial listo; falta cliente tipado desde OpenAPI)* Frontend base (React/Vite), cliente de API tipado generado desde OpenAPI, layout vacío. · needs: T0.3 · **Done when:** la web carga y llama a `/health`.
- [ ] **T0.6** Worker + Redis/BullMQ (cola de ejemplo). · needs: T0.3 · **Done when:** un job de prueba se encola y procesa.
- [ ] **T0.7** *(compose, Dockerfiles e install.sh escritos; falta probar en máquina limpia)* Instalador on-premise: `deploy/docker-compose.yml` (db, redis, api, worker, web, proxy con TLS), script `install.sh`, variables `.env.example`. · needs: T0.4, T0.5, T0.6 · **Done when:** un solo comando levanta todo en máquina limpia.
- [ ] **T0.8** *(backup.sh/restore.sh escritos; falta probar ciclo completo)* Backups y restauración (`backup.sh`/`restore.sh`) y script de actualización con migraciones. · needs: T0.7 · **Done when:** backup→borrar→restaurar recupera los datos.

### FASE 1 — Plataforma, identidad y seguridad
- [ ] **T1.1** Módulo `iam`: usuarios, roles, permisos (RBAC `<modulo>.<recurso>.<accion>`), grupos, sesiones/JWT con refresh, política de contraseñas. · needs: Fase 0 · **Done when:** un usuario con rol limitado no accede a endpoints sin permiso (prueba automática por endpoint).
- [ ] **T1.2** Autenticación empresarial: 2FA (TOTP), LDAP/Active Directory, OIDC y SAML (configurables por instalación). · needs: T1.1 · **Done when:** login por cada método probado con proveedor simulado.
- [ ] **T1.3** Módulo `org`: empresas, entidades legales, sucursales, departamentos; contexto de empresa activo en cada request. · needs: T1.1 · **Done when:** datos de una empresa jamás visibles desde otra (prueba de aislamiento).
- [ ] **T1.4** Localización base: i18n (en-US, es), monedas, tasas de cambio, zonas horarias, formatos de fecha/número, calendario fiscal. · needs: T1.3
- [ ] **T1.5** Auditoría: registro automático antes/después, visor de auditoría, retención configurable. · needs: T1.1 · **Done when:** todo cambio en entidades de T1.1–T1.3 aparece en el visor.
- [ ] **T1.6** Servicios comunes: adjuntos, comentarios, notificaciones (in-app y correo SMTP), etiquetas. · needs: T1.1
- [ ] **T1.7** Numeración de documentos configurable (series por empresa/tipo/año, sin huecos cuando se requiera). · needs: T1.3
- [ ] **T1.8** Campos personalizados (definibles por entidad, tipos, validaciones, visibles en API/UI/reportes). · needs: T1.1
- [ ] **T1.9** Motor de aprobaciones y flujos v1 (reglas por monto/rol/entidad, delegación, escalamiento, historial). · needs: T1.1, T1.6
- [ ] **T1.10** Licenciamiento: licencias firmadas verificables offline (módulos, nº de usuarios, vencimiento, empresa) y guardas por módulo. · needs: T1.1
- [ ] **T1.11** Shell de UI: navegación por módulos licenciados/permitidos, búsqueda global, tabla de datos avanzada (filtros, orden, columnas, exportar), formularios, temas claro/oscuro, atajos de teclado. · needs: T1.1 · **Done when:** un módulo nuevo se registra con ≤ 1 archivo de configuración.
- [ ] **T1.12** Administración: gestión de usuarios/roles/empresas/licencia/auditoría desde la UI. · needs: T1.2–T1.11

### FASE 2 — Datos maestros
- [ ] **T2.1** Terceros unificados (cliente, proveedor, empleado, otro): datos legales, EIN/SSN/NIF PR (cifrados), contactos, direcciones, cuentas bancarias, clasificaciones. · needs: Fase 1
- [ ] **T2.2** Catálogo de productos/servicios: tipos, categorías, variantes, unidades y conversiones, códigos de barras, atributos. · needs: Fase 1
- [ ] **T2.3** Condiciones de pago, listas de precios, métodos de pago, términos de entrega. · needs: T2.1, T2.2
- [ ] **T2.4** Importación/exportación masiva (CSV/Excel) con validación, previsualización, errores por fila, deshacer. · needs: T2.1, T2.2
- [ ] **T2.5** Detección de duplicados y fusión de registros con trazabilidad. · needs: T2.1

### FASE 3 — Contabilidad general (`gl`)
- [ ] **T3.1** Plan de cuentas (jerárquico, tipos, normalidad), múltiples libros (GAAP, fiscal), dimensiones configurables, centros de costo y **fondos** (restringidos/no restringidos). · needs: Fase 2
- [ ] **T3.2** Calendario contable y periodos (abrir/cerrar/bloquear por módulo). · needs: T3.1
- [ ] **T3.3** Asientos manuales: borrador→aprobación→posteo, validación débito=crédito, multimoneda, adjuntos. · needs: T3.1, T3.2, T1.9
- [ ] **T3.4** **Motor de contabilización por eventos**: reglas configurables que convierten eventos de otros módulos en asientos; reproducible e idempotente. · needs: T3.3 · **Done when:** un evento de prueba genera su asiento correcto y reintentarlo no duplica.
- [ ] **T3.5** Reversos, asientos recurrentes y de ajuste, reclasificaciones, revaluación de moneda extranjera. · needs: T3.3
- [ ] **T3.6** Mayor, balanza de comprobación, balance general, estado de resultados, drill-down hasta el documento origen. · needs: T3.3
- [ ] **T3.7** Cierres mensual/anual (cierre de resultados, saldos iniciales). · needs: T3.5, T3.6 · **Done when:** un año de datos semilla cierra y el balance cuadra.

### FASE 4 — Cuentas por pagar, por cobrar, bancos e impuestos
- [ ] **T4.1** Motor de impuestos: jurisdicciones, tasas, exenciones; **sales & use tax por estado/condado** e **IVU de Puerto Rico**; interfaz para proveedor externo opcional (Avalara-like). · needs: Fase 3
- [ ] **T4.2** AP: facturas de proveedor, notas de débito/crédito, anticipos, retenciones, aprobaciones. · needs: T4.1, T3.4
- [ ] **T4.3** Pagos a proveedores: lotes, ACH (NACHA), cheques, positive pay, formularios 1099 (EE. UU.) y 480.6A/B (PR). · needs: T4.2
- [ ] **T4.4** AR: facturas de cliente, notas de crédito, recibos de cobro, aplicación de pagos, anticipos, estados de cuenta. · needs: T4.1, T3.4
- [ ] **T4.5** Cobranza: antigüedad de saldos, recordatorios, cargos por mora, límites de crédito. · needs: T4.4
- [ ] **T4.6** Bancos: cuentas, importación de extractos (OFX/CSV/BAI2), conciliación manual y por reglas. · needs: T4.3, T4.4
- [ ] **T4.7** Reportes de impuestos (ventas/IVU), antigüedad de AP/AR, flujo de efectivo. · needs: T4.2–T4.6
- [ ] **T4.8** Plantillas de documentos imprimibles (facturas, cheques, recibos) personalizables. · needs: T4.2, T4.4

### FASE 5 — Inventario y almacenes (`inv`)
- [ ] **T5.1** Almacenes, ubicaciones, tipos de movimiento, transferencias entre almacenes. · needs: Fase 2
- [ ] **T5.2** Lotes, series, vencimientos, trazabilidad hacia adelante y atrás. · needs: T5.1
- [ ] **T5.3** Valoración (FIFO, costo promedio, estándar), costos landed, ajustes y revaluaciones. · needs: T5.1, T3.4
- [ ] **T5.4** Disponibilidad y reservas; conteos físicos y cíclicos. · needs: T5.1
- [ ] **T5.5** Contabilización automática de inventario y conciliación con el mayor. · needs: T5.3 · **Done when:** valor de inventario = saldo contable en todo momento (prueba automática).

### FASE 6 — Compras (`proc`)
- [ ] **T6.1** Solicitudes de compra con aprobación. · needs: Fases 4, 5
- [ ] **T6.2** RFQ y cotizaciones, comparativo, órdenes de compra, contratos marco, órdenes abiertas. · needs: T6.1
- [ ] **T6.3** Recepciones, devoluciones a proveedor, recepciones parciales. · needs: T6.2
- [ ] **T6.4** Cotejo 3-way (orden–recepción–factura) con tolerancias y excepciones. · needs: T6.3, T4.2
- [ ] **T6.5** Evaluación y portal básico de proveedores. · needs: T6.2

### FASE 7 — Ventas y distribución (`sales`)
- [ ] **T7.1** Cotizaciones, pedidos, disponibilidad prometida, reglas de precio y descuento, comisiones. · needs: Fases 4, 5
- [ ] **T7.2** Entregas/envíos, facturación desde pedido, devoluciones y notas de crédito. · needs: T7.1
- [ ] **T7.3** Punto de venta (POS) con modo offline y cierre de caja. · needs: T7.2
- [ ] **T7.4** Pedidos de cliente por portal/API. · needs: T7.1
- **Hito:** ciclo completo compra–almacén–venta–cobro contabilizado = **MVP comercial**.

### FASE 8 — Reportes, analítica base y documentos
- [ ] **T8.1** Motor de reportes (definición declarativa, filtros, agrupación, totales, exportar PDF/Excel/CSV). · needs: Fase 3
- [ ] **T8.2** Dashboards por rol y KPIs financieros/operativos configurables. · needs: T8.1
- [ ] **T8.3** Reportes programados por correo y bandeja de reportes. · needs: T8.1
- [ ] **T8.4** Diseñador visual de plantillas de documentos. · needs: T4.8

### FASE 9 — Capital humano y nómina (`hcm`)
- [ ] **T9.1** Empleados, organigrama, puestos, contratos, historial laboral. · needs: Fase 2
- [ ] **T9.2** Asistencia, turnos, vacaciones, licencias y permisos con acumulación. · needs: T9.1
- [ ] **T9.3** Nómina EE. UU. federal/estatal (FICA, FUTA/SUTA, retenciones, W-2/W-4, 941) y **Puerto Rico** (Hacienda, Seguro Social, SINOT, Seguro Choferil, Fondo del Seguro, planilla trimestral, 499R-2/W-2PR). · needs: T9.1, T9.2
- [ ] **T9.4** Contabilización de nómina, pagos (ACH), beneficios y deducciones. · needs: T9.3, T3.4
- [ ] **T9.5** Reclutamiento, onboarding, evaluaciones, capacitación. · needs: T9.1
- [ ] **T9.6** Portal del empleado y gastos/viáticos con reembolso. · needs: T9.1, T4.3

### FASE 10 — Manufactura, calidad y mantenimiento (`mfg`)
- [ ] **T10.1** BOM multinivel, rutas, centros de trabajo, versiones. · needs: Fase 5
- [ ] **T10.2** Órdenes de producción: consumo, mermas, subproductos, reporte de avance. · needs: T10.1
- [ ] **T10.3** MRP y plan maestro de producción, capacidad finita/infinita. · needs: T10.2, T6.2
- [ ] **T10.4** Costeo de producción y análisis de variaciones. · needs: T10.2, T3.4
- [ ] **T10.5** Calidad: planes de inspección, no conformidades, CAPA. · needs: T10.2
- [ ] **T10.6** Mantenimiento de equipos (preventivo/correctivo, repuestos, órdenes de trabajo). · needs: T5.1

### FASE 11 — Logística y almacén avanzado (`wms`, `tms`)
- [ ] **T11.1** WMS: picking, packing, olas, putaway, códigos de barras/escáner. · needs: Fase 5
- [ ] **T11.2** Transporte: rutas, transportistas, fletes, seguimiento. · needs: T7.2
- [ ] **T11.3** Comercio exterior: aduanas, incoterms, costos de importación. · needs: T6.3

### FASE 12 — CRM, servicio y proyectos
- [ ] **T12.1** CRM: leads, oportunidades, pipeline, campañas, actividades. · needs: Fase 7
- [ ] **T12.2** Servicio: tickets, SLAs, base de conocimiento, garantías. · needs: T12.1
- [ ] **T12.3** Proyectos: WBS, tareas, recursos, presupuesto, hojas de horas, facturación por hitos/tiempo. · needs: Fases 4, 9
- [ ] **T12.4** Contratos y suscripciones, facturación recurrente, renovaciones. · needs: Fase 7

### FASE 13 — Activos fijos y finanzas avanzadas
- [ ] **T13.1** Activos fijos: altas, depreciación (múltiples métodos/libros), transferencias, bajas, revalorización. · needs: Fase 4
- [ ] **T13.2** Presupuestos, forecast, control presupuestal y **compromisos/obligaciones (encumbrances)**. · needs: Fase 3
- [ ] **T13.3** Tesorería: flujo de caja proyectado, inversiones, préstamos, cobertura cambiaria. · needs: T4.6
- [ ] **T13.4** Consolidación multi-entidad, eliminaciones intercompañía, conversión de moneda. · needs: Fase 3
- [ ] **T13.5** Libros paralelos (US GAAP / GASB / FASB / fiscal) y cierres avanzados. · needs: T3.7

### FASE 14 — Paquetes de país y cumplimiento
- [ ] **T14.1** Framework de country-pack (impuestos, plan de cuentas, reportes legales, nómina, formatos de pago/documentos). · needs: Fases 4, 9
- [ ] **T14.2** Paquete **US** completo y paquete **PR** completo (IVU, SURI, 480.x, nómina PR). · needs: T14.1
- [ ] **T14.3** Cumplimiento: SOX (controles y segregación), privacidad (CCPA y leyes estatales), retención de datos, informes de auditoría externa. · needs: Fase 1
- [ ] **T14.4** Facturación electrónica/EDI (X12 850/810/856) y formatos bancarios. · needs: Fases 4, 6, 7

### FASE 15 — Plataforma de extensibilidad
- [ ] **T15.1** API pública versionada, claves/OAuth2, límites de uso, SDK TypeScript y documentación. · needs: Fase 1
- [ ] **T15.2** Webhooks y bus de eventos configurable; conectores (correo, bancos, e-commerce, almacenamiento). · needs: T15.1
- [ ] **T15.3** Constructor de flujos y formularios sin código; reglas de negocio configurables. · needs: T1.9, T1.8
- [ ] **T15.4** Sistema de plugins/extensiones con sandbox, permisos y licencias. · needs: T15.1
- [ ] **T15.5** Portales de clientes, proveedores y empleados. · needs: T15.1

### FASE 16 — Inteligencia y movilidad
- [ ] **T16.1** BI avanzado: modelo semántico, reportes ad-hoc de usuario final, cubos. · needs: Fase 8
- [ ] **T16.2** IA: asistente conversacional sobre datos del ERP (respetando permisos), conciliación bancaria automática, detección de anomalías/fraude, previsión de demanda, clasificación de documentos (OCR de facturas). Debe poder ejecutarse con modelo local (on-premise). · needs: Fases 4, 5
- [ ] **T16.3** App móvil (React Native): aprobaciones, inventario, ventas en campo, gastos, asistencia. · needs: T15.1

### FASE 17 — Escala empresarial y endurecimiento
- [ ] **T17.1** Helm/Kubernetes, alta disponibilidad, réplicas de lectura, particionado de tablas grandes. · needs: Fases 0–13
- [ ] **T17.2** Pruebas de carga: ≥ 5 000 usuarios concurrentes y ≥ 100 millones de líneas contables; optimización de índices y consultas. · needs: T17.1
- [ ] **T17.3** Cifrado en reposo y en tránsito, gestión de llaves, hardening, SBOM. · needs: T17.1
- [ ] **T17.4** Pruebas de intrusión internas, remediación y preparación SOC 2 / ISO 27001. · needs: T17.3
- [ ] **T17.5** Herramientas de migración (SAP, Oracle, QuickBooks, Odoo, Excel) con mapeo y validación. · needs: Fase 2
- [ ] **T17.6** Actualizaciones sin parada, recuperación ante desastres (RPO/RTO documentados y probados). · needs: T17.1

### FASE 17B — Riesgo y cumplimiento (`grc`)
- [ ] **T17B.1** Registro de riesgos: catálogo, categorías, evaluación (probabilidad × impacto), riesgo inherente/residual, propietarios, apetito de riesgo. · needs: Fase 1
- [ ] **T17B.2** Biblioteca de controles internos (preventivos/detectivos), mapeo riesgo↔control, pruebas periódicas de controles con evidencia adjunta. · needs: T17B.1, T1.9
- [ ] **T17B.3** Cumplimiento normativo: catálogo de regulaciones y requisitos (SOX, HIPAA, FERPA, 2 CFR 200, leyes de privacidad), mapeo a controles, calendario de obligaciones. · needs: T17B.2
- [ ] **T17B.4** Segregación de funciones (SoD): reglas de conflicto de permisos, detección en IAM, revisiones de acceso periódicas. · needs: T17B.2, T1.1
- [ ] **T17B.5** Auditoría interna: planes, hallazgos, planes de acción correctiva con seguimiento y vencimientos. · needs: T17B.2
- [ ] **T17B.6** Incidentes y excepciones: registro, investigación, escalamiento, vínculo con anomalías detectadas por IA. · needs: T17B.1
- [ ] **T17B.7** Políticas y atestaciones: versionado de políticas, distribución y confirmación de lectura por empleado. · needs: Fase 9
- [ ] **T17B.8** Tableros de riesgo (mapa de calor, KPIs/KRIs) y reportes para auditoría externa. · needs: T17B.1–T17B.6, Fase 8

### FASE 18 — Paquetes de industria (sobre el núcleo, sin modificarlo)
- [ ] **T18.1** **Gobierno**: contabilidad por fondos, presupuesto público, compromisos, licitaciones y compras públicas, subvenciones, informes ACFR. · needs: T13.2, T13.5, Fase 6
- [ ] **T18.2** **Universidades**: subvenciones y fondos restringidos, facturación estudiantil, ayuda financiera, nómina académica, 2 CFR 200 / Single Audit, FERPA. · needs: T13.2, Fase 9
- [ ] **T18.3** **Seguros**: pólizas, primas, siniestros, comisiones de agentes, reaseguro, reservas. · needs: Fases 4, 12
- [ ] **T18.4** **Sin fines de lucro**: donaciones, donantes, restricciones de fondos, informes Form 990. · needs: T13.5
- [ ] **T18.5** **Salud**: facturación de servicios, inventario clínico, HIPAA. · needs: Fases 5, 14
- [ ] **T18.6** Retail, distribución, construcción, servicios profesionales, agro (uno por paquete). · needs: Fases 7, 10, 12
- [ ] **T18.7** SDK y plantilla para crear nuevos paquetes de industria. · needs: T15.4
- [ ] **T18.8** Opción SaaS/cloud (multi-instalación, aprovisionamiento automático). · needs: T17.1

---

## 7. Matriz de cobertura (qué significa "sistema completo")

El sistema está al 100 % cuando todas las filas están ✅ y todas las puertas de fase pasaron.

| Pilar | Fases | Estado |
|---|---|---|
| Plataforma, seguridad, multi-empresa | 0–1 | ⬜ |
| Datos maestros | 2 | ⬜ |
| Finanzas (GL, AP, AR, bancos, activos, tesorería, consolidación) | 3, 4, 13 | ⬜ |
| Compras | 6 | ⬜ |
| Ventas y distribución | 7 | ⬜ |
| Inventario y almacenes | 5, 11 | ⬜ |
| Manufactura, calidad y mantenimiento | 10 | ⬜ |
| Logística y comercio exterior | 11 | ⬜ |
| Capital humano y nómina | 9 | ⬜ |
| CRM, servicio y proyectos | 12 | ⬜ |
| Contratos y suscripciones | 12 | ⬜ |
| Presupuestos y planificación | 13 | ⬜ |
| Cumplimiento y localización US/PR | 4, 9, 14 | ⬜ |
| Reportes, BI y analítica | 8, 16 | ⬜ |
| IA y automatización | 16 | ⬜ |
| Integraciones, API, plugins | 15 | ⬜ |
| Móvil y portales | 15, 16 | ⬜ |
| Escala, HA, seguridad certificable | 17 | ⬜ |
| Migración | 17 | ⬜ |
| Riesgo y cumplimiento (GRC) | 17B | ⬜ |
| Paquetes de industria | 18 | ⬜ |

## 8. Riesgos que el agente debe vigilar
- **Cálculos fiscales y de nómina**: usar fuentes oficiales (IRS, estados, Hacienda PR); cubrir con pruebas de casos reales; registrar la fuente y vigencia de cada tabla en `docs/DECISIONS.md`.
- **Regresiones contables**: la suite de "balance siempre cuadra" debe correr en cada CI.
- **Acoplamiento entre módulos**: verificar con una regla de lint/arquitectura que ningún módulo importe internals de otro.
- **Crecimiento de contexto**: mantener `docs/phases/NN-spec.md` y `docs/DECISIONS.md` al día para poder retomar sin releer todo el código.
