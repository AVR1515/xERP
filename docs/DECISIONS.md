# Architecture Decision Records

## ADR-001 — Stack (2026-12-15)
TypeScript everywhere; NestJS (API), React + Vite (web), PostgreSQL 16, Redis + BullMQ, pnpm workspaces, Vitest.
Rationale: single language, modular framework matching "modular monolith", no license cost.

## ADR-002 — Database access and migrations (2026-12-15)
Plain SQL migrations (`apps/api/src/db/migrations/NNNN_name.sql`, with an optional `-- down` section) applied by a small
transactional runner, plus `pg` for access. Rationale: accounting needs exact control over constraints, triggers and
numeric types; SQL migrations are reviewable and portable. A query builder (Kysely/Drizzle) may be added per module later.

## ADR-003 — API conventions (2026-12-15)
Global prefix `/api/v1`; `/health` and `/health/ready` unprefixed. Errors use the envelope `{ error: { code, message } }`.
Structured JSON logs (pino) with auth headers redacted. CommonJS output for NestJS decorator metadata.

## ADR-004 — UI design language (2026-12-15)
Neutral grey/white palette, dark slate sidebar, one restrained blue accent; dense tables; no decorative colour.
Reference patterns: Oracle Fusion / SAP Fiori / Dynamics 365 (left module navigation, global search, entity switcher, KPI row, data tables).

## ADR-005 — Capital humano: datos del empleado (2026-12-21)
El empleado es una entidad propia (`hcm_employees`), no un `md_parties`: el SSN se cifra con el mismo mecanismo que los terceros (cifrado + índice ciego + últimos 4), pero la compensación y el historial laboral tienen reglas de acceso distintas (`hcm.compensation.*`). El historial es append-only a nivel de base de datos. Los cambios tienen fecha efectiva pero no se aceptan a futuro en v1 (se aplican en el acto), para evitar un estado "programado" que nómina tendría que resolver con fechas.

## ADR-006 — Cifras fiscales como datos versionados, no como código

**Contexto:** tasas y bases de impuestos de nómina (federal, estatal, Puerto Rico) cambian cada año.
**Decisión:** el motor (`payroll-rules.ts`) es puro y recibe una `TaxConfig` guardada por compañía y año (`hcm_tax_years`). Los valores sembrados son iniciales, marcados `verified: false`; el sistema advierte en cada línea cuando falta una tasa (estado, SUTA, Fondo) en vez de asumir cero en silencio. Las líneas de corridas aprobadas son inmutables.
**Consecuencias:** actualizar un año es un cambio de datos auditado, no un despliegue; el operador es responsable de verificar las cifras.

## ADR-007 — Nómina: aprobación atómica con contabilización

**Decisión:** aprobar una corrida emite primero el evento contable y solo si el asiento queda `posted` la corrida pasa a `approved`; reintentar es seguro porque el evento es idempotente por id de corrida. El pago es un paso separado (`paid`) con su propio evento. Las líneas aprobadas son inmutables (trigger); las correcciones se hacen con una corrida nueva.
**Consecuencias:** no pueden existir corridas aprobadas sin asiento; la configuración de cuentas es requisito previo y se informa con un error claro.

## ADR-008 — Country packs declarativos con instalación idempotente

**Decisión:** cada país se describe como un `CountryPack` (datos tipados) validado al arrancar e instalado por empresa y por componente (plan de cuentas, impuestos, nómina, catálogos, parámetros regionales). La instalación solo añade lo que falta y nunca sobrescribe; la versión instalada se registra por componente.
**Consecuencias:** añadir un país no toca los módulos; las personalizaciones del cliente sobreviven a las actualizaciones; lo que la plataforma aún no produce (p. ej. un formulario legal) consta en el catálogo como `implemented: false`, de modo que el producto nunca promete cumplimiento que no tiene. No hay desinstalación automática.

