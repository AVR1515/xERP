# Fase 15 — Plataforma de extensibilidad (especificación)

## T15.1 — API pública, claves/OAuth2, límites y SDK

- **Clientes de API** (`api_clients`, migración `0076_api_access.sql`; `modules/iam/api-access.*`): principal de servicio ligado a una empresa, con alcances = códigos de permiso, límite por minuto, vencimiento y estado. Secreto `xs_…` solo en hash SHA-256; se muestra una vez; rotación y revocación inmediatas.
- **Autenticación** (`AuthGuard`): `Bearer xs_…` (clave) o token OAuth2 `client_credentials` (`POST /oauth/token`, JWT HS256 con propósito `api`, 1 h; revocar el cliente lo invalida porque cada petición revalida el cliente). Las personas siguen usando sus tokens normales.
- **Seguridad:** no se pueden otorgar alcances `iam.*`/`api.*`/licencias ni que el creador no posea; el cliente solo ve su empresa (cabecera distinta → 403); la auditoría atribuye a `api:<clientId>`.
- **Límites y uso:** ventana fija de 1 min en memoria por cliente, cabeceras `X-RateLimit-*`, 429 + `Retry-After`; uso diario acumulado en memoria y volcado cada 10 s a `api_usage`.
- **Versionado:** `/api/v1` + `X-API-Version`; política de compatibilidad en `docs/api/public-api.md`.
- **SDK** `packages/sdk` (`@xerp/sdk`): cliente sin dependencias con renovación de token, reintentos, errores tipados y paginación; pruebas con `fetch` simulado. **Documentación** `docs/api/public-api.md` + Swagger (`/docs`) con esquema Bearer.
- **Pantalla:** *Administración → Acceso por API*.

**Límites v1:** el límite por minuto es por proceso (con varias réplicas el límite efectivo se multiplica; un contador compartido en Redis queda para despliegues multinodo); no hay alcances de solo-lectura derivados ni OAuth2 con usuario final (authorization code/PKCE); el SDK es un cliente genérico, no tiene métodos tipados por endpoint (los tipos de `apps/web/src/api/schema.d.ts` se pueden usar con `openapi-fetch`); algunas tablas antiguas guardan `created_by` sin relación a usuarios, por lo que las acciones del cliente se registran bien en auditoría pero no aparecen como un usuario humano en listados de «creado por».

## T15.2 — Webhooks, bus de eventos y conectores

Módulo `modules/integrations` (migración `0077_integrations.sql`; permisos `int.webhooks.*`, `int.connectors.*`; pantalla *Integraciones*).

**Bus de eventos = auditoría.** Todo cambio ya pasa por `AuditService.record`; esa llamada ahora escribe, **en la misma transacción**, una fila en `wh_deliveries` por cada webhook suscrito (*outbox transaccional*): si el cambio se revierte, el evento también; si se confirma, no se pierde. El tipo de evento es `entidad.acción` (`ar_document.post`, `party.create`…); patrones `entidad.*`, `*.acción`, `*`. Nunca se publican `api_client`, `webhook*`, `connector`, `iam_auth*`, `grc_privacy*`. El cuerpo lleva el estado «después» saneado (≤ 64 KB; si es mayor `dataTruncated` y el receptor consulta la API por `entityId`).

**Entrega:** un worker interno (cada 5 s; varias instancias son seguras con `FOR UPDATE SKIP LOCKED` y arrendamiento de 2 min) hace `POST` con `X-Xerp-Signature: t=…,v1=HMAC-SHA256("t.cuerpo")`, `X-Xerp-Event`, `X-Xerp-Delivery`. Éxito = 2xx. Reintentos a 1 min, 5 min, 30 min, 2 h, 6 h y luego *fallida* (reenvío manual disponible). Tras 30 fallos consecutivos el webhook se desactiva solo. Secreto `whsec_…` cifrado, visible una vez, rotable. `POST …/test` envía un `ping`. Las entregas viejas se purgan a los 30 días.

**Protección SSRF** (`net-guard.ts`): solo `https://`, sin credenciales en la URL, y el destino se valida **al conectar** (sin ventana de DNS-rebinding), rechazando loopback, privadas, link-local/metadatos de nube, CGNAT y multicast; no se siguen redirecciones. `OUTBOUND_ALLOW_PRIVATE=true` lo relaja para destinos on-premise.

