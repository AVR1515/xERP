# API pública de xERP (v1)

Referencia interactiva: `GET /docs` (Swagger UI) y el documento OpenAPI en `/docs-json`. Todas las rutas cuelgan de `/api/v1`.

## Credenciales

Cree un **cliente de API** en *Administración → Acceso por API* (o `POST /api/v1/integrations/api-clients`, permiso `api.clients.manage`):

```json
{ "name": "Sincronización ERP", "scopes": ["gl.chart.read", "sales.orders.read"], "rateLimitPerMin": 600 }
```

La respuesta trae `clientId` (`xc_…`) y `clientSecret` (`xs_…`). **El secreto se muestra una sola vez**; solo se guarda su hash SHA-256. Reglas:

- Un cliente pertenece a **una empresa** y solo puede ver/modificar sus datos (si envía `X-Company-Id`, debe ser esa empresa; si no, se asume).
- Sus **alcances** son códigos de permiso (`módulo.recurso.acción`). Solo puede otorgar los que usted mismo posee y nunca `iam.*`, `api.*` ni licencias: un cliente no puede administrar accesos ni crear otros clientes.
- Se puede **rotar** el secreto (el anterior deja de funcionar al instante), **revocar** y fijar **vencimiento**. Toda acción queda en auditoría y las acciones del cliente se atribuyen a `api:<clientId>`.

### Opción A — Clave de API
```
Authorization: Bearer xs_…
```

### Opción B — OAuth2 *client credentials* (RFC 6749 §4.4)
```
POST /api/v1/oauth/token
{ "grant_type": "client_credentials", "client_id": "xc_…", "client_secret": "xs_…" }
→ { "access_token": "…", "token_type": "Bearer", "expires_in": 3600, "scope": "gl.chart.read …" }
```
También se acepta `application/x-www-form-urlencoded` y autenticación HTTP Basic (`client_id:client_secret`). El token dura 1 h y se invalida al revocar el cliente. Verifique credenciales y alcances con `GET /api/v1/public/whoami`.

## Límites de uso

Cada cliente tiene un límite por minuto (10–100 000, por defecto 600; ventana fija de un minuto). Cada respuesta incluye `X-RateLimit-Limit`, `X-RateLimit-Remaining` y `X-RateLimit-Reset` (segundos). Al excederlo: **429** con `Retry-After`. El uso diario (solicitudes y limitadas) se consulta en `GET /integrations/api-clients/:id/usage?days=30`.

## Versionado y compatibilidad

- La versión mayor va en la ruta (`/api/v1`) y en el encabezado `X-API-Version: 1`.
- Dentro de v1 solo se hacen cambios **compatibles**: campos y endpoints nuevos, parámetros opcionales. Quitar o renombrar campos, o cambiar su significado, exige `/api/v2`; v1 se mantiene **al menos 12 meses** después de anunciar su retiro.
- Escriba clientes tolerantes: ignore campos desconocidos.

## Errores

JSON `{ "error": { "message": "…" } }` (el mensaje puede ser una lista en validaciones). 400 validación · 401 credencial inválida/vencida · 403 sin alcance o empresa ajena · 404 · 409 conflicto de estado · 429 límite.

## SDK TypeScript (`@xerp/sdk`, carpeta `packages/sdk`)

```ts
import { XerpClient } from '@xerp/sdk';

const xerp = new XerpClient({ baseUrl: 'https://erp.miempresa.com', clientId: 'xc_…', clientSecret: 'xs_…' });
// o: new XerpClient({ baseUrl, apiKey: 'xs_…' })

console.log(await xerp.whoami());
const accounts = await xerp.get<{ code: string; name: string }[]>('/gl/accounts');
await xerp.post('/parties', { code: 'C-100', legalName: 'Cliente SA', isCustomer: true });
for await (const e of xerp.paginate<{ id: string }>('/audit/log', { limit: 100 })) console.log(e.id);
```

Sin dependencias; renueva el token solo (un minuto antes de vencer o ante un 401), reintenta 429 y 502/503/504 respetando `Retry-After` y lanza `XerpError` (`status`, `isRateLimited`, `isAuth`, `body`). `xerp.lastRate` expone los encabezados de límite de la última respuesta.

## Seguridad

Guarde el secreto en un gestor de secretos, use un cliente por integración con los alcances mínimos, rótelo periódicamente y revoque al instante ante una fuga. Siempre HTTPS en producción.

## Webhooks (eventos salientes)

Configure URLs en *Administración → Integraciones* o `POST /api/v1/integrations/webhooks` (`{ name, url, events: ["ar_document.post", "party.*"] }`). Cada evento llega como:

```json
{ "id": "…", "type": "ar_document.post", "occurredAt": "…", "companyId": "…", "entity": "ar_document", "entityId": "…", "action": "post", "actor": "ana@acme.com", "data": { } }
```

Verifique la firma antes de confiar en el cuerpo (Node):

```ts
const [t, v1] = header.match(/t=(\d+),v1=([0-9a-f]+)/)!.slice(1);
const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
const ok = crypto.timingSafeEqual(Buffer.from(v1, 'hex'), Buffer.from(expected, 'hex')) && Math.abs(Date.now() / 1000 - Number(t)) < 300;
```

Responda 2xx en menos de 10 s. Se reintenta a 1 min, 5 min, 30 min, 2 h y 6 h; la entrega es **al menos una vez** (deduplique por `id`).