## ADR-009 — Cumplimiento: anonimizar, no borrar; retención con mínimos legales
**Contexto.** CCPA/CPRA exige borrar a petición, pero SOX/IRS exigen conservar registros contables (7 años) y de nómina (4 años). **Decisión.** La eliminación **anonimiza** los datos personales en el registro maestro y deja los asientos íntegros; se rechaza con motivo documentado mientras exista retención legal o saldo abierto. La pista de auditoría no puede configurarse por debajo de 7 años y la retención legal bloquea toda purga. Los conflictos SoD se evalúan sobre permisos efectivos y se mitigan con excepciones con vencimiento, nunca autoaprobadas. **Consecuencias.** Se cumple el derecho de borrado sin romper la contabilidad; el cliente debe ejecutar la purga de copias de seguridad por su cuenta.

## ADR-010 — EDI: motor X12 puro, sin transporte, todo-o-nada por documento
**Decisión.** El EDI se implementa como funciones puras (construir/analizar X12) más un servicio que registra cada mensaje. No se incluye transporte (AS2/SFTP): evita credenciales de terceros en el producto y cada cliente ya tiene su VAN/SFTP. Un 850 entrante crea un pedido **en borrador** (nunca confirmado) y solo si todas sus líneas se resuelven; si no, se rechaza con 997 «R». Los duplicados se detectan por número de control y por OC del cliente. **Consecuencias.** Seguro frente a reintentos del socio; la automatización de la entrega queda como integración (T15.2).

## ADR-011 — API pública: principales de servicio con alcances = permisos
**Decisión.** Las integraciones usan **clientes de API** (no usuarios humanos): una empresa, alcances que son los mismos códigos de permiso de RBAC (un solo modelo de autorización, ya probado en cada endpoint), nunca administrativos, y nunca más de lo que posee quien los crea. Dos formas de autenticarse (clave estática y OAuth2 client-credentials) sobre un único punto de verificación (`AuthGuard`). Secretos en hash; token corto revalidado contra el cliente en cada petición para revocar al instante. Límite por minuto en memoria (simple y sin dependencias); Redis compartido cuando haya varias réplicas. **Consecuencias.** Cada endpoint existente queda disponible por API sin código adicional; el contrato público es el de v1 con política de compatibilidad documentada.

## ADR-012 — Webhooks como outbox transaccional sobre la auditoría
**Decisión.** El «bus de eventos» es la propia pista de auditoría: cada `AuditService.record` encola las entregas en la misma transacción. Evita un bus nuevo, no pierde ni inventa eventos (rollback incluido) y cubre automáticamente cada módulo presente y futuro; el coste es que el nombre del evento es `entidad.acción` de auditoría y no un catálogo curado. Entrega al menos una vez con firma HMAC con marca de tiempo, reintentos con retroceso y desactivación automática. Todo destino saliente pasa por una guarda SSRF validada al conectar. **Consecuencias.** Sin dependencia de Redis para eventos; se puede enrutar a un broker (Kafka/SQS) más adelante leyendo `wh_deliveries`.

## ADR-013 — Reglas de negocio como consumidoras de la auditoría, no como ganchos en cada servicio
**Decisión.** Las reglas se evalúan leyendo `audit_log` con cursor por empresa, no inyectando código en cada módulo. Cobertura inmediata de todos los eventos presentes y futuros, cero acoplamiento y sin riesgo de que una regla rompa la transacción del usuario; coste: reaccionan con ≤5 s de retraso y después del hecho (no pueden vetarlo). Los vetos siguen siendo validaciones del módulo o aprobaciones (T1.9). Acciones cerradas (4 tipos, sin código arbitrario) por seguridad multiempresa; el sandbox de código llegará con plugins (T15.4).

## ADR-014 — Plugins en QuickJS/WASM y no en `vm`/hilos de Node
**Decisión.** Los plugins son código de terceros y la plataforma es multiempresa: se ejecutan en QuickJS (WebAssembly) con memoria y CPU acotadas, y solo se comunican por JSON a través de un puente que valida permisos concedidos. `node:vm` y los `worker_threads` se descartaron porque se escapan a través de `constructor.constructor` y comparten el proceso (variables de entorno, red, base de datos). Coste: JavaScript ES2020-ish sin APIs de Node ni librerías npm dentro del plugin; ~ms de arranque por ejecución. Confianza por firma Ed25519 + editores de confianza por empresa; licencias firmadas por el mismo editor (sin servidor de licencias central).