**Conectores** (`conn_connections`, secretos cifrados, bitácora por conexión, prueba de conexión):
- **Almacenamiento compatible con S3** (AWS, Cloudflare R2, MinIO): firma SigV4 propia, validada con el vector oficial de AWS; subir objeto y listar.
- **Correo SMTP por empresa:** probar y enviar.
- **Tiendas en línea (Shopify y WooCommerce):** URL pública `/api/v1/connectors/inbound/:id` autenticada solo por la **firma HMAC** del cuerpo; cada pedido crea un **pedido de venta en borrador** (cliente por correo o cliente genérico, artículos por SKU, precio de la tienda sin descuentos automáticos), **idempotente** por pedido de la tienda; SKU desconocido → 422 sin crear nada; también importación manual para reproducir un webhook perdido.

**Límites v1:** no hay conector bancario en vivo (Plaid/MX exigen contrato y credenciales del cliente); los bancos siguen por archivos (OFX/BAI2/CSV, NACHA, Positive Pay); no hay filtros por contenido del evento ni transformaciones; el estado de pedidos no se devuelve a la tienda (solo entrada); los webhooks de eventos de otras empresas nunca se mezclan (todo va por `company_id`), pero la entrega es *al menos una vez*: el receptor debe deduplicar por `X-Xerp-Delivery`/`id` del evento.

## T15.3 — Constructor de formularios y reglas de negocio (sin código)

Módulo `modules/nocode` (migración `0078_nocode.sql`; permisos `nocode.forms.read|manage|submit`, `nocode.rules.read|manage`; pantalla *Formularios y automatización*).

**Formularios.** Definición JSON de campos (`text, number, date, boolean, select, multiselect`) con las **mismas validaciones que los campos personalizados** (T1.8: `checkValue`), obligatorios, ayuda y **visibilidad condicional** (`visibleWhen` solo puede mirar campos anteriores; un campo oculto se descarta y nunca es obligatorio). Estados borrador → publicado → archivado; cambiar los campos sube la `version` y cada envío guarda la versión con la que se llenó. Envío validado en servidor (claves desconocidas se rechazan) y auditado como `form_submission.create`, por lo que **un envío puede disparar reglas y webhooks**.

**Reglas / flujos.** `evento (entidad.acción, entidad.*, *.acción) + condición + lista ordenada de acciones`. Condiciones: `all/any/not` y comparaciones `eq ne gt gte lt lte contains in exists empty` sobre `entity, action, actor, before.*, after.*` (máx. 4 niveles y 20 comparaciones; rutas sin acceso a prototipos; los textos numéricos se comparan como números). Acciones: `notify` (plantillas `{{after.campo}}`), `set_custom_field`, `start_approval` (reutiliza el motor T1.9 y sus políticas/escalamiento) y `http` (POST JSON con la guarda anti-SSRF de T15.2). Las acciones corren en orden y se detienen en la primera que falla; cada ejecución queda en `br_runs` (historial visible). Simulación sin efectos (`POST rules/:id/simulate`).

**Motor.** Lee la auditoría en orden por empresa con un cursor (`br_cursor`) cada 5 s y bloqueo consultivo (una sola instancia procesa); **una regla solo ve eventos posteriores a su creación**. Anti-bucle: una regla que se ejecuta más de 200 veces por hora se **pausa sola** con motivo visible. No pueden disparar reglas los eventos de claves de API, webhooks, conectores ni de las propias reglas.

**Límites v1:** las reglas reaccionan *después* del hecho (no bloquean ni validan antes de guardar); no hay bifurcaciones paralelas ni esperas/temporizadores dentro de un flujo (la aprobación multinivel con escalamiento se modela con las políticas de T1.9); las plantillas solo interpolan texto; el editor visual es por formulario, no un lienzo de nodos.

## T15.4 — Plugins y extensiones con sandbox, permisos y licencias

Módulo `modules/plugins` (migración `0079_plugins.sql`; permisos `plugins.items.read|manage`, `plugins.publishers.manage`; pantalla *Plugins y extensiones*).

**Sandbox real.** El código del plugin corre en **QuickJS compilado a WebAssembly** (`quickjs-emscripten`), no en `vm` de Node (que no es una frontera de seguridad). Dentro no existen `process`, `require`, `fetch`, `Buffer` ni el reino del host: la única puerta es `xerp.*`, que intercambia solo cadenas JSON. Límites por ejecución: 16 MB de memoria, pila de 512 KB, 1 s de CPU (interrupción), 15 s de reloj, 50 llamadas al host. Un plugin exporta `handle(event)` (asíncrono) y devuelve JSON.

**API para plugins (`xerp`).** `log`, `kv.get|set|delete` (almacenamiento propio por plugin: 100 claves, 100 KB), `notify` (≤5 por ejecución), `http.post` (solo `https` o hosts **declarados en el manifiesto**, ≤5 por ejecución, con la guarda SSRF de T15.2), `customFields.set`. Cada llamada exige el permiso **concedido** al instalar (`kv`, `notify`, `http`, `customfields.write`); conceder es un acto explícito y nunca puede exceder lo declarado.

**Confianza y licencias.** El paquete `{manifest, code, signature}` se firma con **Ed25519** sobre `sha256(manifest + código)`; la empresa mantiene una lista de **editores de confianza** (clave pública). Un paquete con editor se rechaza si el editor no es de confianza o la firma no coincide (código alterado); sin editor solo se instala con confirmación explícita `allowUnsigned`. Un plugin con `licensed: true` necesita un **token de licencia** firmado por el mismo editor (`plugin`, `companyId`, `expires`): se valida al instalar y en cada ejecución, y se renueva con `POST plugins/:key/license`. Actualizar exige versión mayor (semver) y conserva el almacenamiento. Todo se audita (instalar/actualizar/habilitar/licenciar/desinstalar, hash del código).

**Ejecución.** Se invocan como acción `plugin` de una regla de T15.3 (reaccionan a cualquier evento, también a envíos de formularios) o manualmente; cada ejecución queda en `plg_runs` con estado, duración, `xerp.log` y error. Los fallos del plugin nunca afectan a la operación que los originó.

**Límites v1:** no hay hooks síncronos que veten operaciones; no hay UI propia de plugins ni pantallas inyectadas; sin lectura libre de datos del ERP (solo el evento recibido y lo que el host exponga); no hay mercado/catálogo en línea, el paquete se pega o se envía a la API; el límite de CPU es por ejecución, no por empresa.

## T15.5 — Portales de clientes, proveedores y empleados

Los tres portales ya existían como autoservicio por módulo (clientes: catálogo/pedidos/envíos/facturas · proveedores: RFQ/cotizaciones/OC/facturas · empleados: perfil/recibos/saldos). T15.5 los **unifica y completa** con el módulo `modules/portal` (migración `0080_portal_hub.sql`; permisos `portal.hub.use`, `portal.users.manage`, `portal.inbox.manage`).

- **Alta de usuarios externos por invitación.** El personal invita a un contacto de un cliente o proveedor; se envía un correo (cola `platform_email_outbox`) con un enlace de un solo uso (token de 256 bits, solo se guarda su hash; 7 días; una invitación nueva anula la anterior). La página pública `#/portal-invite/<token>` fija la contraseña (política de IAM) y crea la cuenta con el rol de sistema `portal_customer`/`portal_supplier` **limitado a esa empresa**, ligada a su cliente/proveedor. Desactivar la cuenta quita vínculo, rol y sesiones al instante.
- **Hub** (`GET portal/hub`): qué portales tiene el usuario en la empresa activa (cliente, proveedor, empleado si tiene `hcm.portal.self`) y cuántas conversaciones esperan su respuesta.
- **Cuenta del cliente** (`portal/customer/account`): facturas abiertas con días de atraso, notas de crédito, pagos sin aplicar y saldo; solo de su propio cliente.
- **Mensajería** cliente/proveedor ↔ empresa: hilos por tercero (cada usuario ve solo los hilos de su tercero), bandeja del personal con prioridad a lo pendiente de responder, respuesta con cierre opcional y notificación (+correo) al usuario. Todo auditado.
- **Pantallas:** *Mi portal* (tarjetas de portales, saldo, facturas abiertas, mensajes) para externos y *Portales externos* (bandeja, invitaciones, cuentas) para el personal.

**Límites v1:** sin pasarela de pago en línea (el portal muestra saldos, no cobra); sin adjuntos en los mensajes; los usuarios externos usan la misma aplicación con un menú reducido por permisos (no hay una aplicación separada con marca propia por cliente); un usuario externo = un solo tercero por tipo y empresa; la invitación de empleados sigue siendo por alta normal de usuario (RR. HH.).
